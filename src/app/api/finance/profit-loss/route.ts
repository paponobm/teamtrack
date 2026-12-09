import { requireAuth, isAuthed } from '@/lib/auth'
import { computeRealAccountBalances } from '@/lib/accountBalances'
import { loadExpenseGroups } from '@/lib/expenseGroups'
import { NextResponse } from 'next/server'

// GET /api/finance/profit-loss?month=YYYY-MM — Finance → Reports → Profit & Loss (Super Admin).
// Income − Expense = Net Profit, for one month, compared with the month before.
//   income    as the Income Hub: everything except Monthly_Budget. 'Order Advance' is split by
//             the gateway it was paid to ("Paid via <gateway>"); the rest is Cash.
//   expense   approved (paid) expenses whose category sits in a BUSINESS cost group (or in no
//             group). Owner / Family and Salary advance groups are kept out of profit and shown
//             separately, as are transfers / cash-outs between own accounts.
//   cash      opening and closing balance of the real accounts (as Accounts & Transfers), so the
//             month can be checked against what is actually in the accounts.

function monthBounds(month: string | null) {
    const now = new Date()
    let y = now.getFullYear(), m = now.getMonth() + 1
    if (month && /^\d{4}-\d{2}$/.test(month)) [y, m] = month.split('-').map(Number)
    const pad = (n: number) => String(n).padStart(2, '0')
    const key = (yy: number, mm: number) => `${yy}-${pad(mm)}`
    const prev = m === 1 ? [y - 1, 12] : [y, m - 1]
    const next = m === 12 ? [y + 1, 1] : [y, m + 1]
    return {
        month: key(y, m), prevMonth: key(prev[0], prev[1]),
        prevStart: `${key(prev[0], prev[1])}-01`, start: `${key(y, m)}-01`, next: `${key(next[0], next[1])}-01`,
    }
}

export async function GET(request: Request) {
    const auth = await requireAuth(2)
    if (!isAuthed(auth)) return auth
    const db = auth.db
    const { month, prevMonth, prevStart, start, next } = monthBounds(new URL(request.url).searchParams.get('month'))
    const both = [prevStart, next]
    const cur = [start, next]

    const [config, { rows: income }, { rows: expenses }, { rows: [moves] }, { rows: [allocated] }, { rows: [pending] }, opening, closing] = await Promise.all([
        loadExpenseGroups(db),
        db.query(
            `SELECT to_char(date, 'YYYY-MM-DD') AS day, amount::float AS amount, source, note
             FROM income WHERE date >= $1 AND date < $2 AND source IS DISTINCT FROM 'Monthly_Budget'`, both),
        db.query(
            `SELECT to_char(date, 'YYYY-MM-DD') AS day, amount::float AS amount, category
             FROM expenses WHERE payment_status = 'paid' AND date >= $1 AND date < $2`, both),
        db.query(
            `SELECT COALESCE((SELECT SUM(amount) FROM cashouts WHERE date >= $1 AND date < $2), 0)::float AS cashouts,
                    COALESCE((SELECT SUM(amount) FROM fund_transactions WHERE date >= $1 AND date < $2), 0)::float AS transfers`, cur),
        db.query(
            `SELECT COALESCE(SUM(amount), 0)::float AS amount FROM fund_allocations
             WHERE (created_at AT TIME ZONE 'Asia/Dhaka')::date >= $1 AND (created_at AT TIME ZONE 'Asia/Dhaka')::date < $2`, cur),
        db.query(
            `SELECT count(*)::int AS count, COALESCE(SUM(advance), 0)::float AS amount
             FROM work_entries WHERE advance > 0 AND NOT advance_verified AND date >= $1 AND date < $2`, cur),
        computeRealAccountBalances(db, start),
        computeRealAccountBalances(db, next),
    ])

    // ── Income ─────────────────────────────────────────────────────────
    const inc = { cash: { cur: 0, prev: 0 }, advance: { cur: 0, prev: 0 } }
    const gateways: Record<string, number> = {}
    for (const i of income) {
        const isCur = i.day >= start
        const isAdvance = i.source === 'Order Advance'
        const slot = isAdvance ? inc.advance : inc.cash
        if (isCur) slot.cur += i.amount; else slot.prev += i.amount
        if (isCur && isAdvance) {
            const g = i.note?.match(/^Paid via (.+)$/)?.[1] || 'Other'
            gateways[g] = (gateways[g] || 0) + i.amount
        }
    }
    const incomeTotal = { cur: inc.cash.cur + inc.advance.cur, prev: inc.cash.prev + inc.advance.prev }

    // ── Expense, split by cost-group kind ─────────────────────────────
    const groupKind = Object.fromEntries(config.groups.map(g => [g.id, g.kind]))
    const kindOf = (category: string | null) => {
        const c = config.categories.find(x => x.name === category)
        return (c?.group_id && groupKind[c.group_id]) || 'business'
    }
    const lines: Record<string, { cur: number; prev: number }> = {}
    const keptOut = { family: { cur: 0, prev: 0 }, advance: { cur: 0, prev: 0 } }
    let allPaid = 0
    for (const e of expenses) {
        const isCur = e.day >= start
        if (isCur) allPaid += e.amount
        const kind = kindOf(e.category)
        const slot = kind === 'family' ? keptOut.family : kind === 'advance' ? keptOut.advance
            : (lines[e.category || 'Uncategorized'] ??= { cur: 0, prev: 0 })
        if (isCur) slot.cur += e.amount; else slot.prev += e.amount
    }
    const expenseLines = Object.entries(lines)
        .map(([name, v]) => ({ name, ...v }))
        .filter(l => l.cur > 0 || l.prev > 0)
        .sort((a, b) => b.cur - a.cur || b.prev - a.prev)
    const expenseTotal = { cur: expenseLines.reduce((s, l) => s + l.cur, 0), prev: expenseLines.reduce((s, l) => s + l.prev, 0) }

    const sum = (b: { amount: number }[]) => b.reduce((s, x) => s + x.amount, 0)

    return NextResponse.json({
        month, prevMonth,
        income: {
            cash: inc.cash, advance: inc.advance, total: incomeTotal,
            byGateway: Object.entries(gateways).map(([account, amount]) => ({ account, amount })).sort((a, b) => b.amount - a.amount),
        },
        expense: { lines: expenseLines, total: expenseTotal },
        net: { cur: incomeTotal.cur - expenseTotal.cur, prev: incomeTotal.prev - expenseTotal.prev },
        keptOut: {
            transfers: moves.cashouts + moves.transfers,
            family: keptOut.family.cur,
            advance: keptOut.advance.cur,
            allocated: allocated.amount,
        },
        pending,
        cash: {
            opening: sum(opening.balances),
            closing: sum(closing.balances),
            income: incomeTotal.cur,
            expense: expenseTotal.cur,
            keptOut: keptOut.family.cur + keptOut.advance.cur,
            allPaid,
        },
    })
}
