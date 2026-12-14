// Tests /api/iclock against a running app and a throwaway LOCAL database. All data here is made up.
//   TEST_DATABASE_URL=postgresql://…@127.0.0.1:…/…  TEST_BASE_URL=http://127.0.0.1:3100
//   TEST_PROXY_SECRET=<same as the app's ZK_PROXY_SECRET>  node --test tests/zkteco/receiver.test.mjs
// With TEST_EXPECT_OFF=1 it only checks that the disabled receiver refuses everything.
import assert from 'node:assert/strict'
import { after, before, beforeEach, test } from 'node:test'
import pg from 'pg'

const BASE = process.env.TEST_BASE_URL || '', SECRET = process.env.TEST_PROXY_SECRET || ''
for (const url of [process.env.TEST_DATABASE_URL || '', BASE]) {
    if (!url || !['127.0.0.1', 'localhost'].includes(new URL(url).hostname)) throw new Error('Refusing to run: these tests only use a local database and app')
}
const OFF = process.env.TEST_EXPECT_OFF === '1'
const db = new pg.Pool({ connectionString: process.env.TEST_DATABASE_URL })
const SN = 'TESTDEVICE01'
const line = (user, time, verify = 1) => `${user}\t${time}\t255\t${verify}\t0\t0\t0\t0\t0\t0\t`
const send = (path, { body, secret = SECRET, method = body === undefined ? 'GET' : 'POST', headers = {} } = {}) =>
    fetch(`${BASE}/api/iclock/${path}`, { method, body, redirect: 'manual', headers: { ...(secret ? { 'x-zk-proxy-secret': secret } : {}), ...headers } })
        .then(async r => ({ status: r.status, text: await r.text() }))
const attlog = (body, sn = SN, opts = {}) => send(`cdata?SN=${sn}&table=ATTLOG&Stamp=9999`, { body, ...opts })
const punches = async () => (await db.query('SELECT * FROM biometric_punches ORDER BY punched_at, raw_line')).rows
// Every existing table that punches must not touch.
const existing = async () => (await db.query(`SELECT
    (SELECT json_agg(t ORDER BY id) FROM attendance t) a, (SELECT json_agg(t ORDER BY id) FROM employees t) e,
    (SELECT json_agg(t ORDER BY id) FROM leave_records t) l, (SELECT json_agg(t ORDER BY id) FROM salary_entries t) s`)).rows[0]

let baseline
before(async () => {
    await db.query(`DELETE FROM employees WHERE employee_id = 'ZKTEST-1'`)
    const { rows: [e] } = await db.query(`INSERT INTO employees (name, employee_id) VALUES ('Test Person', 'ZKTEST-1') RETURNING id`)
    await db.query(`INSERT INTO attendance (employee_id, date, status) VALUES ($1, '2026-12-14', 'absent')`, [e.id])
    await db.query(`INSERT INTO leave_records (employee_id, leave_date) VALUES ($1, '2026-12-15')`, [e.id])
    baseline = await existing()
})
beforeEach(async () => {
    await db.query('TRUNCATE biometric_devices CASCADE')
    await db.query(`INSERT INTO biometric_devices (serial_number, name, is_active) VALUES ($1, 'Test', true), ('INACTIVE01', 'Old', false)`, [SN])
})
after(async () => {
    const now = await existing()
    await db.end()
    assert.deepEqual(now, baseline, 'attendance, employees, leave and salary rows are unchanged')
})

test('switched off: everything is refused and nothing is stored', { skip: !OFF }, async () => {
    for (const r of [await send(`cdata?SN=${SN}&options=all`), await send(`getrequest?SN=${SN}`), await attlog(line(2, '2026-12-14 09:00:00'))]) assert.equal(r.status, 503)
    assert.equal((await punches()).length, 0)
})

const on = (name, fn) => test(name, { skip: OFF }, fn)

on('refuses a missing or wrong proxy secret', async () => {
    for (const secret of ['', 'wrong', 'x'.repeat(SECRET.length)]) assert.equal((await attlog(line(2, '2026-12-14 09:00:00'), SN, { secret })).status, 403)
    assert.equal((await punches()).length, 0)
})

on('refuses unknown and inactive devices, and bad serial numbers', async () => {
    for (const sn of ['UNKNOWN001', 'INACTIVE01']) {
        assert.equal((await attlog(line(2, '2026-12-14 09:00:00'), sn)).status, 403)
        assert.equal((await send(`cdata?SN=${sn}&options=all`)).status, 403)
        assert.equal((await send(`getrequest?SN=${sn}`)).status, 403)
    }
    for (const q of ['', 'SN=', 'SN=a%27--bb', `SN=${SN}&sn=${SN}`]) assert.equal((await send(`cdata?${q}&table=ATTLOG`, { body: 'x' })).status, 400)
    assert.equal((await punches()).length, 0)
})

on('setup asks for attendance only; heartbeat and device information get OK', async () => {
    const r = await send(`cdata?SN=${SN}&options=all&language=69&pushver=2.4.1&DeviceType=att&PushOptionsFlag=1`)
    assert.equal(r.status, 200)
    assert.match(r.text, /^GET OPTION FROM: TESTDEVICE01\r\n/)
    assert.match(r.text, /TransFlag=TransData AttLog\r\n/)
    assert.doesNotMatch(r.text, /TimeZone|ResLog/)
    assert.deepEqual(await send(`cdata?SN=${SN}&table=options`, { body: 'FWVersion=1' }), { status: 200, text: 'OK' })
    assert.deepEqual(await send(`getrequest?SN=${SN}`), { status: 200, text: 'OK' })
    assert.ok((await db.query('SELECT last_seen_at FROM biometric_devices WHERE serial_number = $1', [SN])).rows[0].last_seen_at)
})

on('stores punches with the right time, and a resend adds nothing', async () => {
    const body = [line(2, '2026-12-14 12:38:31'), line(7, '2026-12-12 18:10:31', 16), line('02', '2026-12-14 12:38:31')].join('\n') + '\n'
    assert.deepEqual(await attlog(body), { status: 200, text: 'OK: 3' })
    assert.deepEqual(await attlog(body), { status: 200, text: 'OK: 3' })
    const rows = await punches()
    assert.equal(rows.length, 3)
    assert.equal(rows[0].punched_at.toISOString(), '2026-12-12T12:10:31.000Z')
    assert.deepEqual([rows[0].device_user_id, rows[0].status_code, rows[0].verify_code, rows[0].state, rows[0].parse_error], ['7', 255, 16, 'raw', null])
    assert.equal(rows[0].raw_line, line(7, '2026-12-12 18:10:31', 16))
})

on('the same upload sent 20 times at once is stored once', async () => {
    const body = [line(2, '2026-12-14 09:00:00'), line(3, '2026-12-14 09:00:01'), line(2, '2026-12-14 09:00:00')].join('\r\n')
    const replies = await Promise.all(Array.from({ length: 20 }, () => attlog(body)))
    assert.ok(replies.every(r => r.status === 200 && r.text === 'OK: 3'))
    assert.equal((await punches()).length, 2)
})

on('unreadable lines are kept for review and do not block good ones', async () => {
    const template = 'TMP=' + 'QUJDREVG123'.repeat(30)
    const body = [line(2, '2026-12-14 09:00:00'), line(2, '2026-02-30 09:00:00'), line(2, 'not a time'), `\t2026-12-14 09:00:00\t255`, template, 'a\u0000b'].join('\n')
    for (let i = 0; i < 2; i++) assert.deepEqual(await attlog(body), { status: 200, text: 'OK: 6' })
    const rows = await punches()
    assert.equal(rows.length, 6)
    assert.equal(rows.filter(r => r.parse_error).length, 5)
    assert.ok(!JSON.stringify(rows).includes('QUJDREVG'), 'template text is not stored')
})

on('biometric and user uploads are discarded; unknown tables are refused', async () => {
    for (const table of ['OPERLOG', 'BIODATA', 'ATTPHOTO', 'USERINFO', 'FINGERTMP']) {
        assert.deepEqual(await send(`cdata?SN=${SN}&table=${table}`, { body: 'USER PIN=2\tPasswd=1234\tCard=99' }), { status: 200, text: 'OK' })
    }
    assert.equal((await send(`cdata?SN=${SN}&table=RTLOG`, { body: 'x' })).status, 501)
    assert.equal((await send(`cdata?SN=${SN}`, { body: 'x' })).status, 501)
    assert.equal((await punches()).length, 0)
})

on('oversized and compressed uploads are not confirmed', async () => {
    assert.equal((await attlog('x'.repeat(2 * 1024 * 1024 + 1))).status, 413)
    assert.equal((await attlog('x', SN, { headers: { 'content-encoding': 'gzip' } })).status, 415)
    assert.equal((await punches()).length, 0)
})

on('database failure: 503 and nothing half-saved, then the retry works', async () => {
    const body = [line(2, '2026-12-14 09:00:00'), line(66, '2026-12-14 09:05:00')].join('\n')
    // Fails on the second punch, after the first one was inserted.
    await db.query(`ALTER TABLE biometric_punches ADD CONSTRAINT test_fail CHECK (device_user_id <> '66')`)
    try { assert.equal((await attlog(body)).status, 503) } finally { await db.query('ALTER TABLE biometric_punches DROP CONSTRAINT test_fail') }
    assert.equal((await punches()).length, 0)

    // Fails at COMMIT itself.
    await db.query(`CREATE FUNCTION test_fail() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'commit failed'; END $$`)
    await db.query(`CREATE CONSTRAINT TRIGGER test_fail AFTER INSERT ON biometric_punches DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION test_fail()`)
    try { assert.equal((await attlog(body)).status, 503) } finally { await db.query('DROP TRIGGER test_fail ON biometric_punches; DROP FUNCTION test_fail()') }
    assert.equal((await punches()).length, 0)

    assert.deepEqual(await attlog(body), { status: 200, text: 'OK: 2' })
    assert.equal((await punches()).length, 2)
})

on('a lost database connection gives 503, then recovers', async () => {
    const lock = await db.connect()
    await lock.query('BEGIN; LOCK TABLE biometric_punches IN ACCESS EXCLUSIVE MODE')
    const pending = attlog(line(2, '2026-12-14 09:00:00'))
    let killed = 0
    for (let i = 0; i < 50 && !killed; i++) {
        await new Promise(r => setTimeout(r, 100))
        killed = (await db.query(`SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE wait_event_type = 'Lock' AND query LIKE '%INSERT INTO biometric_punches%' AND pid <> pg_backend_pid()`)).rowCount
    }
    await lock.query('ROLLBACK'); lock.release()
    assert.equal(killed, 1)
    assert.equal((await pending).status, 503)
    assert.equal((await punches()).length, 0)
    assert.equal((await attlog(line(2, '2026-12-14 09:00:00'))).status, 200)
})
