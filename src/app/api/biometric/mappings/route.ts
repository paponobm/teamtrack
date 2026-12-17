import { NextResponse } from 'next/server'
import { requireAuth, isAuthed } from '@/lib/auth'
import { logAudit } from '@/lib/audit'
import { isDeviceUserId } from '@/lib/zkteco/protocol'
import { applyDevicePunchesQuietly, dhakaToday } from '@/lib/zkteco/applyPunches'

// Links a device user number to an employee (Super Admin only). Writes only to biometric_user_map.

const isUuid = (v: unknown): v is string => typeof v === 'string' && /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(v)
const bad = (error: string, status = 400) => NextResponse.json({ error }, { status })

// POST { device_id, device_user_id, employee_id } - create or change a link
export async function POST(request: Request) {
    const auth = await requireAuth(2)
    if (!isAuthed(auth)) return auth

    const body = await request.json().catch(() => null)
    const userId = String(body?.device_user_id ?? '').trim()
    if (!isUuid(body?.device_id)) return bad('Choose a device.')
    if (!isDeviceUserId(userId)) return bad('Enter the User ID exactly as it is on the device (letters and numbers only).')
    if (!isUuid(body?.employee_id)) return bad('Choose an employee.')

    const { rows: [found] } = await auth.db.query(
        `SELECT (SELECT name FROM employees WHERE id = $2 AND is_active = true) AS employee,
                (SELECT name FROM biometric_devices WHERE id = $1) AS device,
                (SELECT device_user_id FROM biometric_user_map WHERE device_id = $1 AND employee_id = $2 AND device_user_id <> $3 LIMIT 1) AS other_id`,
        [body.device_id, body.employee_id, userId]
    )
    if (!found.device) return bad('Device not found.', 404)
    if (!found.employee) return bad('Employee not found or not active.', 404)
    if (found.other_id) return bad(`${found.employee} is already linked to User ID ${found.other_id} on this device. Unlink that first.`, 409)

    const { rows: [mapping] } = await auth.db.query(
        `INSERT INTO biometric_user_map (device_id, device_user_id, employee_id) VALUES ($1, $2, $3)
         ON CONFLICT (device_id, device_user_id) DO UPDATE SET employee_id = EXCLUDED.employee_id RETURNING id`,
        [body.device_id, userId, body.employee_id]
    )
    await logAudit(auth.employee.id, 'Linked biometric user to employee', 'settings', mapping.id,
        { device: found.device, device_user_id: userId, employee: found.employee })
    // Their punches from the last 3 days now count.
    await applyDevicePunchesQuietly(auth.db, '2000-01-01', dhakaToday(), [body.employee_id])
    return NextResponse.json({ id: mapping.id })
}

// DELETE ?id= - remove a link; saved punches stay
export async function DELETE(request: Request) {
    const auth = await requireAuth(2)
    if (!isAuthed(auth)) return auth

    const id = new URL(request.url).searchParams.get('id')
    if (!isUuid(id)) return bad('Link not found.', 404)
    const { rows: [mapping] } = await auth.db.query(`DELETE FROM biometric_user_map WHERE id = $1 RETURNING device_user_id, employee_id`, [id])
    if (!mapping) return bad('Link not found.', 404)
    await logAudit(auth.employee.id, 'Unlinked biometric user', 'settings', id, mapping)
    return NextResponse.json({ success: true })
}
