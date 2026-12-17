// Device punches saved to attendance, and the Super Admin lock. Local database and app only; all data is made up.
// Needs the app running with ZK_ADMS_MODE=raw. Same variables as receiver.test.mjs.
import assert from 'node:assert/strict'
import { after, before, test } from 'node:test'
import { SignJWT } from 'jose'
import pg from 'pg'

const BASE = process.env.TEST_BASE_URL || ''
for (const url of [process.env.TEST_DATABASE_URL || '', BASE]) {
    if (!url || !['127.0.0.1', 'localhost'].includes(new URL(url).hostname)) throw new Error('Refusing to run: these tests only use a local database and app')
}
const db = new pg.Pool({ connectionString: process.env.TEST_DATABASE_URL })
const SN = 'WRITETEST01'
const TODAY = new Date(Date.now() + 6 * 3600_000).toISOString().slice(0, 10)
const at = t => `${TODAY} ${t}+06:00`
const cookies = {}, people = {}, users = {}

const upload = lines => fetch(`${BASE}/api/iclock/cdata?SN=${SN}&table=ATTLOG&Stamp=9999`, {
    method: 'POST', headers: { 'x-zk-proxy-secret': process.env.TEST_PROXY_SECRET }, body: lines.map(([u, t]) => `${u}\t${TODAY} ${t}\t255\t1\t0\t0\n`).join(''),
})
const api = (who, path, method = 'GET', body) => fetch(`${BASE}${path}`, {
    method, headers: { cookie: cookies[who], 'Content-Type': 'application/json' }, body: body && JSON.stringify(body),
})
const row = async n => (await db.query(
    `SELECT status, to_char(clock_in AT TIME ZONE 'Asia/Dhaka', 'HH24:MI:SS') AS clock_in, to_char(clock_out AT TIME ZONE 'Asia/Dhaka', 'HH24:MI:SS') AS clock_out,
            clock_in_source, clock_out_source, id FROM attendance WHERE employee_id = $1 AND date = $2`, [people[n], TODAY])).rows[0]
const short = r => r && [r.status, r.clock_in, r.clock_out, r.clock_in_source, r.clock_out_source]

before(async () => {
    await db.query(`DELETE FROM biometric_punches WHERE device_id IN (SELECT id FROM biometric_devices WHERE serial_number = $1)`, [SN])
    await db.query(`DELETE FROM biometric_devices WHERE serial_number = $1`, [SN])
    await db.query(`DELETE FROM employees WHERE employee_id LIKE 'ZKW-%'`)
    const { rows: [device] } = await db.query(`INSERT INTO biometric_devices (serial_number, name, is_active) VALUES ($1, 'Write test', true) RETURNING id`, [SN])
    for (const [key, level] of [['wadmin', 3], ['wsuper', 2], ['wmember', 5]]) {
        const { rows: [role] } = await db.query(`INSERT INTO roles (name, level) VALUES ($1, $2) ON CONFLICT (name) DO UPDATE SET level = EXCLUDED.level RETURNING id`, [`zktest-${key}`, level])
        const { rows: [user] } = await db.query(`INSERT INTO users (email, password_hash) VALUES ($1, 'x') ON CONFLICT (email) DO UPDATE SET password_hash = 'x' RETURNING id`, [`${key}@zktest.invalid`])
        users[key] = { user: user.id, role: role.id }
        await db.query('DELETE FROM employees WHERE user_id = $1', [user.id])
        const token = await new SignJWT({ userId: user.id, email: 'x@zktest.invalid' }).setProtectedHeader({ alg: 'HS256' }).setIssuedAt().setExpirationTime('1h').sign(new TextEncoder().encode(process.env.TEST_JWT_SECRET))
        cookies[key] = `tt_session=${token}`
    }
    await db.query(`INSERT INTO employees (name, employee_id, user_id, role_id) VALUES ('W admin', 'ZKW-admin', $1, $2), ('W super', 'ZKW-super', $3, $4)`,
        [users.wadmin.user, users.wadmin.role, users.wsuper.user, users.wsuper.role])
    // A–G: duty 09:00–18:00. M is the member who signs in.
    for (const n of ['A', 'B', 'C', 'D', 'E', 'F', 'G', 'M']) {
        const { rows: [e] } = await db.query(
            `INSERT INTO employees (name, employee_id, duty_start_time, duty_end_time, user_id, role_id) VALUES ($1, $2, '09:00', '18:00', $3, $4) RETURNING id`,
            [`Person ${n}`, `ZKW-${n}`, n === 'M' ? users.wmember.user : null, n === 'M' ? users.wmember.role : null])
        people[n] = e.id
        await db.query(`INSERT INTO biometric_user_map (device_id, device_user_id, employee_id) VALUES ($1, $2, $3)`, [device.id, `9${n.charCodeAt(0)}`, e.id])
    }
    await db.query(`INSERT INTO attendance (employee_id, date, status, clock_in) VALUES ($1, $2, 'present', $3)`, [people.B, TODAY, at('09:03:00')]) // website check-in
    await db.query(`INSERT INTO attendance (employee_id, date, status) VALUES ($1, $2, 'absent')`, [people.C, TODAY]) // automatic absent
    await db.query(`INSERT INTO attendance (employee_id, date, status, notes) VALUES ($1, $2, 'leave', 'Approved Leave')`, [people.D, TODAY])
    const { rows: [edited] } = await db.query(`INSERT INTO attendance (employee_id, date, status, clock_in) VALUES ($1, $2, 'present', $3) RETURNING id`, [people.E, TODAY, at('09:30:00')])
    await db.query(`INSERT INTO audit_log (module, action, target_id) VALUES ('attendance', 'update', $1)`, [edited.id])
    const { rows: [sheet] } = await db.query(`INSERT INTO salary_sheets (month) VALUES ($1) ON CONFLICT (month) DO UPDATE SET month = EXCLUDED.month RETURNING id`, [TODAY.slice(0, 7)])
    await db.query(`INSERT INTO salary_entries (salary_sheet_id, employee_id, payment_status, paid_amount) VALUES ($1, $2, 'Paid', 100)`, [sheet.id, people.F])
})
after(async () => {
    await db.query(`DELETE FROM salary_entries WHERE employee_id = $1`, [people.F])
    await db.end()
})
const id = n => `9${n.charCodeAt(0)}`

test('punches from the device are saved to attendance as they arrive', async () => {
    assert.equal((await upload([[id('A'), '09:02:00'], [id('B'), '09:02:00'], [id('C'), '09:40:00'], [id('D'), '09:00:00'], [id('E'), '09:01:00'], [id('F'), '09:00:00'], [id('M'), '09:05:00']])).status, 200)
    assert.deepEqual(short(await row('A')), ['present', '09:02:00', null, 'device', null])            // new day: check-in
    assert.deepEqual(short(await row('B')), ['present', '09:03:00', null, null, null])                // website check-in kept, 09:02 is not a check-out
    assert.deepEqual(short(await row('C')), ['late', '09:40:00', null, 'device', null])               // automatic absent replaced
    assert.deepEqual(short(await row('D')), ['leave', null, null, null, null])                        // leave kept
    assert.deepEqual(short(await row('E')), ['present', '09:30:00', null, null, null])                // admin's change kept
    assert.equal(await row('F'), undefined)                                                         // salary already paid

    await upload([[id('A'), '18:05:00'], [id('B'), '17:30:00']])
    assert.deepEqual(short(await row('A')), ['present', '09:02:00', '18:05:00', 'device', 'device'])  // check-out
    assert.deepEqual(short(await row('B')), ['present', '09:03:00', '17:30:00', null, 'device'])      // device check-out after a website check-in
    await upload([[id('A'), '18:20:00']])
    assert.deepEqual(short(await row('A')).slice(1, 3), ['09:02:00', '18:20:00'])                    // last punch is the check-out

    const daily = await (await api('wadmin', `/api/biometric/daily?date=${TODAY}`)).json()
    const reason = n => daily.notShown.find(x => x.name === `Person ${n}`)?.reason
    assert.match(reason('D'), /leave/)
    assert.match(reason('F'), /paid/)
    assert.equal(reason('A'), undefined)

    // changed by an admin with no check-out yet: a later punch is still the check-out (duty ends 18:00, punch 18:10)
    await upload([[id('E'), '18:10:00']])
    assert.deepEqual(short(await row('E')), ['present', '09:30:00', '18:10:00', null, 'device'])
    await upload([[id('E'), '18:30:00']])
    assert.deepEqual(short(await row('E')).slice(1, 3), ['09:30:00', '18:30:00'])                    // a later punch moves it
})

test('device times can be changed only by a Super Admin; other actions stay open to Admins', async () => {
    const a = await row('A')
    assert.equal((await api('wadmin', `/api/attendance/${a.id}`, 'PATCH', { clock_in: at('08:00:00') })).status, 403)
    assert.equal((await api('wadmin', `/api/attendance/${a.id}`, 'PATCH', { clock_out: at('20:00:00') })).status, 403)
    assert.equal((await api('wadmin', `/api/attendance/${a.id}`, 'PATCH', { clock_out: null })).status, 403)
    assert.equal((await api('wadmin', '/api/attendance', 'POST', { employee_id: people.A, date: TODAY, status: 'absent' })).status, 403)
    // the Edit form sends the same times back with a note: allowed, times stay from the device
    assert.equal((await api('wadmin', `/api/attendance/${a.id}`, 'PATCH', { clock_in: at('09:02:00'), clock_out: at('18:20:00'), notes: 'x' })).status, 200)
    assert.equal((await api('wadmin', `/api/attendance/${a.id}/breaks`, 'POST', {})).status, 201)
    assert.deepEqual(short(await row('A')), ['present', '09:02:00', '18:20:00', 'device', 'device'])
    // Clock Out on a device check-in with no check-out yet: allowed
    const c = await row('C')
    assert.equal((await api('wadmin', `/api/attendance/${c.id}`, 'PATCH', { clock_out: at('17:45:00') })).status, 200)
    assert.deepEqual(short(await row('C')), ['late', '09:40:00', '17:45:00', 'device', null])
    // Leave: allowed
    assert.equal((await api('wadmin', `/api/attendance/${c.id}`, 'PATCH', { status: 'leave', notes: 'Sick', clock_in: null, clock_out: null })).status, 200)
    assert.deepEqual(short(await row('C')), ['leave', null, null, null, null])
    // not a device record: an Admin can still change it
    assert.equal((await api('wadmin', `/api/attendance/${(await row('E')).id}`, 'PATCH', { notes: 'ok' })).status, 200)
    // a Super Admin can; the time becomes a manual time and the device leaves it alone
    assert.equal((await api('wsuper', `/api/attendance/${a.id}`, 'PATCH', { clock_out: at('17:00:00') })).status, 200)
    assert.deepEqual(short(await row('A')), ['present', '09:02:00', '17:00:00', 'device', null])
    await upload([[id('A'), '19:00:00']])
    assert.deepEqual(short(await row('A')).slice(1, 3), ['09:02:00', '17:00:00'])
})

test('the employee\'s own page: device check-in shows, and they can check out there as usual', async () => {
    const me = await (await api('wmember', `/api/attendance/me?date=${TODAY}`)).json()
    assert.deepEqual([me.record.clock_in_source, me.record.clock_out], ['device', null])
    assert.equal((await api('wmember', '/api/attendance/me', 'POST', { action: 'clock_out', date: TODAY })).status, 200)
    const out = await row('M')
    assert.deepEqual([out.clock_in, out.clock_in_source, out.clock_out_source], ['09:05:00', 'device', null])
    await upload([[id('M'), '20:00:00']]) // a later device punch does not replace their own check-out
    assert.equal((await row('M')).clock_out, out.clock_out)
})

test('after a Super Admin deletes the record, the next punch starts the day again', async () => {
    const { id: gone } = await row('M')
    assert.equal((await api('wsuper', `/api/attendance/${gone}`, 'DELETE')).status, 200)
    await api('wadmin', `/api/attendance?date=${TODAY}`) // a page load also saves pending punches
    const after = await row('M')
    assert.ok(!after || after.clock_in === null, 'old punches are not used again')
    await upload([[id('M'), '13:00:00']])
    assert.deepEqual(short(await row('M')).slice(0, 4), ['late', '13:00:00', null, 'device'])
})

test('Mark Attendance by a Super Admin on a device day is kept', async () => {
    await upload([[id('G'), '09:10:00']])
    assert.deepEqual(short(await row('G')), ['present', '09:10:00', null, 'device', null])
    assert.equal((await api('wsuper', '/api/attendance', 'POST', { employee_id: people.G, date: TODAY, status: 'absent', notes: 'Sent home' })).status, 201)
    await api('wadmin', `/api/attendance?date=${TODAY}`) // a page load saves pending punches
    await upload([[id('G'), '17:00:00']])
    assert.deepEqual(short(await row('G')), ['absent', null, null, null, null])
})

test('the punch list shows one day', async () => {
    const res = await api('wadmin', `/api/biometric/punches?date=${TODAY}`)
    assert.equal(res.status, 200)
    const { rows } = await res.json()
    assert.ok(rows.length > 0 && rows.every(r => r.date === TODAY))
    assert.equal((await api('wadmin', '/api/biometric/punches?date=2026-02-30')).status, 400)
    assert.equal((await api('wmember', `/api/biometric/punches?date=${TODAY}`)).status, 403)
})
