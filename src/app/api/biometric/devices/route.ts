import { NextResponse } from 'next/server'
import { requireAuth, isAuthed } from '@/lib/auth'
import { logAudit } from '@/lib/audit'
import { receiverState, refusedDevices } from '@/lib/zkteco/config'
import { isSerial, maskSerial } from '@/lib/zkteco/protocol'

// Settings → Biometric Devices (Super Admin only). Writes only to biometric_devices.

const isUuid = (v: unknown): v is string => typeof v === 'string' && /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(v)
const bad = (error: string, status = 400) => NextResponse.json({ error }, { status })

// GET - devices, the device users on each (linked or not), employees to choose from, receiver state
export async function GET() {
    const auth = await requireAuth(2)
    if (!isAuthed(auth)) return auth

    const [devices, users, employees] = await Promise.all([
        auth.db.query(
            `SELECT d.id, d.serial_number, d.name, d.is_active, d.last_seen_at,
                COUNT(p.id) FILTER (WHERE p.parse_error IS NULL)::int AS punch_count,
                COUNT(p.id) FILTER (WHERE p.parse_error IS NOT NULL)::int AS unreadable_count
             FROM biometric_devices d LEFT JOIN biometric_punches p ON p.device_id = d.id
             GROUP BY d.id ORDER BY d.created_at`
        ),
        // Everyone who has punched, plus anyone linked before their first punch.
        auth.db.query(
            `SELECT COALESCE(p.device_id, m.device_id) AS device_id, COALESCE(p.device_user_id, m.device_user_id) AS device_user_id,
                COALESCE(p.punches, 0) AS punches, p.last_punch, m.id AS mapping_id, e.id AS employee_id, e.name AS employee_name, e.is_active AS employee_active
             FROM (SELECT device_id, device_user_id, COUNT(*)::int AS punches, MAX(punched_at) AS last_punch
                   FROM biometric_punches WHERE parse_error IS NULL GROUP BY 1, 2) p
             FULL JOIN biometric_user_map m ON m.device_id = p.device_id AND m.device_user_id = p.device_user_id
             LEFT JOIN employees e ON e.id = m.employee_id
             ORDER BY (m.id IS NULL) DESC, LENGTH(COALESCE(p.device_user_id, m.device_user_id)), 2`
        ),
        auth.db.query(`SELECT id, name, employee_id FROM employees WHERE is_active = true ORDER BY name`),
    ])
    const known = new Set(devices.rows.map(d => d.serial_number))
    return NextResponse.json({
        receiver: receiverState(),
        devices: devices.rows.map(d => ({ ...d, users: users.rows.filter(u => u.device_id === d.id) })),
        employees: employees.rows,
        unregistered: refusedDevices().filter(r => !known.has(r.serial_number)),
    })
}

// POST { serial_number, name } - register a device
export async function POST(request: Request) {
    const auth = await requireAuth(2)
    if (!isAuthed(auth)) return auth

    const body = await request.json().catch(() => null)
    const serial = String(body?.serial_number ?? '').trim(), name = String(body?.name ?? '').trim()
    if (!isSerial(serial)) return bad('Enter the serial number exactly as shown on the device (letters and numbers only).')
    if (!name || name.length > 80) return bad('Enter a device name (up to 80 characters).')

    const { rows: [device] } = await auth.db.query(
        `INSERT INTO biometric_devices (serial_number, name, is_active) VALUES ($1, $2, true)
         ON CONFLICT (serial_number) DO NOTHING RETURNING id`, [serial, name]
    )
    if (!device) return bad('This serial number is already registered.', 409)
    await logAudit(auth.employee.id, 'Registered biometric device', 'settings', device.id, { name, serial: maskSerial(serial) })
    return NextResponse.json({ id: device.id }, { status: 201 })
}

// PATCH { id, name?, is_active? } - rename, or allow / block a device
export async function PATCH(request: Request) {
    const auth = await requireAuth(2)
    if (!isAuthed(auth)) return auth

    const body = await request.json().catch(() => null)
    if (!isUuid(body?.id)) return bad('Device not found.', 404)
    const name = body.name === undefined ? null : String(body.name).trim()
    if (name !== null && (!name || name.length > 80)) return bad('Enter a device name (up to 80 characters).')
    const active = body.is_active === undefined ? null : body.is_active
    if (active !== null && typeof active !== 'boolean') return bad('is_active must be true or false.')

    const { rows: [device] } = await auth.db.query(
        `UPDATE biometric_devices SET name = COALESCE($2, name), is_active = COALESCE($3, is_active) WHERE id = $1 RETURNING name, is_active`,
        [body.id, name, active]
    )
    if (!device) return bad('Device not found.', 404)
    await logAudit(auth.employee.id, 'Updated biometric device', 'settings', body.id, device)
    return NextResponse.json(device)
}

// DELETE ?id= - only a device that never sent a punch (e.g. a mistyped serial number)
export async function DELETE(request: Request) {
    const auth = await requireAuth(2)
    if (!isAuthed(auth)) return auth

    const id = new URL(request.url).searchParams.get('id')
    if (!isUuid(id)) return bad('Device not found.', 404)
    try {
        const { rows: [device] } = await auth.db.query(`DELETE FROM biometric_devices WHERE id = $1 RETURNING name`, [id])
        if (!device) return bad('Device not found.', 404)
        await logAudit(auth.employee.id, 'Deleted biometric device', 'settings', id, device)
        return NextResponse.json({ success: true })
    } catch (err) {
        // 23503 / 23001: punches still point to this device
        if (['23503', '23001'].includes((err as { code?: string }).code || '')) return bad('This device has saved punches, so it can’t be deleted. Block it instead.', 409)
        throw err
    }
}
