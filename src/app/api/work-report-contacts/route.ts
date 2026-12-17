import { requireAuth, isAuthed } from '@/lib/auth'
import { NextResponse } from 'next/server'

// WhatsApp contacts a Daily Work Report can be sent to (e.g. "CEO", "Manager (Masud)").
// Anyone signed in can list them (the report window's "Send on WhatsApp" menu); only a
// Super Admin/Owner adds or removes them (Tasks → Report Access).

// Only an 11-digit Bangladesh number (01XXXXXXXXX), digits only; saved with the 88 country code for WhatsApp.
function normalizePhone(raw: unknown): string | null {
    const digits = String(raw ?? '').trim()
    return /^01\d{9}$/.test(digits) ? `88${digits}` : null
}

// GET /api/work-report-contacts
export async function GET() {
    const auth = await requireAuth(0)
    if (!isAuthed(auth)) return auth
    const { rows } = await auth.db.query(`SELECT id, name, phone FROM work_report_whatsapp_contacts ORDER BY created_at, name`)
    return NextResponse.json(rows)
}

// POST /api/work-report-contacts  { name, phone }
export async function POST(request: Request) {
    const auth = await requireAuth(2) // Super Admin/Owner only
    if (!isAuthed(auth)) return auth

    const body = await request.json().catch(() => ({}))
    const name = String(body.name ?? '').trim().slice(0, 80)
    const phone = normalizePhone(body.phone)
    if (!name) return NextResponse.json({ error: 'Name is required' }, { status: 400 })
    if (!phone) return NextResponse.json({ error: 'Enter an 11-digit number starting with 01, e.g. 01712345678' }, { status: 400 })

    const { rows: [row] } = await auth.db.query(
        `INSERT INTO work_report_whatsapp_contacts (name, phone) VALUES ($1, $2) RETURNING id, name, phone`,
        [name, phone]
    )
    return NextResponse.json(row, { status: 201 })
}

// DELETE /api/work-report-contacts?id=
export async function DELETE(request: Request) {
    const auth = await requireAuth(2) // Super Admin/Owner only
    if (!isAuthed(auth)) return auth

    const id = new URL(request.url).searchParams.get('id')
    if (!id || !/^[0-9a-f-]{36}$/i.test(id)) return NextResponse.json({ error: 'Contact id required' }, { status: 400 })
    await auth.db.query(`DELETE FROM work_report_whatsapp_contacts WHERE id = $1`, [id])
    return NextResponse.json({ message: 'Contact removed' })
}
