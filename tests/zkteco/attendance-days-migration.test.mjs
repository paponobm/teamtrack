// Tests the biometric_attendance_days migration and its rollback. Creates its own empty database on a
// LOCAL server, and drops it afterwards. All data here is made up.
//   TEST_DATABASE_URL=postgresql://…@127.0.0.1:…/…  node --test tests/zkteco/attendance-days-migration.test.mjs
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { cpSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { after, before, test } from 'node:test'
import { fileURLToPath } from 'node:url'
import pg from 'pg'

const server = process.env.TEST_DATABASE_URL || ''
if (!server || !['127.0.0.1', 'localhost'].includes(new URL(server).hostname)) throw new Error('Refusing to run: this test only uses a local database server')

const ROOT = fileURLToPath(new URL('../..', import.meta.url))
const NAME = '20261214120000_biometric_attendance_days', FOLDER = path.join(ROOT, 'prisma/migrations', NAME)
const DB = `zk_migration_test_${process.pid}`
const url = Object.assign(new URL(server), { pathname: `/${DB}` }).toString()
const admin = new pg.Client({ connectionString: server })
let db, temp
const ids = {}

// The URL is always passed explicitly, so Prisma can't fall back to the one in .env.
const prisma = (...args) => execFileSync(path.join(ROOT, 'node_modules/.bin/prisma'), args, { cwd: temp, env: { ...process.env, DATABASE_URL: url }, encoding: 'utf8', stdio: 'pipe' })
const schemaOf = async () => (await db.query(`SELECT table_name, column_name, data_type, is_nullable, column_default FROM information_schema.columns
    WHERE table_schema = 'public' AND table_name <> 'biometric_attendance_days' ORDER BY 1, 2`)).rows
const dataOf = async () => (await db.query(`SELECT (SELECT json_agg(t ORDER BY id) FROM attendance t) a, (SELECT json_agg(t ORDER BY id) FROM employees t) e,
    (SELECT json_agg(t ORDER BY id) FROM leave_records t) l, (SELECT json_agg(t ORDER BY id) FROM salary_entries t) s, (SELECT json_agg(t ORDER BY id) FROM biometric_punches t) p`)).rows[0]
const at = time => `2026-12-14 ${time}+06:00`
const record = (over = {}) => {
    const r = { employee_id: ids.one, date: '2026-12-14', attendance_id: ids.attendance, action: 'created', written_status: 'present', written_clock_in: at('09:00:00'), written_clock_out: at('23:50:00'),
        clock_in_punch_id: ids.p1, clock_out_punch_id: ids.p3, punch_ids: [ids.p1, ids.p2, ids.p3], applied_by: ids.boss, ...over }
    const keys = Object.keys(r)
    return db.query(`INSERT INTO biometric_attendance_days (${keys}) VALUES (${keys.map((_, i) => `$${i + 1}`)})
        ON CONFLICT (employee_id, date) DO UPDATE SET written_clock_out = EXCLUDED.written_clock_out, clock_out_punch_id = EXCLUDED.clock_out_punch_id, punch_ids = EXCLUDED.punch_ids, updated_at = now() RETURNING *`, Object.values(r))
}
// How a manual change is recognised.
const changed = async () => (await db.query(`SELECT (a.id IS NULL OR a.status IS DISTINCT FROM d.written_status OR a.clock_in IS DISTINCT FROM d.written_clock_in
    OR a.clock_out IS DISTINCT FROM d.written_clock_out OR COALESCE(a.notes, '') <> '') AS c FROM biometric_attendance_days d LEFT JOIN attendance a ON a.id = d.attendance_id WHERE d.employee_id = $1`, [ids.one])).rows[0].c
const rolledBack = async fn => { await db.query('BEGIN'); try { await fn() } finally { await db.query('ROLLBACK') } }
const rejects = (over, constraint) => rolledBack(() => assert.rejects(record(over), err => err.constraint === constraint || assert.fail(`${err.constraint}: ${err.message}`)))

let before0, data0
before(async () => {
    await admin.connect()
    await admin.query(`CREATE DATABASE ${DB}`)
    temp = mkdtempSync(path.join(tmpdir(), 'zk-migration-'))
    cpSync(path.join(ROOT, 'prisma'), path.join(temp, 'prisma'), { recursive: true })
    rmSync(path.join(temp, 'prisma/migrations', NAME), { recursive: true })
    prisma('migrate', 'deploy') // everything before this migration
    db = new pg.Client({ connectionString: url })
    await db.connect()
    const one = async (sql, params) => (await db.query(`${sql} RETURNING id`, params)).rows[0].id
    ids.one = await one(`INSERT INTO employees (name) VALUES ('Test One')`)
    ids.two = await one(`INSERT INTO employees (name) VALUES ('Test Two')`)
    ids.boss = await one(`INSERT INTO employees (name) VALUES ('Test Boss')`)
    ids.attendance = await one(`INSERT INTO attendance (employee_id, date, status, clock_in, clock_out) VALUES ($1, '2026-12-14', 'present', $2, $3)`, [ids.one, at('09:00:00'), at('23:50:00')])
    const sheet = await one(`INSERT INTO salary_sheets (month) VALUES ('2026-12')`)
    await one(`INSERT INTO salary_entries (salary_sheet_id, employee_id) VALUES ($1, $2)`, [sheet, ids.one])
    await one(`INSERT INTO leave_records (employee_id, leave_date) VALUES ($1, '2026-12-20')`, [ids.one])
    const device = await one(`INSERT INTO biometric_devices (serial_number, name) VALUES ('MIGRATION1', 'Test')`)
    for (const [key, time] of [['p1', '09:00:00'], ['p2', '13:00:00'], ['p3', '23:50:00']]) {
        ids[key] = await one(`INSERT INTO biometric_punches (device_id, device_user_id, punched_at, raw_line) VALUES ($1, '2', $2, 'test')`, [device, at(time)])
    }
    before0 = await schemaOf(); data0 = await dataOf()
})
after(async () => {
    await db?.end()
    await admin.query(`DROP DATABASE IF EXISTS ${DB} WITH (FORCE)`)
    await admin.end()
    if (temp) rmSync(temp, { recursive: true, force: true })
})

test('applies on its own, changes nothing that exists, and matches schema.prisma', async () => {
    cpSync(FOLDER, path.join(temp, 'prisma/migrations', NAME), { recursive: true })
    prisma('migrate', 'deploy')
    assert.deepEqual(await schemaOf(), before0)
    assert.deepEqual(await dataOf(), data0)
    assert.match(prisma('migrate', 'status'), /up to date/)
    assert.doesNotMatch(prisma('migrate', 'diff', '--from-url', url, '--to-schema-datamodel', 'prisma/schema.prisma', '--script'), /biometric/)
})

test('one record per employee and day; running again updates the same record', async () => {
    await rolledBack(async () => {
        const a = (await record({ written_clock_out: at('13:00:00'), clock_out_punch_id: ids.p2, punch_ids: [ids.p1, ids.p2] })).rows[0]
        const b = (await record()).rows[0], c = (await record()).rows[0]
        assert.equal(a.id, b.id); assert.equal(b.id, c.id)
        assert.deepEqual(c.punch_ids, [ids.p1, ids.p2, ids.p3])
        assert.equal((await db.query('SELECT 1 FROM biometric_attendance_days')).rowCount, 1)
    })
    // A second connection writing the same day at the same moment.
    const other = new pg.Client({ connectionString: url })
    await other.connect()
    const insert = `INSERT INTO biometric_attendance_days (employee_id, date, action, written_status, written_clock_in, clock_in_punch_id, punch_ids)
        VALUES ('${ids.one}', '2026-12-14', 'created', 'present', '${at('09:00:00')}', '${ids.p1}', '{${ids.p1}}')`
    try {
        await db.query('BEGIN'); await db.query(insert)
        const second = assert.rejects(other.query(insert), { constraint: 'biometric_attendance_days_employee_id_date_key' })
        await db.query('COMMIT')
        await second
    } finally { await other.end(); await db.query('DELETE FROM biometric_attendance_days') }
    // One attendance row can't belong to two records.
    await rolledBack(async () => { await record(); await assert.rejects(record({ employee_id: ids.two }), { constraint: 'biometric_attendance_days_attendance_id_key' }) })
})

test('refuses wrong values', async () => {
    const none = '00000000-0000-4000-8000-000000000000', P = 'biometric_attendance_days_'
    await rejects({ action: 'deleted' }, `${P}values_check`)
    await rejects({ written_status: 'absent' }, `${P}values_check`)
    await rejects({ date: '2026-12-13' }, `${P}times_check`)
    await rejects({ written_clock_out: '2026-12-15 00:00:00+06:00' }, `${P}times_check`)
    await rejects({ written_clock_out: at('08:59:00') }, `${P}times_check`)
    await rejects({ clock_out_punch_id: null }, `${P}punches_check`)
    await rejects({ written_clock_out: null }, `${P}punches_check`)
    await rejects({ punch_ids: [] }, `${P}punches_check`)
    await rejects({ punch_ids: [ids.p1, null, ids.p3] }, `${P}punches_check`)
    await rejects({ punch_ids: [ids.p1, ids.p2] }, `${P}punches_check`)
    await rejects({ employee_id: none }, `${P}employee_id_fkey`)
    await rejects({ attendance_id: none }, `${P}attendance_id_fkey`)
    await rejects({ clock_in_punch_id: none, punch_ids: [none, ids.p3] }, `${P}clock_in_punch_id_fkey`)
    await rolledBack(() => record({ written_clock_out: at('23:59:59') }))
    await rolledBack(() => record({ written_clock_out: null, clock_out_punch_id: null, punch_ids: [ids.p1] }))
})

test('manual edits and deletions of attendance can be recognised', async () => {
    const edits = [`UPDATE attendance SET clock_out = '${at('18:00:00')}' WHERE id = $1`, `UPDATE attendance SET clock_out = NULL WHERE id = $1`, `UPDATE attendance SET clock_in = '${at('09:00:01')}' WHERE id = $1`,
        `UPDATE attendance SET status = 'leave' WHERE id = $1`, `UPDATE attendance SET notes = 'checked' WHERE id = $1`, `DELETE FROM attendance WHERE id = $1`]
    for (const sql of edits) await rolledBack(async () => { await record(); assert.equal(await changed(), false); await db.query(sql, [ids.attendance]); assert.equal(await changed(), true, sql) })
    await rolledBack(async () => { // deleted, then marked absent again by TeamTrack
        await record(); await db.query('DELETE FROM attendance WHERE id = $1', [ids.attendance])
        await db.query(`INSERT INTO attendance (employee_id, date, status) VALUES ($1, '2026-12-14', 'absent')`, [ids.one])
        assert.equal(await changed(), true)
    })
})

test('deleting an employee, an admin or a punch cannot erase the history', async () => {
    const refused = (sql, id, constraint) => rolledBack(async () => {
        await record()
        await db.query('SAVEPOINT s')
        await assert.rejects(db.query(sql, [id]), { constraint })
        await db.query('ROLLBACK TO s')
        const { rows } = await db.query('SELECT employee_id, applied_by FROM biometric_attendance_days')
        assert.deepEqual(rows, [{ employee_id: ids.one, applied_by: ids.boss }])
        assert.deepEqual(await dataOf(), data0) // attendance, salary and leave were not removed along the way
    })
    await refused('DELETE FROM employees WHERE id = $1', ids.one, 'biometric_attendance_days_employee_id_fkey')
    await refused('DELETE FROM employees WHERE id = $1', ids.boss, 'biometric_attendance_days_applied_by_fkey')
    await refused('DELETE FROM biometric_punches WHERE id = $1', ids.p1, 'biometric_attendance_days_clock_in_punch_id_fkey')
    await refused('DELETE FROM biometric_punches WHERE id = $1', ids.p3, 'biometric_attendance_days_clock_out_punch_id_fkey')
})

test('deactivating still works, and people without device history can still be deleted', async () => {
    await rolledBack(async () => {
        await record()
        for (const id of [ids.one, ids.boss]) { // what TeamTrack's Deactivate does
            assert.equal((await db.query(`UPDATE employees SET is_active = false, termination_date = '2026-12-31', updated_at = NOW() WHERE id = $1`, [id])).rowCount, 1)
        }
        assert.equal((await db.query('DELETE FROM employees WHERE id = $1', [ids.two])).rowCount, 1)
        assert.equal((await db.query('SELECT 1 FROM biometric_attendance_days')).rowCount, 1)
    })
    await rolledBack(async () => { // an automatic write has no admin
        assert.equal((await record({ applied_by: null })).rows[0].applied_by, null)
        assert.equal((await db.query('DELETE FROM employees WHERE id = $1', [ids.boss])).rowCount, 1)
    })
})

test('rollback removes only this table, and the migration can be applied again', async () => {
    await record()
    await db.query(readFileSync(path.join(FOLDER, 'rollback.sql'), 'utf8'))
    assert.equal((await db.query(`SELECT to_regclass('biometric_attendance_days') AS t`)).rows[0].t, null)
    assert.deepEqual(await schemaOf(), before0)
    assert.deepEqual(await dataOf(), data0)
    prisma('migrate', 'deploy')
    assert.match(prisma('migrate', 'status'), /up to date/)
    assert.equal((await db.query('SELECT 1 FROM biometric_attendance_days')).rowCount, 0)
})
