import { requireAuth, isAuthed } from '@/lib/auth'
import { NextResponse } from 'next/server'
import { createFeeExpense, isMissingColumn, parseFee } from '@/lib/transferFees'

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

// POST /api/finance/fund-transactions — moves balance from one account to another.
// Optional trx_id and fee — the fee is booked as its own paid expense from the source account.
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
    const fee = parseFee(body.fee)
    if (fee === null) return NextResponse.json({ error: 'Fee must be zero or more' }, { status: 400 })
    const trxId = typeof body.trx_id === 'string' && body.trx_id.trim() ? body.trx_id.trim().slice(0, 100) : null
    const date = body.date || new Date().toISOString().split('T')[0]

    const client = await db.connect()
    try {
        await client.query('BEGIN')
        const feeExpenseId = fee > 0
            ? await createFeeExpense(client, { kind: 'Transfer', date, fee, from: body.from_account, to: body.to_account, trxId, approverId: auth.employee.id })
            : null

        await client.query('SAVEPOINT new_cols')
        let data
        try {
            data = (await client.query(
                `INSERT INTO fund_transactions (date, amount, from_account, to_account, note, created_by, trx_id, fee, fee_expense_id)
                 VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9) RETURNING *`,
                [date, amount, body.from_account, body.to_account, body.note || null, auth.employee.id, trxId, fee, feeExpenseId]
            )).rows[0]
        } catch (err) {
            if (!isMissingColumn(err)) throw err
            if (fee > 0 || trxId) {
                await client.query('ROLLBACK')
                return NextResponse.json({ error: 'Fee and Trx ID need the latest database migration — run `npx prisma migrate deploy`.' }, { status: 400 })
            }
            await client.query('ROLLBACK TO SAVEPOINT new_cols')
            data = (await client.query(
                `INSERT INTO fund_transactions (date, amount, from_account, to_account, note, created_by)
                 VALUES ($1, $2, $3, $4, $5, $6) RETURNING *`,
                [date, amount, body.from_account, body.to_account, body.note || null, auth.employee.id]
            )).rows[0]
        }
        await client.query('COMMIT')
        return NextResponse.json(data, { status: 201 })
    } catch (err) {
        await client.query('ROLLBACK').catch(() => {})
        throw err
    } finally {
        client.release()
    }
}

// DELETE /api/finance/fund-transactions — also removes the fee expense it booked (if any).
export async function DELETE(request: Request) {
    const auth = await requireAuth(3) // Admin+
    if (!isAuthed(auth)) return auth
    const db = auth.db

    const { searchParams } = new URL(request.url)
    const id = searchParams.get('id')
    if (!id) return NextResponse.json({ error: 'Missing id' }, { status: 400 })

    const isSuperAdmin = auth.employee.roleLevel <= 2
    const { rows: [existing] } = await db.query(`SELECT * FROM fund_transactions WHERE id = $1`, [id])
    if (!isSuperAdmin && existing && existing.created_by !== auth.employee.id) {
        return NextResponse.json({ error: 'You can only delete transactions you created' }, { status: 403 })
    }

    await db.query(`DELETE FROM fund_transactions WHERE id = $1`, [id])
    if (existing?.fee_expense_id) {
        await db.query(`DELETE FROM expenses WHERE id = $1`, [existing.fee_expense_id])
    }
    return NextResponse.json({ success: true })
}
