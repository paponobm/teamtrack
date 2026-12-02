import { requireAuth, isAuthed } from '@/lib/auth'
import { NextResponse } from 'next/server'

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

// POST /api/finance/cashouts — withdraws from the chosen account into the admin's own allocated
// fund, AND increases that admin's Team Funds "Allocated" total by the same amount (see
// /api/funds — allocated = SUM(fund_allocations.amount)): cashing money into their own custody
// grows the budget they're trusted to spend, same as a Super Admin manually allocating it would.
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

    const { rows: [self] } = await db.query(`SELECT allocated_fund FROM employees WHERE id = $1`, [auth.employee.id])
    if (!self?.allocated_fund) {
        return NextResponse.json({ error: 'No allocated fund is set on your profile yet — ask a Super Admin to set it in Members → Edit → Profile.' }, { status: 400 })
    }

    const { rows: [allocation] } = await db.query(
        `INSERT INTO fund_allocations (employee_id, amount, note, allocated_by) VALUES ($1, $2, $3, $4) RETURNING id`,
        [auth.employee.id, amount, `Cashout: ${body.account} → ${self.allocated_fund}`, auth.employee.id]
    )

    const { rows: [data] } = await db.query(
        `INSERT INTO cashouts (date, amount, account, destination, category, note, created_by, fund_allocation_id)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8) RETURNING *`,
        [
            body.date || new Date().toISOString().split('T')[0],
            amount,
            body.account,
            self.allocated_fund,
            body.category || null,
            body.note || null,
            auth.employee.id,
            allocation.id,
        ]
    )

    return NextResponse.json(data, { status: 201 })
}

// DELETE /api/finance/cashouts — also removes the Team Funds allocation this cashout created,
// so deleting a cashout doesn't leave a stale allocation inflating that admin's budget.
export async function DELETE(request: Request) {
    const auth = await requireAuth(3) // Admin+
    if (!isAuthed(auth)) return auth
    const db = auth.db

    const { searchParams } = new URL(request.url)
    const id = searchParams.get('id')
    if (!id) return NextResponse.json({ error: 'Missing id' }, { status: 400 })

    const isSuperAdmin = auth.employee.roleLevel <= 2
    const { rows: [existing] } = await db.query(`SELECT created_by, fund_allocation_id FROM cashouts WHERE id = $1`, [id])
    if (!isSuperAdmin && existing && existing.created_by !== auth.employee.id) {
        return NextResponse.json({ error: 'You can only delete cashouts you created' }, { status: 403 })
    }

    await db.query(`DELETE FROM cashouts WHERE id = $1`, [id])
    if (existing?.fund_allocation_id) {
        await db.query(`DELETE FROM fund_allocations WHERE id = $1`, [existing.fund_allocation_id])
    }
    return NextResponse.json({ success: true })
}
