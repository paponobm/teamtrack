import { NextResponse } from 'next/server'
import { requireAuth, isAuthed } from '@/lib/auth'
import { planDay, planDeviceWrite } from '@/lib/attendancePunches'
import { loadPunchDays } from '@/lib/zkteco/punchDays'

// GET /api/biometric/attendance-preview?month=YYYY-MM - what the saved punches WOULD do to attendance.
// Dry run: everything runs in a READ ONLY transaction, so the database itself refuses any write.
export async function GET(request: Request) {
    const auth = await requireAuth(3) // Admin+, same as the Attendance Report
    if (!isAuthed(auth)) return auth

    const month = new URL(request.url).searchParams.get('month') || ''
    if (!/^20\d{2}-(0[1-9]|1[0-2])$/.test(month)) return NextResponse.json({ error: 'month must be YYYY-MM' }, { status: 400 })

    const client = await auth.db.connect()
    let failure: Error | undefined
    const onLost = (err: Error) => { failure = err }
    client.on('error', onLost)
    try {
        await client.query('BEGIN READ ONLY')
        // One extra day, because punches just after midnight affect the day before.
        const { rows: [{ to }] } = await client.query(`SELECT to_char($1::date + interval '1 month', 'YYYY-MM-DD') AS to`, [`${month}-01`])
        const rows = await loadPunchDays(client, `${month}-01`, to)

        const days = rows.filter(r => r.date.startsWith(month)).map(r => ({
            date: r.date,
            employee: r.employee_id ? { id: r.employee_id, name: r.name, code: r.code } : null,
            device_user_id: r.user_id,
            devices: r.devices,
            duty: r.duty_start_time && r.duty_end_time ? { start: r.duty_start_time, end: r.duty_end_time } : null,
            punches: r.times,
            current: r.attendance_id ? { id: r.attendance_id, status: r.status, clock_in: r.clock_in, clock_out: r.clock_out } : null,
            ...(() => {
                // What the device saves (or why not): same rules as src/lib/zkteco/applyPunches.ts.
                const { write, reason } = planDeviceWrite(r.input, r.saved)
                const plan = planDay({ ...r.input, attendance: null })
                if (write?.kind === 'insert') return { action: 'create' as const, proposed: { status: write.status, clock_in: write.clock_in, clock_out: write.clock_out }, reasons: ['No attendance yet'] }
                if (write) {
                    const proposed = { status: write.status ?? r.status ?? 'present', clock_in: write.clock_in ?? r.saved?.clock_in ?? '', clock_out: write.clock_out ?? r.saved?.clock_out ?? null }
                    return { action: 'update' as const, proposed, reasons: [write.clock_in ? 'Replaces the automatic absent' : 'Adds the check-out'] }
                }
                return reason
                    ? { action: 'review' as const, proposed: plan.proposed, reasons: [reason] }
                    : { action: 'skip' as const, proposed: plan.proposed, reasons: ['Saved in attendance'] }
            })(),
        }))
        const counts = { create: 0, update: 0, skip: 0, review: 0 }
        for (const d of days) counts[d.action]++
        return NextResponse.json({ counts, days })
    } finally {
        await client.query('ROLLBACK').catch(() => { /* connection already lost */ })
        client.off('error', onLost)
        client.release(failure)
    }
}
