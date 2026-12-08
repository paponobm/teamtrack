import { requireAuth, isAuthed } from '@/lib/auth'
import { loadExpenseGroups, GROUP_KINDS } from '@/lib/expenseGroups'
import { NextResponse } from 'next/server'

// Settings → Expense Categories.
// GET  (Admin+): groups, categories, and every category name already used on an expense, so
//                ones not yet placed in a group can be shown as "Not in a group".
// POST (Super Admin): { action, ... } — addGroup / updateGroup / deleteGroup /
//                     addCategory / updateCategory / deleteCategory.

export async function GET() {
    const auth = await requireAuth(3)
    if (!isAuthed(auth)) return auth
    const config = await loadExpenseGroups(auth.db)
    const { rows: used } = await auth.db.query(
        `SELECT category AS name, count(*)::int AS count FROM expenses
         WHERE category IS NOT NULL AND category <> '' GROUP BY category ORDER BY category`
    )
    return NextResponse.json({ ...config, used, canEdit: auth.employee.roleLevel <= 2 })
}

const KINDS = GROUP_KINDS.map(k => k.value) as string[]
const COLOR_RE = /^#[0-9a-fA-F]{6}$/

export async function POST(request: Request) {
    const auth = await requireAuth(2)
    if (!isAuthed(auth)) return auth
    const db = auth.db
    const b = await request.json().catch(() => ({}))
    const name = typeof b.name === 'string' ? b.name.trim() : ''
    const bad = (msg: string) => NextResponse.json({ error: msg }, { status: 400 })

    try {
        switch (b.action) {
            case 'addGroup': {
                if (!name) return bad('Group name is required')
                const kind = KINDS.includes(b.kind) ? b.kind : 'business'
                const color = COLOR_RE.test(b.color || '') ? b.color : '#64748B'
                const { rows: [row] } = await db.query(
                    `INSERT INTO expense_groups (name, kind, color, sort_order)
                     VALUES ($1, $2, $3, (SELECT COALESCE(MAX(sort_order), 0) + 1 FROM expense_groups)) RETURNING *`,
                    [name, kind, color]
                )
                return NextResponse.json(row, { status: 201 })
            }
            case 'updateGroup': {
                if (!b.id) return bad('Missing group id')
                if (b.kind !== undefined && !KINDS.includes(b.kind)) return bad('Invalid group type')
                if (b.color !== undefined && !COLOR_RE.test(b.color)) return bad('Invalid colour')
                if (b.name !== undefined && !name) return bad('Group name is required')
                await db.query(
                    `UPDATE expense_groups SET name = COALESCE($2, name), kind = COALESCE($3, kind), color = COALESCE($4, color) WHERE id = $1`,
                    [b.id, b.name !== undefined ? name : null, b.kind ?? null, b.color ?? null]
                )
                return NextResponse.json({ success: true })
            }
            case 'deleteGroup': {
                if (!b.id) return bad('Missing group id')
                // Its categories stay, just without a group (FK is ON DELETE SET NULL).
                await db.query(`DELETE FROM expense_groups WHERE id = $1`, [b.id])
                return NextResponse.json({ success: true })
            }
            case 'addCategory': {
                if (!name) return bad('Category name is required')
                const budget = b.monthly_budget === '' || b.monthly_budget == null ? null : Number(b.monthly_budget)
                if (budget !== null && (!Number.isFinite(budget) || budget < 0)) return bad('Budget must be a positive number')
                // Re-adding a name that exists (e.g. hidden earlier) just updates and shows it again.
                const { rows: [row] } = await db.query(
                    `INSERT INTO expense_categories (name, group_id, monthly_budget, is_active)
                     VALUES ($1, $2, $3, true)
                     ON CONFLICT (name) DO UPDATE SET group_id = EXCLUDED.group_id, is_active = true,
                        monthly_budget = COALESCE(EXCLUDED.monthly_budget, expense_categories.monthly_budget)
                     RETURNING *`,
                    [name, b.group_id || null, budget]
                )
                return NextResponse.json(row, { status: 201 })
            }
            case 'updateCategory': {
                if (!b.id) return bad('Missing category id')
                const sets: string[] = []
                const params: unknown[] = [b.id]
                if ('group_id' in b) { params.push(b.group_id || null); sets.push(`group_id = $${params.length}`) }
                if ('monthly_budget' in b) {
                    const budget = b.monthly_budget === '' || b.monthly_budget == null ? null : Number(b.monthly_budget)
                    if (budget !== null && (!Number.isFinite(budget) || budget < 0)) return bad('Budget must be a positive number')
                    params.push(budget); sets.push(`monthly_budget = $${params.length}`)
                }
                if ('is_active' in b) { params.push(!!b.is_active); sets.push(`is_active = $${params.length}`) }
                if (sets.length === 0) return bad('Nothing to update')
                await db.query(`UPDATE expense_categories SET ${sets.join(', ')} WHERE id = $1`, params)
                return NextResponse.json({ success: true })
            }
            case 'deleteCategory': {
                if (!b.id) return bad('Missing category id')
                // Only removes the setting — expenses already using this name keep it.
                await db.query(`DELETE FROM expense_categories WHERE id = $1`, [b.id])
                return NextResponse.json({ success: true })
            }
            default:
                return bad('Unknown action')
        }
    } catch (err) {
        if ((err as { code?: string }).code === '42P01') {
            return NextResponse.json({ error: 'Expense categories need the latest database migration (run: npx prisma migrate deploy).' }, { status: 503 })
        }
        throw err
    }
}
