import { NextResponse } from 'next/server'
import { requireAuth, isAuthed } from '@/lib/auth'
import { planDeviceWrite } from '@/lib/attendancePunches'
import { loadPunchDays } from '@/lib/zkteco/punchDays'

// GET /api/biometric/daily?date=YYYY-MM-DD - device punches that are NOT in attendance for that day, with the reason.
// Saving happens in src/lib/zkteco/applyPunches.ts; this only reads (READ ONLY transaction).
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
        // Device punches that are not in attendance, and why (leave, an admin's change, a paid month, ...).
        const notShown = (await loadPunchDays(client, date, next)).filter(d => d.date === date).flatMap(d => {
            const { write, reason } = planDeviceWrite(d.input, d.saved)
            const why = write ? 'Not saved yet: it is saved with the next punch or page refresh' : reason
            return why ? [{ name: d.name || `Device user ${d.user_id}`, punches: d.times, reason: why }] : []
        })
        return NextResponse.json({ date, notShown })
    } finally {
        await client.query('ROLLBACK').catch(() => { /* connection already lost */ })
        client.off('error', onLost)
        client.release(failure)
    }
}
