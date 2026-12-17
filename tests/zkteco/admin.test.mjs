// Tests the Biometric Devices and Device Punches APIs. Same local-only setup as receiver.test.mjs, plus
// TEST_JWT_SECRET=<same as the app's JWT_SECRET>. All data here is made up.
import assert from 'node:assert/strict'
import { after, before, test } from 'node:test'
import { SignJWT } from 'jose'
import pg from 'pg'

const BASE = process.env.TEST_BASE_URL || ''
for (const url of [process.env.TEST_DATABASE_URL || '', BASE]) {
    if (!url || !['127.0.0.1', 'localhost'].includes(new URL(url).hostname)) throw new Error('Refusing to run: these tests only use a local database and app')
}
const db = new pg.Pool({ connectionString: process.env.TEST_DATABASE_URL })
const person = {} // key -> { id, cookie }
const addPerson = async (key, level) => {
    const { rows: [role] } = await db.query(`INSERT INTO roles (name, level) VALUES ($1, $2) ON CONFLICT (name) DO UPDATE SET level = EXCLUDED.level RETURNING id`, [`zktest-${key}`, level])
    const { rows: [user] } = await db.query(`INSERT INTO users (email, password_hash) VALUES ($1, 'x') ON CONFLICT (email) DO UPDATE SET password_hash = 'x' RETURNING id`, [`${key}@zktest.invalid`])
    await db.query('DELETE FROM employees WHERE user_id = $1', [user.id])
    const { rows: [e] } = await db.query(`INSERT INTO employees (name, employee_id, user_id, role_id) VALUES ($1, $2, $3, $4) RETURNING id`, [`Test ${key}`, `ZK-${key}`, user.id, role.id])
    const token = await new SignJWT({ userId: user.id, email: `${key}@zktest.invalid` }).setProtectedHeader({ alg: 'HS256' }).setIssuedAt().setExpirationTime('1h').sign(new TextEncoder().encode(process.env.TEST_JWT_SECRET))
    person[key] = { id: e.id, cookie: `tt_session=${token}` }
}
const call = async (who, method, path, body) => {
    const r = await fetch(`${BASE}/api/biometric/${path}`, { method, headers: { ...(who ? { cookie: person[who].cookie } : {}), 'content-type': 'application/json' }, body: body && JSON.stringify(body) })
    return { status: r.status, data: await r.json().catch(() => null) }
}
// Linking a device user saves their recent punches to attendance (by design), so this test's own people are left out.
const existing = async () => (await db.query(`SELECT (SELECT json_agg(t ORDER BY id) FROM attendance t WHERE t.employee_id NOT IN (SELECT id FROM employees WHERE employee_id LIKE 'ZK-%')) a, (SELECT json_agg(t ORDER BY id) FROM employees t) e,
    (SELECT json_agg(t ORDER BY id) FROM leave_records t) l, (SELECT json_agg(t ORDER BY id) FROM salary_entries t) s`)).rows[0]
const punch = (device, user, time) => db.query(`INSERT INTO biometric_punches (device_id, device_user_id, punched_at, raw_line) VALUES ($1, $2, $3, 'test')`, [device, user, `${time}+06:00`])

let baseline, device, second
before(async () => {
    await db.query('TRUNCATE biometric_devices CASCADE')
    for (const [k, l] of [['super', 2], ['admin', 3], ['member', 5], ['other', 5]]) await addPerson(k, l)
    baseline = await existing()
})
after(async () => {
    const now = await existing()
    await db.end()
    assert.deepEqual(now, baseline, 'attendance, employees, leave and salary rows are unchanged')
})

test('access: devices and links need Super Admin; punches need Admin', async () => {
    const u = '00000000-0000-4000-8000-000000000000'
    for (const [method, path, body] of [['GET', 'devices'], ['POST', 'devices', {}], ['PATCH', 'devices', {}], ['DELETE', `devices?id=${u}`], ['POST', 'mappings', {}], ['DELETE', `mappings?id=${u}`]]) {
        assert.equal((await call(null, method, path, body)).status, 401)
        assert.equal((await call('admin', method, path, body)).status, 403)
        assert.equal((await call('member', method, path, body)).status, 403)
    }
    assert.equal((await call(null, 'GET', 'punches?month=2026-12')).status, 401)
    assert.equal((await call('member', 'GET', 'punches?month=2026-12')).status, 403)
    assert.equal((await call('admin', 'GET', 'punches?month=2026-12')).status, 200)
    assert.equal((await call('admin', 'GET', 'punches?month=2026-13')).status, 400)
})

test('register, rename and block a device', async () => {
    for (const b of [{ serial_number: 'a b', name: 'x' }, { serial_number: 'GOODSERIAL1', name: ' ' }, null]) assert.equal((await call('super', 'POST', 'devices', b)).status, 400)
    const r = await call('super', 'POST', 'devices', { serial_number: ' PAGEDEVICE1 ', name: 'Office' })
    assert.equal(r.status, 201); device = r.data.id
    assert.equal((await call('super', 'POST', 'devices', { serial_number: 'PAGEDEVICE1', name: 'Again' })).status, 409)
    second = (await call('super', 'POST', 'devices', { serial_number: 'PAGEDEVICE2', name: 'Gate' })).data.id
    assert.deepEqual((await call('super', 'PATCH', 'devices', { id: device, is_active: false })).data, { name: 'Office', is_active: false })
    assert.deepEqual((await call('super', 'PATCH', 'devices', { id: device, name: 'Main', is_active: true })).data, { name: 'Main', is_active: true })
    assert.equal((await call('super', 'PATCH', 'devices', { id: device, is_active: 'no' })).status, 400)
    assert.equal((await call('super', 'PATCH', 'devices', { id: "x' OR 1=1" })).status, 404)
})

test('unlinked users are shown, then linked, changed and unlinked', async () => {
    // 23:59:30 and 00:00:10 in Bangladesh are different days, although the same day in UTC.
    for (const t of ['2026-12-14 18:01:00', '2026-12-14 09:02:03', '2026-12-14 13:00:00', '2026-12-13 23:59:30', '2026-12-01 00:00:10', '2026-11-30 23:59:59']) await punch(device, '2', t)
    await punch(second, '9', '2026-12-14 08:55:00')
    const month = async () => (await call('admin', 'GET', 'punches?month=2026-12')).data.rows
    const before = await month()
    assert.deepEqual(before.map(r => [r.date, r.unlinked_user_id, r.times.length]), [['2026-12-14', '9', 1], ['2026-12-14', '2', 3], ['2026-12-13', '2', 1], ['2026-12-01', '2', 1]])
    assert.deepEqual(before[1].times, ['09:02:03', '13:00:00', '18:01:00'])
    const cfg = (await call('super', 'GET', 'devices')).data
    assert.deepEqual(cfg.devices[0].users.map(u => [u.device_user_id, u.punches, u.mapping_id]), [['2', 6, null]])

    const link = (device_id, device_user_id, who) => call('super', 'POST', 'mappings', { device_id, device_user_id, employee_id: person[who]?.id })
    assert.equal((await link(device, '2', 'nobody')).status, 400)
    assert.equal((await link(device, '2;', 'member')).status, 400)
    assert.equal((await link(device, '2', 'member')).status, 200)
    assert.equal((await link(device, '3', 'member')).status, 409) // one User ID per person on a device
    assert.equal((await link(second, '9', 'member')).status, 200) // but two devices are fine
    const linked = await month()
    assert.equal(linked.length, 3)
    assert.deepEqual([linked[0].employee_name, linked[0].times[0], linked[0].times.at(-1), linked[0].devices], ['Test member', '08:55:00', '18:01:00', ['Gate', 'Main']])

    assert.equal((await link(device, '2', 'other')).status, 200)
    const users = (await call('super', 'GET', 'devices')).data.devices[0].users
    assert.deepEqual(users.map(u => u.employee_name), ['Test other'])
    assert.equal((await call('super', 'DELETE', `mappings?id=${users[0].mapping_id}`)).status, 200)
    assert.equal((await db.query('SELECT 1 FROM biometric_punches')).rowCount, 7)
})

test('a device with punches cannot be deleted; an unused one can', async () => {
    assert.equal((await call('super', 'DELETE', `devices?id=${device}`)).status, 409)
    const { data } = await call('super', 'POST', 'devices', { serial_number: 'MISTYPED01', name: 'Wrong' })
    assert.equal((await call('super', 'DELETE', `devices?id=${data.id}`)).status, 200)
    assert.equal((await call('super', 'DELETE', `devices?id=${data.id}`)).status, 404)
})

test('a refused device is listed until it is registered', { skip: !process.env.TEST_PROXY_SECRET }, async () => {
    const hit = () => fetch(`${BASE}/api/iclock/getrequest?SN=STRANGER01`, { headers: { 'x-zk-proxy-secret': process.env.TEST_PROXY_SECRET } })
    assert.equal((await hit()).status, 403)
    const names = async () => (await call('super', 'GET', 'devices')).data.unregistered.map(u => u.serial_number)
    assert.ok((await names()).includes('STRANGER01'))
    await call('super', 'POST', 'devices', { serial_number: 'STRANGER01', name: 'Found' })
    assert.ok(!(await names()).includes('STRANGER01'))
    assert.equal((await hit()).status, 200)
})
