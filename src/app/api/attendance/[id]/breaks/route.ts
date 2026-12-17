import { requireAuth, isAuthed } from '@/lib/auth'
import { NextResponse } from 'next/server'
import { DEVICE_LOCKED, isDeviceRecord } from '@/lib/zkteco/applyPunches'

// GET /api/attendance/[id]/breaks - list breaks for an attendance record (admin only)
export async function GET(
    request: Request,
    { params }: { params: Promise<{ id: string }> }
) {
    const auth = await requireAuth(3)
    if (!isAuthed(auth)) return auth

    const { id } = await params
    const { rows } = await auth.db.query(
        `SELECT id, start_time, end_time FROM attendance_breaks WHERE attendance_id = $1 ORDER BY start_time ASC`,
        [id]
    )
    return NextResponse.json(rows)
}

// POST /api/attendance/[id]/breaks - add a break to an attendance record (admin only)
export async function POST(
    request: Request,
    { params }: { params: Promise<{ id: string }> }
) {
    const auth = await requireAuth(3)
    if (!isAuthed(auth)) return auth
    const db = auth.db

    const { id } = await params
    if (auth.employee.roleLevel > 2 && await isDeviceRecord(db, { id })) return NextResponse.json({ error: DEVICE_LOCKED }, { status: 403 })
    const body = await request.json().catch(() => ({}))
    const start_time = body.start_time || new Date().toISOString()
    const end_time = body.end_time || null

    if (end_time && new Date(end_time).getTime() <= new Date(start_time).getTime()) {
        return NextResponse.json({ error: 'End Time must be after Start Time' }, { status: 400 })
    }

    const { rows: [data] } = await db.query(
        `INSERT INTO attendance_breaks (attendance_id, start_time, end_time) VALUES ($1, $2, $3) RETURNING id, start_time, end_time`,
        [id, start_time, end_time]
    )

    await db.query(
        `INSERT INTO audit_log (actor_id, module, action, target_id, details)
         VALUES ($1, 'attendance', 'Added a break', $2, $3)`,
        [auth.employee.id, id, JSON.stringify({ actor_name: auth.employee.name })]
    )

    return NextResponse.json(data, { status: 201 })
}
