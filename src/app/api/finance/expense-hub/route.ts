import { requireAuth, isAuthed } from '@/lib/auth'
import { loadExpenseGroups, SYSTEM_CATEGORIES } from '@/lib/expenseGroups'
import { NextResponse } from 'next/server'
import { B2B_EXPENSE_CATEGORY, B2B_SOURCE_LABEL } from '@/lib/b2bSync'
import { TRANSFER_FEE_CATEGORY, TRANSFER_FEE_SOURCE_LABEL } from '@/lib/transferFees'

// GET /api/finance/expense-hub?month=YYYY-MM — the Expense Hub overview (Super Admin).
// Only APPROVED (paid) expenses count: staff add expenses in Manager Funds, and they appear
// here once approved. Each expense joins a cost group through its category (Settings →
// Expense Categories); the month is compared with the month before it.

const UNASSIGNED_ID = 'unassigned'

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

    const config = await loadExpenseGroups(db)

    // approved_at comes from a newer migration; read it only if it exists.
    const sql = (withApprovedAt: boolean) =>
        `SELECT e.id, to_char(e.date, 'YYYY-MM-DD') AS day, e.category, e.description, e.amount, e.payment_method,
            e.invoice_id, e.submitted_by, s.name AS submitter_name, ap.name AS approver_name,
            pe.id AS person_id, pe.name AS person_name
            ${withApprovedAt ? ', e.approved_at' : ', NULL::timestamptz AS approved_at'}
         FROM expenses e
         LEFT JOIN employees s ON s.id = e.submitted_by
         LEFT JOIN employees ap ON ap.id = e.approved_by
         -- The employee an advance / salary / loan expense was paid to (for the name link).
         LEFT JOIN employees pe ON pe.id = COALESCE(
            (SELECT employee_id FROM advances WHERE expense_id = e.id LIMIT 1),
            (SELECT employee_id FROM salary_entries WHERE expense_id = e.id LIMIT 1),
            (SELECT employee_id FROM salary_payments WHERE expense_id = e.id LIMIT 1),
            (SELECT employee_id FROM emis WHERE expense_id = e.id LIMIT 1))
         WHERE e.payment_status = 'paid' AND e.date >= $1 AND e.date < $2
         ORDER BY e.date DESC, e.created_at DESC`
    let rows: Record<string, unknown>[]
    try {
        rows = (await db.query(sql(true), [prevStart, next])).rows
    } catch (err) {
        if ((err as { code?: string }).code !== '42703') throw err
        rows = (await db.query(sql(false), [prevStart, next])).rows
    }

    const [{ rows: holders }, { rows: [pending] }] = await Promise.all([
        db.query(`SELECT DISTINCT employee_id FROM fund_allocations`),
        db.query(`SELECT count(*)::int AS count, COALESCE(SUM(amount), 0)::float AS amount FROM expenses WHERE payment_status = 'pending'`),
    ])
    const holderSet = new Set(holders.map(h => h.employee_id as string))

    const groupById = Object.fromEntries(config.groups.map(g => [g.id, g]))
    const catByName = Object.fromEntries(config.categories.map(c => [c.name, c]))
    const groupOf = (category: string | null) => {
        const c = category ? catByName[category] : undefined
        return c?.group_id && groupById[c.group_id] ? c.group_id : UNASSIGNED_ID
    }

    // Totals per category, this month and last month
    const cat: Record<string, { cur: number; prev: number; count: number }> = {}
    const expenses: unknown[] = []
    for (const r of rows) {
        const name = (r.category as string) || 'Uncategorized'
        const amt = Number(r.amount || 0)
        const isCur = (r.day as string) >= start
        cat[name] ??= { cur: 0, prev: 0, count: 0 }
        if (isCur) { cat[name].cur += amt; cat[name].count += 1 } else cat[name].prev += amt

        if (isCur) {
            const auto = SYSTEM_CATEGORIES.includes(name)
            expenses.push({
                id: r.id, day: r.day, category: name, group_id: groupOf(r.category as string | null),
                description: r.description, amount: amt, invoice_id: r.invoice_id,
                // Whoever recorded it (e.g. the admin who gave an advance) — "Auto" only when the
                // system posted it with no person attached.
                spent_by: (r.submitter_name as string) || 'Auto',
                spent_by_id: r.submitted_by || null,
                person_id: r.person_id || null,
                person_name: (r.person_name as string) || null,
                // A fund holder's entry (advances included) comes out of their Manager Fund.
                // A paid B2B purchase order comes from the sourcing app.
                source: name === B2B_EXPENSE_CATEGORY ? B2B_SOURCE_LABEL : name === TRANSFER_FEE_CATEGORY ? TRANSFER_FEE_SOURCE_LABEL : r.submitted_by && holderSet.has(r.submitted_by as string) ? 'Manager Funds' : auto ? 'Payroll' : 'Direct',
                method: r.payment_method || null,
                auto,
                approved_at: r.approved_at ? new Date(r.approved_at as string).toISOString() : null,
                approver: r.approver_name || null,
            })
        }
    }

    const categories = Object.entries(cat).map(([name, v]) => {
        const setting = catByName[name]
        return {
            name, group_id: groupOf(name), cur: v.cur, prev: v.prev, count: v.count,
            budget: setting?.monthly_budget ?? null,
        }
    }).sort((a, b) => b.cur - a.cur)

    const groupsOut = [
        ...config.groups,
        { id: UNASSIGNED_ID, name: 'Not in a group', kind: 'business' as const, color: '#94A3B8', sort_order: 9999 },
    ].map(g => {
        const cs = categories.filter(c => c.group_id === g.id)
        return { ...g, cur: cs.reduce((s, c) => s + c.cur, 0), prev: cs.reduce((s, c) => s + c.prev, 0) }
    }).filter(g => g.id !== UNASSIGNED_ID || g.cur > 0 || g.prev > 0)

    const sumKind = (kind: string, key: 'cur' | 'prev') => groupsOut.filter(g => g.kind === kind).reduce((s, g) => s + g[key], 0)
    const totals = {
        all: { cur: categories.reduce((s, c) => s + c.cur, 0), prev: categories.reduce((s, c) => s + c.prev, 0) },
        business: { cur: sumKind('business', 'cur'), prev: sumKind('business', 'prev') },
    }

    const changes = categories
        .map(c => ({ name: c.name, prev: c.prev, cur: c.cur, delta: c.cur - c.prev }))
        .filter(c => c.delta !== 0)
        .sort((a, b) => Math.abs(b.delta) - Math.abs(a.delta))
        .slice(0, 4)

    const overBudget = categories.filter(c => c.budget && c.cur >= c.budget).map(c => ({ name: c.name, cur: c.cur, budget: c.budget }))

    return NextResponse.json({
        month, prevMonth, configurable: config.configurable,
        totals, groups: groupsOut, categories, changes, overBudget, expenses,
        pendingReview: pending,
    })
}
