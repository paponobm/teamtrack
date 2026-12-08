import { requireAuth, isAuthed } from '@/lib/auth'
import { computeRealAccountBalances } from '@/lib/accountBalances'
import { isMissingColumn } from '@/lib/transferFees'
import { NextResponse } from 'next/server'

// GET /api/finance/accounts?month=YYYY-MM — Finance → Accounts & Transfers (Admin+).
//   balances  running balance (org-wide, same as /api/finance/account-balances) of the REAL accounts
//             only: the Payment Gateway list (Work Log), people's cash boxes, and accounts added
//             here with "+ Add account" (finance_funds.category = 'Account'). Income-source names,
//             old custom funds and the "B2B app" method label are not accounts and are left out.
//   holders   people with a cash box (employees.allocated_fund) — where a cash-out can go
//   history   that month's cash-outs and transfers, with Trx ID and fee. Same privacy as the
//             cashouts / fund-transactions lists: a Super Admin sees all, an Admin only their own.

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

    const own = isSuperAdmin ? '' : 'AND x.created_by = $3'
    const params = isSuperAdmin ? [start, end] : [start, end, auth.employee.id]
    const historySql = (withNew: boolean) => {
        const extra = withNew ? 'x.trx_id, x.fee::float AS fee' : 'NULL::text AS trx_id, 0::float AS fee'
        return `
        SELECT * FROM (
            SELECT x.id, 'cashout' AS type, to_char(x.date, 'YYYY-MM-DD') AS day, x.amount::float AS amount,
                   x.account AS from_account, x.destination AS to_account, ${extra},
                   x.created_by, e.name AS by_name, x.created_at
            FROM cashouts x LEFT JOIN employees e ON e.id = x.created_by
            WHERE x.date >= $1 AND x.date < $2 ${own}
            UNION ALL
            SELECT x.id, 'transfer' AS type, to_char(x.date, 'YYYY-MM-DD') AS day, x.amount::float AS amount,
                   x.from_account, x.to_account, ${extra},
                   x.created_by, e.name AS by_name, x.created_at
            FROM fund_transactions x LEFT JOIN employees e ON e.id = x.created_by
            WHERE x.date >= $1 AND x.date < $2 ${own}
        ) h ORDER BY day DESC, created_at DESC`
    }

    let feesAvailable = true
    let history: Record<string, unknown>[]
    try {
        history = (await db.query(historySql(true), params)).rows
    } catch (err) {
        if (!isMissingColumn(err)) throw err
        feesAvailable = false
        history = (await db.query(historySql(false), params)).rows
    }

    const { balances, holders } = await computeRealAccountBalances(db)

    return NextResponse.json({
        month, isSuperAdmin, feesAvailable, me: auth.employee.id,
        balances, holders, history,
        totals: {
            amount: history.reduce((s, h) => s + Number(h.amount || 0), 0),
            fee: history.reduce((s, h) => s + Number(h.fee || 0), 0),
        },
    })
}
