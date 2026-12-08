import { requireAuth, isAuthed } from '@/lib/auth'
import { NextResponse } from 'next/server'
import { createFeeExpense, isMissingColumn, parseFee } from '@/lib/transferFees'

// GET /api/finance/cashouts
export async function GET(request: Request) {
    const auth = await requireAuth(3) // Admin+ only
    if (!isAuthed(auth)) return auth
    const db = auth.db

    const { searchParams } = new URL(request.url)
    const startDate = searchParams.get('start_date')
    const endDate = searchParams.get('end_date')

    // Same privacy model as Income: Super Admins see every cashout, a regular Admin only their own.
    const isSuperAdmin = auth.employee.roleLevel <= 2

    const conditions: string[] = []
    const params: unknown[] = []
    if (!isSuperAdmin) { params.push(auth.employee.id); conditions.push(`c.created_by = $${params.length}`) }
    if (startDate) { params.push(startDate); conditions.push(`c.date >= $${params.length}`) }
    if (endDate) { params.push(endDate); conditions.push(`c.date <= $${params.length}`) }

    const { rows: entries } = await db.query(
        `SELECT c.*, json_build_object('id', e.id, 'name', e.name) AS creator
         FROM cashouts c LEFT JOIN employees e ON e.id = c.created_by
         ${conditions.length ? 'WHERE ' + conditions.join(' AND ') : ''}
         ORDER BY c.created_at DESC`,
        params
    )

    return NextResponse.json({ entries })
}

// POST /api/finance/cashouts — withdraws from the chosen account into a fund holder's cash box
// (their allocated fund), AND increases that holder's Team Funds "Allocated" total by the same
// amount (see /api/funds — allocated = SUM(fund_allocations.amount)): cashing money into their
// custody grows the budget they're trusted to spend, same as a Super Admin allocating it would.
// The holder is the person recording it; a Super Admin may pick another holder (holder_id).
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
    if (!body.account) {
        return NextResponse.json({ error: 'Account is required' }, { status: 400 })
    }
    const fee = parseFee(body.fee)
    if (fee === null) return NextResponse.json({ error: 'Fee must be zero or more' }, { status: 400 })
    const trxId = typeof body.trx_id === 'string' && body.trx_id.trim() ? body.trx_id.trim().slice(0, 100) : null

    const isSuperAdmin = auth.employee.roleLevel <= 2
    const holderId = isSuperAdmin && typeof body.holder_id === 'string' && body.holder_id ? body.holder_id : auth.employee.id
    const { rows: [holder] } = await db.query(`SELECT id, name, allocated_fund FROM employees WHERE id = $1`, [holderId])
    if (!holder?.allocated_fund) {
        return NextResponse.json({
            error: holderId === auth.employee.id
                ? 'No allocated fund is set on your profile yet — ask a Super Admin to set it in Members → Edit → Profile.'
                : `${holder?.name || 'That person'} has no allocated fund (cash box) set yet.`,
        }, { status: 400 })
    }
    if (holder.allocated_fund === body.account) {
        return NextResponse.json({ error: 'From and Into are the same account' }, { status: 400 })
    }
    const date = body.date || new Date().toISOString().split('T')[0]
    const byOther = holderId !== auth.employee.id ? ` (by ${auth.employee.name})` : ''

    const client = await db.connect()
    try {
        await client.query('BEGIN')
        const { rows: [allocation] } = await client.query(
            `INSERT INTO fund_allocations (employee_id, amount, note, allocated_by) VALUES ($1, $2, $3, $4) RETURNING id`,
            [holderId, amount, `Cashout: ${body.account} → ${holder.allocated_fund}${byOther}`, auth.employee.id]
        )
        const feeExpenseId = fee > 0
            ? await createFeeExpense(client, { kind: 'Cash-out', date, fee, from: body.account, to: holder.allocated_fund, trxId, approverId: auth.employee.id })
            : null

        await client.query('SAVEPOINT new_cols')
        let data
        try {
            data = (await client.query(
                `INSERT INTO cashouts (date, amount, account, destination, category, note, created_by, fund_allocation_id, trx_id, fee, fee_expense_id)
                 VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11) RETURNING *`,
                [date, amount, body.account, holder.allocated_fund, body.category || null, body.note || null, auth.employee.id, allocation.id, trxId, fee, feeExpenseId]
            )).rows[0]
        } catch (err) {
            if (!isMissingColumn(err)) throw err
            // Database not migrated yet: a plain cash-out still works, fee / Trx ID need the migration.
            if (fee > 0 || trxId) {
                await client.query('ROLLBACK')
                return NextResponse.json({ error: 'Fee and Trx ID need the latest database migration — run `npx prisma migrate deploy`.' }, { status: 400 })
            }
            await client.query('ROLLBACK TO SAVEPOINT new_cols')
            data = (await client.query(
                `INSERT INTO cashouts (date, amount, account, destination, category, note, created_by, fund_allocation_id)
                 VALUES ($1, $2, $3, $4, $5, $6, $7, $8) RETURNING *`,
                [date, amount, body.account, holder.allocated_fund, body.category || null, body.note || null, auth.employee.id, allocation.id]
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

// DELETE /api/finance/cashouts — also removes the Team Funds allocation this cashout created,
// so deleting a cashout doesn't leave a stale allocation inflating that admin's budget, and the
// fee expense it booked (if any).
export async function DELETE(request: Request) {
    const auth = await requireAuth(3) // Admin+
    if (!isAuthed(auth)) return auth
    const db = auth.db

    const { searchParams } = new URL(request.url)
    const id = searchParams.get('id')
    if (!id) return NextResponse.json({ error: 'Missing id' }, { status: 400 })

    const isSuperAdmin = auth.employee.roleLevel <= 2
    const { rows: [existing] } = await db.query(`SELECT * FROM cashouts WHERE id = $1`, [id])
    if (!isSuperAdmin && existing && existing.created_by !== auth.employee.id) {
        return NextResponse.json({ error: 'You can only delete cashouts you created' }, { status: 403 })
    }

    await db.query(`DELETE FROM cashouts WHERE id = $1`, [id])
    if (existing?.fund_allocation_id) {
        await db.query(`DELETE FROM fund_allocations WHERE id = $1`, [existing.fund_allocation_id])
    }
    if (existing?.fee_expense_id) {
        await db.query(`DELETE FROM expenses WHERE id = $1`, [existing.fee_expense_id])
    }
    return NextResponse.json({ success: true })
}
