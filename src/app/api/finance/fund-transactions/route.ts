import { requireAuth, isAuthed } from '@/lib/auth'
import { NextResponse } from 'next/server'

// GET /api/finance/fund-transactions
export async function GET(request: Request) {
    const auth = await requireAuth(3) // Admin+ only
    if (!isAuthed(auth)) return auth
    const db = auth.db

    const { searchParams } = new URL(request.url)
    const startDate = searchParams.get('start_date')
    const endDate = searchParams.get('end_date')

    // Same privacy model as Income: Super Admins see every transaction, a regular Admin only their own.
    const isSuperAdmin = auth.employee.roleLevel <= 2

    const conditions: string[] = []
    const params: unknown[] = []
    if (!isSuperAdmin) { params.push(auth.employee.id); conditions.push(`t.created_by = $${params.length}`) }
    if (startDate) { params.push(startDate); conditions.push(`t.date >= $${params.length}`) }
    if (endDate) { params.push(endDate); conditions.push(`t.date <= $${params.length}`) }

    const { rows: entries } = await db.query(
        `SELECT t.*, json_build_object('id', e.id, 'name', e.name) AS creator
         FROM fund_transactions t LEFT JOIN employees e ON e.id = t.created_by
         ${conditions.length ? 'WHERE ' + conditions.join(' AND ') : ''}
         ORDER BY t.created_at DESC`,
        params
    )

    return NextResponse.json({ entries })
}

// POST /api/finance/fund-transactions — moves balance from one account to another
export async function POST(request: Request) {
    const auth = await requireAuth(3) // Admin+
    if (!isAuthed(auth)) return auth
    const db = auth.db

    const body = await request.json()
    const amount = Number(body.amount)
    if (!amount || amount <= 0) {
        return NextResponse.json({ error: 'A positive amount is required' }, { status: 400 })
    }
    if (!body.from_account || !body.to_account) {
        return NextResponse.json({ error: 'From and To accounts are required' }, { status: 400 })
    }
    if (body.from_account === body.to_account) {
        return NextResponse.json({ error: 'From and To accounts must be different' }, { status: 400 })
    }

    const { rows: [data] } = await db.query(
        `INSERT INTO fund_transactions (date, amount, from_account, to_account, note, created_by)
         VALUES ($1, $2, $3, $4, $5, $6) RETURNING *`,
        [
            body.date || new Date().toISOString().split('T')[0],
            amount,
            body.from_account,
            body.to_account,
            body.note || null,
            auth.employee.id,
        ]
    )

    return NextResponse.json(data, { status: 201 })
}

// DELETE /api/finance/fund-transactions
export async function DELETE(request: Request) {
    const auth = await requireAuth(3) // Admin+
    if (!isAuthed(auth)) return auth
    const db = auth.db

    const { searchParams } = new URL(request.url)
    const id = searchParams.get('id')
    if (!id) return NextResponse.json({ error: 'Missing id' }, { status: 400 })

    const isSuperAdmin = auth.employee.roleLevel <= 2
    if (!isSuperAdmin) {
        const { rows: [existing] } = await db.query(`SELECT created_by FROM fund_transactions WHERE id = $1`, [id])
        if (existing && existing.created_by !== auth.employee.id) {
            return NextResponse.json({ error: 'You can only delete transactions you created' }, { status: 403 })
        }
    }

    await db.query(`DELETE FROM fund_transactions WHERE id = $1`, [id])
    return NextResponse.json({ success: true })
}
