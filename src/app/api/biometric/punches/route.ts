import { NextResponse } from 'next/server'
import { requireAuth, isAuthed } from '@/lib/auth'

// GET /api/biometric/punches?date=YYYY-MM-DD (one day) or ?month=YYYY-MM - saved device punches, one row per person per day.
// Read-only. Days and times are Bangladesh time.
export async function GET(request: Request) {
    const auth = await requireAuth(3) // Admin+, same as the Attendance Report
    if (!isAuthed(auth)) return auth

    const params = new URL(request.url).searchParams
    const month = params.get('month') || '', date = params.get('date') || ''
    const isDay = /^20\d{2}-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$/.test(date) && new Date(`${date}T00:00:00Z`).toISOString().startsWith(date)
    if (!isDay && !/^20\d{2}-(0[1-9]|1[0-2])$/.test(month)) return NextResponse.json({ error: 'date must be YYYY-MM-DD or month YYYY-MM' }, { status: 400 })

    const from = `($1::date::timestamp AT TIME ZONE 'Asia/Dhaka')`
    const to = `(($1::date + interval '${isDay ? '1 day' : '1 month'}') AT TIME ZONE 'Asia/Dhaka')`
    const [days, unreadable] = await Promise.all([
        auth.db.query(
            // An employee linked on two devices gets one row; an unlinked user gets a row per device.
            `SELECT x.date, x.employee_id, e.name AS employee_name, e.employee_id AS employee_code, e.avatar_url, e.is_active,
                CASE WHEN x.employee_id IS NULL THEN MIN(x.device_user_id) END AS unlinked_user_id,
                array_agg(DISTINCT x.device) AS devices, array_agg(x.time ORDER BY x.punched_at) AS times
             FROM (SELECT p.punched_at, p.device_user_id, d.name AS device, m.employee_id,
                        to_char(p.punched_at AT TIME ZONE 'Asia/Dhaka', 'YYYY-MM-DD') AS date,
                        to_char(p.punched_at AT TIME ZONE 'Asia/Dhaka', 'HH24:MI:SS') AS time,
                        COALESCE(m.employee_id::text, p.device_id || ':' || p.device_user_id) AS person
                   FROM biometric_punches p
                   JOIN biometric_devices d ON d.id = p.device_id
                   LEFT JOIN biometric_user_map m ON m.device_id = p.device_id AND m.device_user_id = p.device_user_id
                   WHERE p.parse_error IS NULL AND p.punched_at >= ${from} AND p.punched_at < ${to}) x
             LEFT JOIN employees e ON e.id = x.employee_id
             GROUP BY x.date, x.person, x.employee_id, e.id
             ORDER BY x.date DESC, (x.employee_id IS NULL) DESC, e.name, MIN(x.punched_at)`, [isDay ? date : `${month}-01`]
        ),
        auth.db.query(
            `SELECT COUNT(*)::int AS n FROM biometric_punches WHERE parse_error IS NOT NULL AND received_at >= ${from} AND received_at < ${to}`, [isDay ? date : `${month}-01`]
        ),
    ])
    return NextResponse.json({ rows: days.rows, unreadable: unreadable.rows[0].n })
}
