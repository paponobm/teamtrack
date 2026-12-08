import { requireAuth, isAuthed } from '@/lib/auth'
import { KNOWN_ACCOUNTS } from '@/lib/accountBalances'
import { NextResponse } from 'next/server'

// GET /api/finance/income-hub?month=YYYY-MM — Finance → Income (Admin+).
//   entries   that month's income (Monthly_Budget left out, as everywhere). Same privacy as
//             /api/income: a Super Admin sees all, an Admin only what they added. Order Advance
//             entries carry their Work Log order's OBM number and Trx ID.
//   pending   Work Log advances in that month still waiting for verification (not income yet).
//   receivers where cash can be received: people's cash boxes and the Payment Gateway accounts.

function monthRange(month: string | null) {
    const now = new Date()
    let y = now.getFullYear(), m = now.getMonth() + 1
    if (month && /^\d{4}-\d{2}$/.test(month)) [y, m] = month.split('-').map(Number)
    const pad = (n: number) => String(n).padStart(2, '0')
    const next = m === 12 ? `${y + 1}-01` : `${y}-${pad(m + 1)}`
    return { month: `${y}-${pad(m)}`, start: `${y}-${pad(m)}-01`, end: `${next}-01` }
}

export async function GET(request: Request) {
    const auth = await requireAuth(3)
    if (!isAuthed(auth)) return auth
    const db = auth.db
    const isSuperAdmin = auth.employee.roleLevel <= 2
    const { month, start, end } = monthRange(new URL(request.url).searchParams.get('month'))

    const own = isSuperAdmin ? '' : 'AND i.added_by = $3'
    const params = isSuperAdmin ? [start, end] : [start, end, auth.employee.id]

    const [{ rows: entries }, { rows: [pending] }, { rows: holders }] = await Promise.all([
        db.query(
            `SELECT i.id, to_char(i.date, 'YYYY-MM-DD') AS day, i.description, i.amount::float AS amount, i.source, i.note,
                    i.invoice_id, i.business_name, i.added_by, a.name AS added_by_name, i.created_at,
                    w.invoice_no AS order_no, w.sl AS order_sl, w.transaction_id AS trx_id, w.id AS work_entry_id
             FROM income i
             LEFT JOIN employees a ON a.id = i.added_by
             LEFT JOIN work_entries w ON w.id = i.work_entry_id
             WHERE i.date >= $1 AND i.date < $2 AND i.source IS DISTINCT FROM 'Monthly_Budget' ${own}
             ORDER BY i.date DESC, i.created_at DESC`, params),
        db.query(
            `SELECT count(*)::int AS count, COALESCE(SUM(advance), 0)::float AS amount
             FROM work_entries
             WHERE advance > 0 AND NOT advance_verified AND date >= $1 AND date < $2`, [start, end]),
        db.query(
            `SELECT id, name, allocated_fund FROM employees
             WHERE allocated_fund IS NOT NULL AND btrim(allocated_fund) <> '' AND COALESCE(is_active, true)
             ORDER BY name`),
    ])

    return NextResponse.json({
        month, isSuperAdmin, me: auth.employee.id,
        entries, pending,
        holders, accounts: KNOWN_ACCOUNTS,
    })
}
