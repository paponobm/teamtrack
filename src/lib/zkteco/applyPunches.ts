import type { Pool } from 'pg'
import { planDeviceWrite } from '@/lib/attendancePunches'
import { loadPunchDays } from '@/lib/zkteco/punchDays'

const addDays = (date: string, days: number) => new Date(Date.parse(`${date}T00:00:00Z`) + days * 86_400_000).toISOString().slice(0, 10)
export const dhakaToday = () => new Date(Date.now() + 6 * 3600_000).toISOString().slice(0, 10)

/**
 * Saves device punches to attendance for `from`..`to` (YYYY-MM-DD), so reports and payroll count them.
 * Rules: planDeviceWrite(). Only the last 3 days of the current month are ever written.
 * Times saved here are marked clock_in_source / clock_out_source = 'device'.
 * Safe to call again and again: a day that is already right is left alone.
 */
export async function applyDevicePunches(db: Pool, from: string, to: string, employeeIds?: string[]) {
    const today = dhakaToday()
    const start = from < addDays(today, -3) ? addDays(today, -3) : from
    const end = to > today ? today : to
    if (start > end) return 0

    const client = await db.connect()
    let failure: Error | undefined
    const onLost = (err: Error) => { failure = err }
    client.on('error', onLost)
    let written = 0
    try {
        await client.query('BEGIN')
        // One writer at a time (device uploads and page loads can overlap).
        await client.query(`SELECT pg_advisory_xact_lock(hashtext('teamtrack:device-attendance'))`)
        const days = (await loadPunchDays(client, start, addDays(end, 1)))
            .filter(d => d.employee_id && d.date >= start && d.date <= end && (!employeeIds || employeeIds.includes(d.employee_id)))
        for (const d of days) {
            const { write } = planDeviceWrite(d.input, d.saved)
            if (!write) continue
            const at = (t: string) => `${d.date} ${t}+06:00`
            if (write.kind === 'insert') {
                const res = await client.query(
                    `INSERT INTO attendance (employee_id, date, status, clock_in, clock_out, clock_in_source, clock_out_source)
                     VALUES ($1, $2, $3, $4, $5, 'device', $6) ON CONFLICT (employee_id, date) DO NOTHING`,
                    [d.employee_id, d.date, write.status, at(write.clock_in), write.clock_out && at(write.clock_out), write.clock_out ? 'device' : null]
                )
                written += res.rowCount ?? 0
            } else {
                const sets: string[] = [], values: unknown[] = [d.attendance_id]
                const set = (column: string, value: unknown) => { values.push(value); sets.push(`${column} = $${values.length}`) }
                if (write.status) set('status', write.status)
                if (write.clock_in) { set('clock_in', at(write.clock_in)); sets.push(`clock_in_source = 'device'`) }
                if (write.clock_out) { set('clock_out', at(write.clock_out)); sets.push(`clock_out_source = 'device'`) }
                // Not if an admin changed it in the meantime, except the check-out when it is missing or from the device.
                values.push(!write.status && !write.clock_in && !!write.clock_out)
                const res = await client.query(
                    `UPDATE attendance SET ${sets.join(', ')} WHERE id = $1 AND status IS DISTINCT FROM 'leave'
                       AND (NOT EXISTS (SELECT 1 FROM audit_log g WHERE g.module = 'attendance' AND g.action = 'update' AND g.target_id = attendance.id)
                            OR ($${values.length}::boolean AND (attendance.clock_out IS NULL OR attendance.clock_out_source = 'device')))`,
                    values
                )
                written += res.rowCount ?? 0
            }
        }
        await client.query('COMMIT')
        return written
    } catch (err) {
        failure = err as Error
        await client.query('ROLLBACK').catch(() => { /* connection already lost */ })
        throw err
    } finally {
        client.off('error', onLost)
        client.release(failure)
    }
}

/** Same, but never throws: attendance pages and device uploads must keep working if this fails. */
export async function applyDevicePunchesQuietly(db: Pool, from: string, to: string, employeeIds?: string[]) {
    try {
        return await applyDevicePunches(db, from, to, employeeIds)
    } catch (err) {
        console.error(`[zkteco] device attendance not saved yet: ${(err as { code?: string }).code || 'unknown error'}`)
        return 0
    }
}

/** True when the record holds times from the device. Those can be changed only by a Super Admin. */
export async function isDeviceRecord(db: Pick<Pool, 'query'>, where: { id: string } | { employee_id: string; date: string }) {
    const { rows } = 'id' in where
        ? await db.query(`SELECT 1 FROM attendance WHERE id = $1 AND (clock_in_source IS NOT NULL OR clock_out_source IS NOT NULL)`, [where.id])
        : await db.query(`SELECT 1 FROM attendance WHERE employee_id = $1 AND date = $2 AND (clock_in_source IS NOT NULL OR clock_out_source IS NOT NULL)`, [where.employee_id, where.date])
    return rows.length > 0
}

export const DEVICE_LOCKED = 'This attendance comes from the fingerprint device. Only a Super Admin can change it.'
