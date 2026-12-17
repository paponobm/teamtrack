// The punch → attendance rules. No database or app needed:  node --test tests/zkteco/attendance-rules.test.mjs
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import ts from 'typescript'

const source = readFileSync(new URL('../../src/lib/attendancePunches.ts', import.meta.url), 'utf8')
const { outputText } = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 } })
const rules = await import(`data:text/javascript;base64,${Buffer.from(outputText).toString('base64')}`)
const { planDay } = rules

const plan = (duty, punches, extra = {}) => planDay({
    date: '2026-12-14', today: '2026-12-14', punches, punchedAfterMidnightNextDay: false, approvedLeave: false, salaryPaid: false, attendance: null, ...extra,
    employee: extra.employee === null ? null : { is_active: true, joining_date: null, termination_date: null, duty_start: duty?.[0] ?? null, duty_end: duty?.[1] ?? null, ...extra.employee },
})
const result = p => [p.action, p.proposed?.status, p.proposed?.clock_in, p.proposed?.clock_out]
const DAY = ['09:00:00', '17:00:00'], LONG = ['10:00:00', '20:00:00'], NIGHT = ['09:00:00', '23:50:00']
const row = (status, clock_in = null, clock_out = null, touched = false) => ({ status, touched, clock_in: clock_in && `2026-12-14 ${clock_in}`, clock_out: clock_out && `2026-12-14 ${clock_out}` })

test('each employee is judged by their own schedule', () => {
    assert.deepEqual(result(plan(DAY, ['08:58:10', '17:04:00'])), ['create', 'present', '08:58:10', '17:04:00'])
    assert.deepEqual(result(plan(DAY, ['10:05:00', '17:04:00'])), ['create', 'late', '10:05:00', '17:04:00'])
    assert.deepEqual(result(plan(LONG, ['10:05:00', '20:01:00'])), ['create', 'present', '10:05:00', '20:01:00'])
    assert.deepEqual(result(plan(['15:00:00', '22:10:00'], ['15:10:00', '22:12:00'])), ['create', 'present', '15:10:00', '22:12:00'])
})

test('late means more than 15 minutes after that employee’s start', () => {
    for (const [time, status] of [['09:15:00', 'present'], ['09:15:01', 'late']]) assert.equal(plan(DAY, [time, '17:00:00']).proposed.status, status)
    for (const [time, status] of [['10:15:00', 'present'], ['10:15:01', 'late']]) assert.equal(plan(LONG, [time, '20:00:00']).proposed.status, status)
})

test('late-night check-outs stay on the same day', () => {
    assert.deepEqual(result(plan(NIGHT, ['09:02:00', '23:50:00'])), ['create', 'present', '09:02:00', '23:50:00'])
    assert.deepEqual(result(plan(NIGHT, ['09:02:00', '13:00:00', '23:50:41'])), ['create', 'present', '09:02:00', '23:50:41'])
    assert.deepEqual(result(plan(NIGHT, ['09:20:00', '23:59:59'])), ['create', 'late', '09:20:00', '23:59:59'])
    assert.deepEqual(result(plan(DAY, ['09:00:00', '23:50:00'])), ['create', 'present', '09:00:00', '23:50:00']) // overtime
})

test('punches after midnight go to review on both days and are never used', () => {
    for (const time of ['00:00:00', '00:20:00', '04:59:59']) {
        const only = plan(NIGHT, [time])
        assert.deepEqual([only.action, only.proposed], ['review', null])
        assert.match(only.reasons.join(), /after midnight/)
        assert.deepEqual(result(plan(NIGHT, [time, '09:00:00', '23:50:00'])), ['review', 'present', '09:00:00', '23:50:00'])
    }
    const before = plan(NIGHT, ['09:00:00', '13:00:00'], { punchedAfterMidnightNextDay: true })
    assert.equal(before.action, 'review')
    assert.match(before.reasons.join(), /next day/)
    assert.equal(plan(['06:00:00', '14:00:00'], ['04:30:00', '14:00:00']).action, 'create') // early starter
})

test('one punch is a check-in only; any later punch is the check-out', () => {
    for (const punches of [['09:00:00'], ['09:00:00', '09:00:00']]) {
        const p = plan(DAY, punches)
        assert.deepEqual(result(p), ['create', 'present', '09:00:00', null])
        assert.match(p.reasons.join(), /only so far/)
    }
    assert.equal(plan(DAY, ['09:00:00', '09:00:05']).proposed.clock_out, '09:00:05')
    assert.equal(plan(DAY, ['09:00:00', '09:00:05', '09:29:59']).proposed.clock_out, '09:29:59')
    assert.match(plan(DAY, ['09:00:00'], { today: '2026-12-15' }).reasons.join(), /No check-out/)
    // no check-in yet: the first punch is the check-in, even near the end of duty
    assert.deepEqual(result(plan(NIGHT, ['23:50:00'])), ['create', 'late', '23:50:00', null])
    assert.deepEqual(result(plan(DAY, ['17:00:00', '17:45:00'])), ['create', 'late', '17:00:00', '17:45:00'])
})

test('order and repeats do not change the result', () => {
    const expected = plan(NIGHT, ['09:00:00', '13:00:00', '23:50:00'])
    assert.deepEqual(plan(NIGHT, ['23:50:00', '09:00:00', '13:00:00', '09:00:00']), expected)
})

test('check-in and check-out never depend on the duty times; a missing schedule is only a note', () => {
    // without a duty start: present
    assert.deepEqual(result(plan(null, ['11:00:00', '17:00:00'])), ['create', 'present', '11:00:00', '17:00:00'])
    assert.match(plan(null, ['11:00:00']).reasons.join(), /No duty start/)
    // an impossible end (e.g. 05:30 saved instead of 17:30): late still comes from the start
    for (const duty of [['09:00:00'], ['12:24:00', '12:24:00'], ['09:00:00', '05:30:00']]) {
        assert.deepEqual(result(plan(duty, ['09:00:00', '17:40:00'])).slice(0, 4), ['create', 'present', '09:00:00', '17:40:00'])
    }
    assert.equal(plan(['09:00:00', '05:30:00'], ['10:00:00']).proposed.status, 'late')
    // duty ends 17:30, punch at 17:40: the check-out
    assert.deepEqual(result(plan(['09:00:00', '17:30:00'], ['09:05:00', '17:40:00'])), ['create', 'present', '09:05:00', '17:40:00'])
    // no check-in yet: the first punch is the check-in, however late
    assert.deepEqual(result(plan(['09:00:00', '17:30:00'], ['17:40:00'])), ['create', 'late', '17:40:00', null])
})

test('existing attendance: automatic absent is replaced, anything from a person is kept', () => {
    const p = ['09:01:30', '17:02:40']
    const act = attendance => plan(DAY, p, { attendance }).action
    assert.equal(act(row('absent')), 'update')
    assert.equal(act(row('absent', null, null, true)), 'review')
    assert.equal(act(row('present', '09:01:00', '17:02:00')), 'skip')
    assert.equal(act(row('present', '09:01:30', null)), 'review')
    assert.equal(act(row('late', '09:01:30', '17:02:40')), 'review')
    assert.equal(act(row('present', '08:00:00', '17:02:00')), 'review')
    assert.equal(act(row('half_day')), 'review')
})

test('leave, paid salary, old days and people who left go to review', () => {
    const p = ['09:00:00', '17:00:00'], act = extra => plan(DAY, p, extra).action
    assert.equal(act({ approvedLeave: true }), 'review')
    assert.equal(act({ attendance: row('leave') }), 'review')
    assert.equal(act({ approvedLeave: true, attendance: row('absent') }), 'review')
    assert.equal(act({ salaryPaid: true }), 'review')
    assert.equal(act({ today: '2026-12-17' }), 'create')
    assert.equal(act({ today: '2026-12-18' }), 'review')
    assert.equal(act({ today: '2026-12-13' }), 'review')
    assert.equal(act({ date: '2026-11-30', today: '2026-12-01' }), 'review')
    assert.equal(act({ employee: { is_active: false } }), 'review')
    assert.equal(act({ employee: { is_active: false, termination_date: '2026-12-14' } }), 'create')
    assert.equal(act({ employee: { joining_date: '2026-12-15' } }), 'review')
    assert.equal(plan(DAY, p, { employee: null }).action, 'review')
})

test('device writes: new day, automatic absent, its own record and a check-in made elsewhere', () => {
    const { planDeviceWrite } = rules
    const day = (punches, extra = {}) => ({
        date: '2026-12-14', today: '2026-12-14', punches, punchedAfterMidnightNextDay: false, approvedLeave: false, salaryPaid: false, attendance: null,
        employee: { is_active: true, joining_date: null, termination_date: null, duty_start: '09:00:00', duty_end: '18:00:00' }, ...extra,
    })
    const saved = (o = {}) => ({ status: 'present', clock_in: null, clock_out: null, clock_in_source: null, clock_out_source: null, edited: false, has_notes: false, ...o })
    const w = (d, s) => planDeviceWrite(d, s)

    assert.deepEqual(w(day(['09:02:00']), null).write, { kind: 'insert', status: 'present', clock_in: '09:02:00', clock_out: null })
    assert.deepEqual(w(day(['09:40:00', '18:05:00']), saved({ status: 'absent' })).write, { kind: 'update', status: 'late', clock_in: '09:40:00', clock_out: '18:05:00' })
    // its own record gets the check-out later
    assert.deepEqual(w(day(['09:02:00', '18:05:00']), saved({ clock_in: '09:02:00', clock_in_source: 'device' })).write, { kind: 'update', clock_out: '18:05:00' })
    assert.equal(w(day(['09:02:00']), saved({ clock_in: '09:02:00', clock_in_source: 'device' })).write, null) // nothing new
    // website check-in 09:03: a punch before it (09:02) is not a check-out, any punch after it is
    const web = saved({ clock_in: '09:03:00' })
    assert.equal(w(day(['09:02:00']), web).write, null)
    assert.deepEqual(w(day(['09:02:00', '09:10:00']), web).write, { kind: 'update', clock_out: '09:10:00' }) // any punch after the check-in
    assert.deepEqual(w(day(['09:02:00', '17:30:00']), web).write, { kind: 'update', clock_out: '17:30:00' })
    assert.deepEqual(w(day(['17:30:00']), saved({ clock_in: '13:00:00' })).write, { kind: 'update', clock_out: '17:30:00' }) // late check-in is fine
    assert.equal(w(day(['17:30:00']), saved({ clock_in: '09:03:00', clock_out: '17:00:00' })).write, null) // their own check-out stays
    // never written
    assert.match(w(day(['09:02:00', '18:00:00']), saved({ status: 'leave' })).reason, /leave/)
    // changed by an admin: kept, but a missing check-out is still filled in
    assert.deepEqual(w(day(['09:02:00', '18:00:00']), saved({ clock_in: '09:30:00', edited: true })).write, { kind: 'update', clock_out: '18:00:00' })
    assert.deepEqual(w(day(['09:02:00', '17:40:00']), saved({ clock_in: '09:02:00', clock_in_source: 'device', edited: true })).write, { kind: 'update', clock_out: '17:40:00' })
    assert.match(w(day(['09:02:00', '18:00:00']), saved({ clock_in: '09:30:00', clock_out: '17:00:00', edited: true })).reason, /admin/)
    assert.match(w(day(['09:02:00', '18:00:00']), saved({ status: 'absent', edited: true })).reason, /admin/)
    // website check-in, no schedule: the punch is still the check-out
    assert.deepEqual(w(day(['17:40:00'], { employee: { is_active: true, joining_date: null, termination_date: null, duty_start: null, duty_end: null } }), web).write, { kind: 'update', clock_out: '17:40:00' })
    assert.match(w(day(['09:02:00', '18:00:00']), saved({ status: 'absent', has_notes: true })).reason, /person/)
    assert.match(w(day(['09:02:00', '18:00:00'], { salaryPaid: true }), null).reason, /paid/)
    assert.match(w(day(['09:02:00'], { approvedLeave: true }), null).reason, /leave/)
})
