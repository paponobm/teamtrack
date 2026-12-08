import { requireAuth, isAuthed } from '@/lib/auth'
import { computeRealAccountBalances } from '@/lib/accountBalances'
import { isMissingColumn } from '@/lib/transferFees'
import { NextResponse } from 'next/server'

// GET /api/finance/overview?from=YYYY-MM-DD&to=YYYY-MM-DD (both inclusive) — Finance → Overview
// (Super Admin). One snapshot, built from the same rules as the other Finance screens:
//   income     everything in income except Monthly_Budget (as the Income Hub). 'Order Advance'
//              is split by the gateway it was paid to ("Paid via <gateway>"); the rest is Cash.
//   expense    approved (paid) expenses only (as the Expense Hub).
//   pending    Work Log advances in the range still waiting for Trx ID verification.
//   balances   running balance of the real accounts right now (as Accounts & Transfers).
//   movement   every income, paid expense, cash-out and transfer in the range, newest first.

const DAY = /^\d{4}-\d{2}-\d{2}$/
const MOVEMENT_LIMIT = 300

function range(params: URLSearchParams) {
    const pad = (n: number) => String(n).padStart(2, '0')
    const now = new Date()
    let from = params.get('from') || ''
    let to = params.get('to') || ''
    if (!DAY.test(from) || !DAY.test(to) || from > to) {
        const y = now.getFullYear(), m = now.getMonth() + 1
        const last = new Date(y, m, 0).getDate()
        from = `${y}-${pad(m)}-01`
        to = `${y}-${pad(m)}-${pad(last)}`
    }
    // exclusive end = the day after `to`
    const [y, m, d] = to.split('-').map(Number)
    const nx = new Date(Date.UTC(y, m - 1, d + 1))
    const end = `${nx.getUTCFullYear()}-${pad(nx.getUTCMonth() + 1)}-${pad(nx.getUTCDate())}`
    return { from, to, end }
}

export async function GET(request: Request) {
    const auth = await requireAuth(2)
    if (!isAuthed(auth)) return auth
    const db = auth.db
    const { from, to, end } = range(new URL(request.url).searchParams)
    const p = [from, end]

    const transfersSql = (withFee: boolean) => `
        SELECT x.id, 'cashout' AS type, to_char(x.date, 'YYYY-MM-DD') AS day, x.amount::float AS amount,
               x.account AS from_account, x.destination AS to_account, ${withFee ? 'x.fee::float' : '0::float'} AS fee,
               e.name AS by_name, x.created_at
        FROM cashouts x LEFT JOIN employees e ON e.id = x.created_by
        WHERE x.date >= $1 AND x.date < $2
        UNION ALL
        SELECT x.id, 'transfer' AS type, to_char(x.date, 'YYYY-MM-DD') AS day, x.amount::float AS amount,
               x.from_account, x.to_account, ${withFee ? 'x.fee::float' : '0::float'} AS fee,
               e.name AS by_name, x.created_at
        FROM fund_transactions x LEFT JOIN employees e ON e.id = x.created_by
        WHERE x.date >= $1 AND x.date < $2`
    const loadTransfers = async () => {
        try { return (await db.query(transfersSql(true), p)).rows }
        catch (err) {
            if (!isMissingColumn(err)) throw err
            return (await db.query(transfersSql(false), p)).rows
        }
    }

    const [{ rows: income }, { rows: expenses }, { rows: [pending] }, transfers, { balances }] = await Promise.all([
        db.query(
            `SELECT i.id, to_char(i.date, 'YYYY-MM-DD') AS day, i.amount::float AS amount, i.source, i.note, i.description,
                    i.invoice_id, a.name AS by_name, i.created_at, w.invoice_no AS order_no, w.sl AS order_sl
             FROM income i
             LEFT JOIN employees a ON a.id = i.added_by
             LEFT JOIN work_entries w ON w.id = i.work_entry_id
             WHERE i.date >= $1 AND i.date < $2 AND i.source IS DISTINCT FROM 'Monthly_Budget'`, p),
        db.query(
            `SELECT e.id, to_char(e.date, 'YYYY-MM-DD') AS day, e.amount::float AS amount, e.category, e.description,
                    e.payment_method, s.name AS by_name, e.created_at
             FROM expenses e LEFT JOIN employees s ON s.id = e.submitted_by
             WHERE e.payment_status = 'paid' AND e.date >= $1 AND e.date < $2`, p),
        db.query(
            `SELECT count(*)::int AS count, COALESCE(SUM(advance), 0)::float AS amount
             FROM work_entries
             WHERE advance > 0 AND NOT advance_verified AND date >= $1 AND date < $2`, p),
        loadTransfers(),
        computeRealAccountBalances(db),
    ])

    // ── Income by source ───────────────────────────────────────────────
    const gatewayOf = (note: string | null) => note?.match(/^Paid via (.+)$/)?.[1] ?? null
    let cashTotal = 0, cashCount = 0, advanceTotal = 0, advanceCount = 0
    const byGateway: Record<string, number> = {}
    for (const i of income) {
        if (i.source === 'Order Advance') {
            advanceTotal += i.amount; advanceCount += 1
            const g = gatewayOf(i.note) || 'Other'
            byGateway[g] = (byGateway[g] || 0) + i.amount
        } else { cashTotal += i.amount; cashCount += 1 }
    }
    const incomeTotal = cashTotal + advanceTotal
    const expenseTotal = expenses.reduce((s, e) => s + e.amount, 0)

    // ── All money movement ─────────────────────────────────────────────
    type Move = { id: string; kind: 'income' | 'expense' | 'cashout' | 'transfer'; day: string; created_at: string; details: string; account: string | null; by: string; amount: number; fee?: number; to?: string | null }
    const moves: Move[] = [
        ...income.map(i => {
            const advance = i.source === 'Order Advance'
            const order = advance ? (i.order_no || (i.order_sl ? `#${i.order_sl}` : null)) : i.invoice_id
            const details = advance
                ? `Order Advance${order ? ` — Order ${order}` : ''}`
                : (i.description || 'Cash income') + (order && !(i.description || '').includes(order) ? ` — Order ${order}` : '')
            return { id: `i-${i.id}`, kind: 'income' as const, day: i.day, created_at: i.created_at, details, account: advance ? gatewayOf(i.note) : i.source, by: i.by_name || 'Auto', amount: i.amount }
        }),
        ...expenses.map(e => ({
            id: `e-${e.id}`, kind: 'expense' as const, day: e.day, created_at: e.created_at,
            details: [e.category, e.description].filter(Boolean).join(' — ') || 'Expense',
            account: e.payment_method, by: e.by_name || 'Auto', amount: e.amount,
        })),
        ...transfers.map(t => ({
            id: `${t.type}-${t.id}`, kind: t.type as 'cashout' | 'transfer', day: t.day, created_at: t.created_at,
            details: '', account: t.from_account, to: t.to_account, by: t.by_name || '—', amount: t.amount, fee: t.fee || 0,
        })),
    ]
    moves.sort((a, b) => (a.day < b.day ? 1 : a.day > b.day ? -1 : new Date(b.created_at).getTime() - new Date(a.created_at).getTime()))

    return NextResponse.json({
        from, to,
        income: {
            total: incomeTotal,
            cash: { total: cashTotal, count: cashCount },
            advance: {
                total: advanceTotal, count: advanceCount,
                byGateway: Object.entries(byGateway).map(([account, amount]) => ({ account, amount })).sort((a, b) => b.amount - a.amount),
            },
        },
        expense: { total: expenseTotal, count: expenses.length },
        pending,
        balances,
        movement: moves.slice(0, MOVEMENT_LIMIT),
        movementTotal: moves.length,
        counts: {
            income: income.length, expense: expenses.length,
            transfer: transfers.length,
        },
    })
}
