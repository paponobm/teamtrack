import { requireAuth, isAuthed } from '@/lib/auth'
import { approvePendingExpenses, stampApprovedAt } from '@/lib/expenseApproval'
import { NextResponse } from 'next/server'
import { adjustmentFor, dhakaMonth, loadOpeningOverrides, saveOpeningOverride } from '@/lib/fundOpening'

// Manager Funds — a month-by-month statement for every fund holder, built on the same data as
// Team Funds (/api/funds): money in = fund_allocations, money out = PAID expenses submitted by
// the holder. So the closing figure here always agrees with the Team Funds "left" balance.
//
//   opening  = everything allocated before the month − everything spent before the month
//              (i.e. what was left in hand at the end of the previous month)
//   received = allocations made during the month
//   spent    = paid expenses dated in the month
//   closing  = opening + received − spent  ("should be in hand")
//
// The owner can set the opening balance of the current month by hand (manager_fund_openings);
// that month and every later one then carry on from the typed figure (see lib/fundOpening).
//
// Super Admin sees every holder; a plain Admin only sees their own statement.

const TZ = 'Asia/Dhaka'

function monthBounds(month: string | null) {
    const now = new Date()
    let y = now.getFullYear(), m = now.getMonth() + 1
    if (month && /^\d{4}-\d{2}$/.test(month)) { [y, m] = month.split('-').map(Number) }
    const pad = (n: number) => String(n).padStart(2, '0')
    const start = `${y}-${pad(m)}-01`
    const next = m === 12 ? `${y + 1}-01-01` : `${y}-${pad(m + 1)}-01`
    return { month: `${y}-${pad(m)}`, start, next }
}

export async function GET(request: Request) {
    const auth = await requireAuth(3)
    if (!isAuthed(auth)) return auth
    const db = auth.db
    const isSuperAdmin = auth.employee.roleLevel <= 2
    const { month, start, next } = monthBounds(new URL(request.url).searchParams.get('month'))

    const [{ rows: allocations }, { rows: emps }] = await Promise.all([
        db.query(
            `SELECT fa.id, fa.employee_id, fa.amount, fa.note,
                to_char((fa.created_at AT TIME ZONE '${TZ}')::date, 'YYYY-MM-DD') AS day,
                al.name AS allocated_by
             FROM fund_allocations fa LEFT JOIN employees al ON al.id = fa.allocated_by
             ORDER BY fa.created_at ASC`
        ),
        db.query(
            `SELECT e.id, e.name, e.avatar_url, r.name AS role_name, r.level AS role_level
             FROM employees e LEFT JOIN roles r ON r.id = e.role_id
             WHERE e.is_active = true`
        ),
    ])

    // Has this user ever been given a fund? (Fund holders get Give fund / Add advance.)
    const isFundHolder = allocations.some(a => a.employee_id === auth.employee.id)

    // Super Admin: every fund holder. A plain Admin: only their own statement — shown even before
    // their first fund, so they can already add expenses and see them here.
    const holderIds = isSuperAdmin
        ? [...new Set(allocations.map(a => a.employee_id as string))]
        : [auth.employee.id]
    if (holderIds.length === 0) {
        return NextResponse.json({ isSuperAdmin, isFundHolder, month, holders: [], adminTargets: adminTargetsOf(emps, isSuperAdmin), checksAvailable: true })
    }

    // owner_check columns come from migration 20261206090000 — if it hasn't been applied yet the
    // page still works (OK / Reject still approve/reject), only "Ask" notes can't be saved.
    // Newer columns (owner_check* from 20261206090000, approved_at from 20261206100000) are read
    // only if they exist, so the page keeps working before those migrations are applied.
    const expenseSql = (extra: string) =>
        `SELECT e.id, e.submitted_by, e.amount, e.category, e.description, e.invoice_id, e.payment_method, e.fund_id, e.note, e.business_name,
            e.payment_status, to_char(e.date, 'YYYY-MM-DD') AS day, ap.name AS approver_name
            ${extra}
         FROM expenses e
         LEFT JOIN employees ap ON ap.id = e.approved_by
         WHERE e.submitted_by = ANY($1::uuid[])
         ORDER BY e.date DESC NULLS LAST, e.created_at DESC`
    let checksAvailable = true
    let expenses: Record<string, unknown>[] = []
    const attempts = [
        { extra: ', e.owner_check, e.owner_check_note, e.approved_at', checks: true },
        { extra: ', e.owner_check, e.owner_check_note, e.owner_checked_at AS approved_at', checks: true },
        { extra: '', checks: false },
    ]
    for (let i = 0; i < attempts.length; i++) {
        try {
            expenses = (await db.query(expenseSql(attempts[i].extra), [holderIds])).rows
            checksAvailable = attempts[i].checks
            break
        } catch (err) {
            if ((err as { code?: string }).code !== '42703' || i === attempts.length - 1) throw err
        }
    }

    const empById = Object.fromEntries(emps.map(e => [e.id, e]))
    const overrides = await loadOpeningOverrides(db, holderIds)

    const holders = holderIds.map(id => {
        const e = empById[id]
        const myAllocs = allocations.filter(a => a.employee_id === id)
        // Every entry they added (pending + paid) is listed for checking, but only PAID entries
        // count as spent — same rule as Team Funds, so the balances keep matching.
        const myAll = expenses.filter(x => x.submitted_by === id)
        const myExps = myAll.filter(x => x.payment_status === 'paid')

        const allocBefore = myAllocs.filter(a => a.day < start).reduce((s, a) => s + Number(a.amount || 0), 0)
        const spentBefore = myExps.filter(x => x.day && (x.day as string) < start).reduce((s, x) => s + Number(x.amount || 0), 0)
        const monthAllocs = myAllocs.filter(a => a.day >= start && a.day < next)
        const monthExps = myExps.filter(x => x.day && (x.day as string) >= start && (x.day as string) < next)

        // Auto opening of any month = allocations − paid expenses dated before its 1st. If the owner
        // typed an opening for this month (or an earlier one), carry on from that figure instead.
        const autoOpeningAt = (m: string) => {
            const d = `${m}-01`
            return myAllocs.filter(a => a.day < d).reduce((s, a) => s + Number(a.amount || 0), 0)
                - myExps.filter(x => x.day && (x.day as string) < d).reduce((s, x) => s + Number(x.amount || 0), 0)
        }
        const autoOpening = allocBefore - spentBefore
        const { adjustment, anchor } = adjustmentFor(overrides, id, month, autoOpeningAt)
        const opening = autoOpening + adjustment
        const received = monthAllocs.reduce((s, a) => s + Number(a.amount || 0), 0)
        const spent = monthExps.reduce((s, x) => s + Number(x.amount || 0), 0)
        const monthAll = myAll.filter(x => x.day && (x.day as string) >= start && (x.day as string) < next)
        const pending = monthAll.filter(x => x.payment_status !== 'paid' && x.payment_status !== 'rejected').reduce((s, x) => s + Number(x.amount || 0), 0)

        const byCat: Record<string, number> = {}
        monthExps.forEach(x => { const c = (x.category as string) || 'Other'; byCat[c] = (byCat[c] || 0) + Number(x.amount || 0) })

        return {
            employee_id: id,
            name: e?.name || 'Unknown',
            avatar_url: e?.avatar_url || null,
            role: e?.role_name || '-',
            opening,
            opening_auto: autoOpening,
            // true when this month's opening was typed by the owner (not carried from an earlier month)
            opening_set: anchor?.month === month,
            received,
            spent,
            pending,
            closing: opening + received - spent,
            categories: Object.entries(byCat).map(([category, amount]) => ({ category, amount })).sort((a, b) => b.amount - a.amount),
            funds: monthAllocs.slice().reverse().map(a => ({
                id: a.id, day: a.day, amount: Number(a.amount || 0), note: a.note, allocated_by: a.allocated_by,
            })),
            expenses: monthAll.map(x => ({
                id: x.id,
                day: x.day,
                description: x.description,
                category: x.category,
                amount: Number(x.amount || 0),
                invoice_id: x.invoice_id,
                payment_method: x.payment_method,
                status: (x.payment_status as string) || 'pending',
                fund_id: (x.fund_id as string) || null,
                note: (x.note as string) || null,
                business_name: (x.business_name as string) || null,
                approved_at: x.approved_at ? new Date(x.approved_at as string).toISOString() : null,
                approver_name: (x.approver_name as string) || null,
                owner_check: (x.owner_check as string) || null,
                owner_check_note: (x.owner_check_note as string) || null,
            })),
        }
    }).sort((a, b) => b.received + b.spent - (a.received + a.spent))

    return NextResponse.json({ isSuperAdmin, isFundHolder, month, currentMonth: dhakaMonth(), holders, adminTargets: adminTargetsOf(emps, isSuperAdmin), checksAvailable })
}

function adminTargetsOf(emps: { id: string; name: string; role_level: number | null }[], isSuperAdmin: boolean) {
    return isSuperAdmin ? emps.filter(e => (e.role_level ?? 99) <= 3).map(e => ({ id: e.id, name: e.name })) : []
}

// POST /api/finance/manager-funds — act on one or many expenses (Super Admin only).
// body: { ids: string[], action: 'ok' | 'ask' | 'rejected', note? }
//   ok       → approve (payment_status 'paid'), same rules + fund-overdraw guard as the Expenses page
//   rejected → reject (payment_status 'rejected')
//   ask      → keep the status, attach a question/note for the person who added it
export async function POST(request: Request) {
    const auth = await requireAuth(2)
    if (!isAuthed(auth)) return auth
    const db = auth.db
    const body = await request.json().catch(() => ({}))
    const ids: string[] = Array.isArray(body.ids) ? body.ids.filter((x: unknown) => typeof x === 'string') : []
    const action = body.action
    const note = typeof body.note === 'string' ? body.note.trim() : ''
    if (ids.length === 0 || !['ok', 'ask', 'rejected'].includes(action)) {
        return NextResponse.json({ error: 'Select at least one expense and a valid action' }, { status: 400 })
    }
    if (action === 'ask' && !note) {
        return NextResponse.json({ error: 'Write a note for Ask' }, { status: 400 })
    }

    // Record the owner's check; tolerated if the migration hasn't run (except for Ask, which needs it).
    const saveCheck = async (targetIds: string[], check: string, checkNote: string | null) => {
        if (targetIds.length === 0) return true
        try {
            await db.query(
                `UPDATE expenses SET owner_check = $2, owner_check_note = $3, owner_checked_at = now() WHERE id = ANY($1)`,
                [targetIds, check, checkNote]
            )
            return true
        } catch (err) {
            if ((err as { code?: string }).code === '42703') return false
            throw err
        }
    }

    if (action === 'ok') {
        const { approvedIds, skipped } = await approvePendingExpenses(db, ids, auth.employee.id)
        const { rows: paid } = await db.query(`SELECT id FROM expenses WHERE id = ANY($1) AND payment_status = 'paid'`, [ids])
        await saveCheck(paid.map(r => r.id), 'ok', null)
        return NextResponse.json({ approved: approvedIds.length, skipped })
    }

    if (action === 'rejected') {
        const { rows } = await db.query(
            `UPDATE expenses SET payment_status = 'rejected', approved_by = $2 WHERE id = ANY($1) RETURNING id`,
            [ids, auth.employee.id]
        )
        await stampApprovedAt(db, rows.map(r => r.id))
        await saveCheck(rows.map(r => r.id), 'rejected', note || null)
        return NextResponse.json({ rejected: rows.length })
    }

    // ask
    const ok = await saveCheck(ids, 'ask', note)
    if (!ok) {
        return NextResponse.json({ error: 'Saving Ask notes needs the latest database migration (run: npx prisma migrate deploy).' }, { status: 503 })
    }
    return NextResponse.json({ asked: ids.length })
}

// PUT /api/finance/manager-funds — set (or clear) a holder's opening balance for the CURRENT month.
// Super Admin only. body: { employee_id, month: 'YYYY-MM', amount: number | null }  (null = back to auto)
export async function PUT(request: Request) {
    const auth = await requireAuth(2)
    if (!isAuthed(auth)) return auth
    const body = await request.json().catch(() => ({}))
    const employeeId = typeof body.employee_id === 'string' ? body.employee_id : ''
    const month = typeof body.month === 'string' ? body.month : ''
    const amount = body.amount === null || body.amount === '' || body.amount === undefined ? null : Number(body.amount)
    if (!employeeId || !/^\d{4}-\d{2}$/.test(month)) {
        return NextResponse.json({ error: 'Pick a person and month' }, { status: 400 })
    }
    if (month !== dhakaMonth()) {
        return NextResponse.json({ error: 'Only the current month’s opening balance can be changed' }, { status: 400 })
    }
    if (amount !== null && !Number.isFinite(amount)) {
        return NextResponse.json({ error: 'Enter a valid amount' }, { status: 400 })
    }
    const ok = await saveOpeningOverride(auth.db, employeeId, month, amount === null ? null : Math.round(amount * 100) / 100, auth.employee.id)
    if (!ok) {
        return NextResponse.json({ error: 'Editing the opening balance needs the latest database migration (run: npx prisma migrate deploy).' }, { status: 503 })
    }
    return NextResponse.json({ ok: true })
}
