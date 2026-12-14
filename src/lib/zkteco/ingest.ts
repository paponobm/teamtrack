import { pool } from '@/lib/db'
import type { PunchLine } from './protocol'

/** Records the device as seen and returns whether it is registered and active. */
export async function authorizeDevice(serial: string): Promise<boolean> {
    const { rowCount } = await pool.query(
        `UPDATE biometric_devices SET last_seen_at = now() WHERE serial_number = $1 AND is_active`, [serial]
    )
    return rowCount === 1
}

/**
 * Saves punches in one transaction: all lines or none. Returns only after COMMIT, so the caller may
 * then confirm the upload to the device. Throws on any database problem. Lines already stored are skipped.
 * Touches only the biometric_* tables.
 */
export async function storePunches(serial: string, lines: PunchLine[]): Promise<'unauthorized' | { added: number }> {
    const client = await pool.connect()
    let failure: Error | undefined
    // If the connection drops, pg also emits 'error'; without a listener that could crash the whole app.
    const onLost = (err: Error) => { failure = err }
    client.on('error', onLost)
    try {
        await client.query('BEGIN')
        await client.query(`SET LOCAL statement_timeout = '15s'`)
        // Wait for the data to reach disk, whatever the server's default is.
        await client.query(`SET LOCAL synchronous_commit = on`)
        const device = await client.query<{ id: string }>(
            `UPDATE biometric_devices SET last_seen_at = now() WHERE serial_number = $1 AND is_active RETURNING id`, [serial]
        )
        if (device.rowCount !== 1) {
            await client.query('ROLLBACK')
            return 'unauthorized'
        }
        const inserted = await client.query(
            `INSERT INTO biometric_punches
                (device_id, device_user_id, punched_at, status_code, verify_code, raw_line, parse_error, error_line_hash)
             SELECT $1::uuid, * FROM unnest($2::text[], $3::timestamptz[], $4::int[], $5::int[], $6::text[], $7::text[], $8::text[])
             ON CONFLICT DO NOTHING`,
            [device.rows[0].id, lines.map(l => l.deviceUserId), lines.map(l => l.punchedAt), lines.map(l => l.statusCode),
                lines.map(l => l.verifyCode), lines.map(l => l.rawLine), lines.map(l => l.parseError), lines.map(l => l.errorLineHash)]
        )
        const commit = await client.query('COMMIT')
        if (commit.command !== 'COMMIT') throw new Error('transaction was not committed')
        return { added: inserted.rowCount ?? 0 }
    } catch (err) {
        failure = err as Error
        await client.query('ROLLBACK').catch(() => { /* connection already lost */ })
        throw err
    } finally {
        client.off('error', onLost)
        client.release(failure) // a connection that failed is closed, not reused
    }
}
