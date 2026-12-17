// The read-only preview API. Same local-only setup as admin.test.mjs. All data here is made up.
import assert from 'node:assert/strict'
import { after, before, test } from 'node:test'
import { SignJWT } from 'jose'
import pg from 'pg'

const BASE = process.env.TEST_BASE_URL || ''
for (const url of [process.env.TEST_DATABASE_URL || '', BASE]) {
    if (!url || !['127.0.0.1', 'localhost'].includes(new URL(url).hostname)) throw new Error('Refusing to run: these tests only use a local database and app')
}
const db = new pg.Pool({ connectionString: process.env.TEST_DATABASE_URL })
// Yesterday, unless that was last month (those days always go to review).
const dhaka = offset => new Date(Date.now() + 6 * 3600_000 + offset * 86_400_000).toISOString().slice(0, 10)
const DATE = dhaka(-1).slice(0, 7) === dhaka(0).slice(0, 7) ? dhaka(-1) : dhaka(0)
const NEXT = new Date(Date.parse(DATE) + 86_400_000).toISOString().slice(0, 10)
const everything = async () => {
    const { rows } = await db.query(`SELECT tablename FROM pg_tables WHERE schemaname = 'public' ORDER BY 1`)
    const out = {}
    for (const { tablename: t } of rows) out[t] = (await db.query(`SELECT md5(COALESCE(string_agg(x::text, '|' ORDER BY x::text), '')) AS h FROM "${t}" x`)).rows[0].h
    return out
}
const cookies = {}, people = {}
let baseline
const get = (who, month = DATE.slice(0, 7)) => fetch(`${BASE}/api/biometric/attendance-preview?month=${month}`, { headers: who ? { cookie: cookies[who] } : {} })

before(async () => {
    await db.query('TRUNCATE biometric_devices CASCADE')
    for (const [key, level] of [['admin', 3], ['member', 5]]) {
        const { rows: [role] } = await db.query(`INSERT INTO roles (name, level) VALUES ($1, $2) ON CONFLICT (name) DO UPDATE SET level = EXCLUDED.level RETURNING id`, [`zktest-${key}`, level])
        const { rows: [user] } = await db.query(`INSERT INTO users (email, password_hash) VALUES ($1, 'x') ON CONFLICT (email) DO UPDATE SET password_hash = 'x' RETURNING id`, [`${key}@zktest.invalid`])
        await db.query('DELETE FROM employees WHERE user_id = $1', [user.id])
        await db.query(`INSERT INTO employees (name, employee_id, user_id, role_id) VALUES ($1, $2, $3, $4)`, [`Test ${key}`, `ZK-${key}`, user.id, role.id])
        const token = await new SignJWT({ userId: user.id, email: 'x@zktest.invalid' }).setProtectedHeader({ alg: 'HS256' }).setIssuedAt().setExpirationTime('1h').sign(new TextEncoder().encode(process.env.TEST_JWT_SECRET))
        cookies[key] = `tt_session=${token}`
    }
    await db.query(`DELETE FROM employees WHERE employee_id LIKE 'ZKP-%'`)
    const { rows: [device] } = await db.query(`INSERT INTO biometric_devices (serial_number, name, is_active) VALUES ('PREVIEW001', 'Office', true) RETURNING id`)
    const add = async (n, start, end, times) => {
        const { rows: [e] } = await db.query(`INSERT INTO employees (name, employee_id, duty_start_time, duty_end_time) VALUES ($1, $2, $3, $4) RETURNING id`, [`Person ${n}`, `ZKP-${n}`, start, end])
        people[n] = e.id
        await db.query(`INSERT INTO biometric_user_map (device_id, device_user_id, employee_id) VALUES ($1, $2, $3)`, [device.id, n, e.id])
        for (const t of times) await db.query(`INSERT INTO biometric_punches (device_id, device_user_id, punched_at, raw_line) VALUES ($1, $2, $3, 'test')`, [device.id, n, `${t.length > 8 ? t : `${DATE} ${t}`}+06:00`])
    }
    await add('1', '09:00', '23:50', ['23:50:30', '09:05:00'])       // late-night check-out, stored out of order
    await add('2', '10:00', '20:00', ['10:20:00', '20:00:00'])       // automatic absent
    await add('3', '09:00', '17:00', ['09:00:00', '17:00:00'])       // approved leave
    await add('4', '09:00', '17:00', ['09:00:10', '17:00:20'])       // already entered
    await add('5', null, null, ['09:00:00', '17:00:00'])             // no schedule
    await add('6', '09:00', '23:50', ['09:00:00', `${NEXT} 00:20:00`]) // after midnight
    // Payroll: 7 Paid, 8 partly paid, 9 unpaid, 10 Paid for the month before only, 11 partly paid and on leave
    for (const n of ['7', '8', '9', '10', '11']) await add(n, '09:00', '17:00', ['09:00:00', '17:00:00'])
    const sheet = async month => (await db.query(`INSERT INTO salary_sheets (month) VALUES ($1) ON CONFLICT (month) DO UPDATE SET month = EXCLUDED.month RETURNING id`, [month])).rows[0].id
    const current = await sheet(DATE.slice(0, 7)), previous = await sheet(new Date(Date.parse(`${DATE.slice(0, 7)}-01`) - 86_400_000).toISOString().slice(0, 7))
    for (const [n, id, status, paid] of [['7', current, 'Paid', 0], ['8', current, 'Unpaid', 100], ['9', current, 'Unpaid', 0], ['10', previous, 'Paid', 100], ['10', current, 'Unpaid', 0], ['11', current, 'Unpaid', 100]]) {
        await db.query(`INSERT INTO salary_entries (salary_sheet_id, employee_id, payment_status, paid_amount) VALUES ($1, $2, $3, $4)`, [id, people[n], status, paid])
    }
    await db.query(`INSERT INTO leave_records (employee_id, leave_date, status) VALUES ($1, $2, 'approved')`, [people[11], DATE])
    await db.query(`INSERT INTO biometric_punches (device_id, device_user_id, punched_at, raw_line) VALUES ($1, '99', $2, 'test')`, [device.id, `${DATE} 09:00:00+06:00`])
    await db.query(`INSERT INTO attendance (employee_id, date, status) VALUES ($1, $2, 'absent')`, [people[2], DATE])
    await db.query(`INSERT INTO leave_records (employee_id, leave_date, status) VALUES ($1, $2, 'approved')`, [people[3], DATE])
    await db.query(`INSERT INTO attendance (employee_id, date, status, clock_in, clock_out) VALUES ($1, $2, 'present', $3, $4)`, [people[4], DATE, `${DATE} 09:00:00+06:00`, `${DATE} 17:00:00+06:00`])
    baseline = await everything()
})
after(async () => {
    const now = await everything()
    await db.end()
    assert.deepEqual(now, baseline, 'no table in the database changed')
})

test('needs Admin access and a valid month', async () => {
    assert.equal((await get(null)).status, 401)
    assert.equal((await get('member')).status, 403)
    assert.equal((await get('admin', '2026-13')).status, 400)
})

test('shows what would happen to each day', async () => {
    const res = await get('admin')
    assert.equal(res.status, 200)
    const { counts, days } = await res.json()
    const of = n => days.find(d => d.date === DATE && d.device_user_id === n)
    assert.deepEqual([of('1').action, of('1').proposed], ['create', { status: 'present', clock_in: '09:05:00', clock_out: '23:50:30' }])
    assert.deepEqual([of('2').action, of('2').proposed.status, of('2').current.status], ['update', 'late', 'absent'])
    assert.deepEqual([of('3').action, of('3').reasons[0]], ['review', 'On leave that day: the leave is kept'])
    assert.equal(of('4').action, 'skip')
    assert.deepEqual([of('5').action, of('5').proposed, of('5').reasons], ['create', { status: 'present', clock_in: '09:00:00', clock_out: '17:00:00' }, ['No attendance yet']])
    assert.match(of('6').reasons[0], /next day/)
    assert.match(of('99').reasons[0], /not linked/)
    const after = days.find(d => d.date === NEXT && d.device_user_id === '6')
    if (NEXT.slice(0, 7) === DATE.slice(0, 7)) assert.deepEqual([after.action, after.proposed], ['review', null])
    const paidReason = 'Salary for this month has already been paid'
    assert.deepEqual([of('7').action, of('7').reasons], ['review', [paidReason]])
    for (const n of ['8', '9', '10']) assert.deepEqual([n, of(n).action, of(n).reasons], [n, 'create', ['No attendance yet']])
    assert.deepEqual([of('11').action, of('11').reasons], ['review', ['On leave that day: the leave is kept']])
    assert.equal(counts.create + counts.update + counts.skip + counts.review, days.length)
})

