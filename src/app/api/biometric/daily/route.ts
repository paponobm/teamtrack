import { NextResponse } from 'next/server'
import { requireAuth, isAuthed } from '@/lib/auth'
import { planDay } from '@/lib/attendancePunches'
import { loadPunchDays } from '@/lib/zkteco/punchDays'

// GET /api/biometric/daily?date=YYYY-MM-DD - device check-in/check-out for the Daily Attendance list.
// For display only: it runs in a READ ONLY transaction and attendance, reports and payroll don't change.
// Leave and attendance entered by a person always win; those days come back in `notShown` with the reason.
export async function GET(request: Request) {
    const auth = await requireAuth(3) // Admin+, same as the full attendance list
    if (!isAuthed(auth)) return auth

    const date = new URL(request.url).searchParams.get('date') || ''
    const parsed = /^20\d{2}-\d{2}-\d{2}$/.test(date) ? new Date(`${date}T00:00:00Z`) : null
    if (!parsed || isNaN(parsed.getTime()) || parsed.toISOString().slice(0, 10) !== date) {
        return NextResponse.json({ error: 'date must be YYYY-MM-DD' }, { status: 400 })
    }

    const client = await auth.db.connect()
    let failure: Error | undefined
    const onLost = (err: Error) => { failure = err }
    client.on('error', onLost)
    try {
        await client.query('BEGIN READ ONLY')
        const next = new Date(parsed.getTime() + 86_400_000).toISOString().slice(0, 10)
        const days = (await loadPunchDays(client, date, next)).filter(d => d.date === date).map(d => ({
            ...d,
            // The age and paid-salary rules protect against writing to attendance. Nothing is written here.
            plan: planDay({
                ...d.input, today: d.today < date ? d.today : date, salaryPaid: false,
                // A person entered only the check-out on an absent day: the device can still give the check-in.
                attendance: d.status === 'absent' && !d.clock_in && d.clock_out
                    ? { status: 'absent', clock_in: null, clock_out: null, touched: false } : d.input.attendance,
            }),
        }))

        const shown = days.flatMap(d => {
            const { action, proposed } = d.plan
            if (!d.employee_id || !proposed || (action !== 'create' && action !== 'update')) return []
            return [{
                employee_id: d.employee_id,
                status: proposed.status,
                clock_in: `${date}T${proposed.clock_in}+06:00`,
                clock_out: proposed.clock_out ? `${date}T${proposed.clock_out}+06:00` : null,
            }]
        })
        const notShown = days.filter(d => d.plan.action === 'review').map(d => ({
            name: d.name || `Device user ${d.user_id}`, punches: d.times, reason: d.plan.reasons[0],
        }))

        // Same employee details as GET /api/attendance, for people who have no attendance row yet.
        const { rows: employees } = await client.query(
            `SELECT e.id, e.name, e.employee_id, e.designation, e.avatar_url, e.duty_start_time, e.duty_end_time, e.is_active,
                json_build_object('id', d.id, 'name', d.name) AS department
             FROM employees e LEFT JOIN departments d ON d.id = e.department_id WHERE e.id = ANY($1)`,
            [days.filter(d => d.plan.action === 'create').map(d => d.employee_id)]
        )
        return NextResponse.json({
            date,
            shown: shown.map(s => ({ ...s, employee: employees.find(e => e.id === s.employee_id) || null })),
            notShown,
        })
    } finally {
        await client.query('ROLLBACK').catch(() => { /* connection already lost */ })
        client.off('error', onLost)
        client.release(failure)
    }
}
