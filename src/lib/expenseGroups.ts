import type { Pool } from 'pg'
import { ADVANCE_EXPENSE_CATEGORY } from '@/lib/advances'
import { EMI_EXPENSE_CATEGORY } from '@/lib/emis'
import { SALARY_EXPENSE_CATEGORY } from '@/lib/payroll'
import { SALARY_PAYMENT_EXPENSE_CATEGORY } from '@/lib/salaryPayments'
import { B2B_EXPENSE_CATEGORY } from '@/lib/b2bSync'
import { TRANSFER_FEE_CATEGORY } from '@/lib/transferFees'

// Expense cost groups — set in Settings → Expense Categories, used by the Expense Hub.
//   kind 'business' → counts as a business cost (goes to Profit & Loss)
//   kind 'family'   → owner drawing, not a business cost
//   kind 'advance'  → salary advance / loan, to be recovered from salary
// An expense joins a group through its category NAME (expenses.category is free text).

export type GroupKind = 'business' | 'family' | 'advance'
export const GROUP_KINDS: { value: GroupKind; label: string }[] = [
    { value: 'business', label: 'Business cost' },
    { value: 'family', label: 'Owner / Family' },
    { value: 'advance', label: 'Salary advance / loan' },
]

export interface ExpenseGroup { id: string; name: string; kind: GroupKind; color: string; sort_order: number }
export interface ExpenseCategory { id: string; name: string; group_id: string | null; monthly_budget: number | null; is_active: boolean; sort_order: number }

// Categories the system posts on its own (payroll, advances, loans, paid B2B purchase orders,
// cash-out / transfer fees) —
// shown as "Auto" in the hub.
export const SYSTEM_CATEGORIES = [ADVANCE_EXPENSE_CATEGORY, EMI_EXPENSE_CATEGORY, SALARY_EXPENSE_CATEGORY, SALARY_PAYMENT_EXPENSE_CATEGORY, B2B_EXPENSE_CATEGORY, TRANSFER_FEE_CATEGORY]

// Starting setup, written to the database the first time the settings are opened.
// Category names match the Add Expense form's list in /expenses.
export const DEFAULT_GROUPS: { name: string; kind: GroupKind; color: string; categories: string[] }[] = [
    { name: 'Product cost', kind: 'business', color: '#1D4ED8', categories: ['Product Purchase', B2B_EXPENSE_CATEGORY] },
    { name: 'Courier & delivery', kind: 'business', color: '#0F766E', categories: ['Courier Charges', 'Transport Bill'] },
    { name: 'Marketing & sales', kind: 'business', color: '#C2410C', categories: ['Marketing', 'Advertising'] },
    { name: 'People', kind: 'business', color: '#7C3AED', categories: ['Salaries', 'Bonus & Commission', 'Employee Snacks Bill', SALARY_EXPENSE_CATEGORY, SALARY_PAYMENT_EXPENSE_CATEGORY] },
    { name: 'Rent & utilities', kind: 'business', color: '#0E7490', categories: ['Office Rent', 'Electricity Bill'] },
    { name: 'Technology & software', kind: 'business', color: '#4F46E5', categories: ['Internet Bill', 'Telephone Bills', 'TalkFuze Bill', 'Development', 'Subscriptions'] },
    { name: 'Office & admin', kind: 'business', color: '#475569', categories: ['Office Supplies', 'Guest Snacks', 'Maintenance', 'Entertainment Bill', 'Travel and Transportation', 'Donations', 'Miscellaneous'] },
    { name: 'Payment & finance', kind: 'business', color: '#9333EA', categories: [TRANSFER_FEE_CATEGORY] },
    { name: 'Losses & refunds', kind: 'business', color: '#B91C1C', categories: ['Customer Refund'] },
    { name: 'Tax & licences', kind: 'business', color: '#A16207', categories: ['Taxes'] },
    { name: 'Owner / Family', kind: 'family', color: '#DB2777', categories: ['Family', 'Personal'] },
    { name: 'Salary advance', kind: 'advance', color: '#0891B2', categories: [ADVANCE_EXPENSE_CATEGORY, EMI_EXPENSE_CATEGORY] },
]

// In-memory version of the defaults, used when the tables don't exist yet (migration not run).
function defaultsInMemory(): { groups: ExpenseGroup[]; categories: ExpenseCategory[] } {
    const groups: ExpenseGroup[] = []
    const categories: ExpenseCategory[] = []
    DEFAULT_GROUPS.forEach((g, gi) => {
        const id = `default-${gi}`
        groups.push({ id, name: g.name, kind: g.kind, color: g.color, sort_order: gi })
        g.categories.forEach((c, ci) => categories.push({ id: `default-${gi}-${ci}`, name: c, group_id: id, monthly_budget: null, is_active: true, sort_order: ci }))
    })
    return { groups, categories }
}

const isMissingTable = (err: unknown) => (err as { code?: string }).code === '42P01'

async function seedDefaults(db: Pool) {
    const client = await db.connect()
    try {
        await client.query('BEGIN')
        // Several pages load at once on first use — take a lock so only one of them seeds,
        // and the others then see the filled table and skip.
        await client.query(`SELECT pg_advisory_xact_lock(hashtext('expense_groups_seed'))`)
        // Another request may have seeded meanwhile — only seed into an empty table.
        const { rows: [{ n }] } = await client.query(`SELECT count(*)::int AS n FROM expense_groups`)
        if (n === 0) {
            for (let gi = 0; gi < DEFAULT_GROUPS.length; gi++) {
                const g = DEFAULT_GROUPS[gi]
                const { rows: [row] } = await client.query(
                    `INSERT INTO expense_groups (name, kind, color, sort_order) VALUES ($1, $2, $3, $4) RETURNING id`,
                    [g.name, g.kind, g.color, gi]
                )
                for (let ci = 0; ci < g.categories.length; ci++) {
                    await client.query(
                        `INSERT INTO expense_categories (name, group_id, sort_order) VALUES ($1, $2, $3)
                         ON CONFLICT (name) DO NOTHING`,
                        [g.categories[ci], row.id, ci]
                    )
                }
            }
        }
        await client.query('COMMIT')
    } catch (err) {
        await client.query('ROLLBACK').catch(() => {})
        throw err
    } finally {
        client.release()
    }
}

// The old seeding could run several times at once and create the default groups 2–3 times
// (categories only went into one copy, as their names are unique). Merge each set of groups
// with the same name and kind into one: keep the copy with the most categories (oldest on a
// tie), move any categories from the others into it, then delete the others.
async function mergeDuplicateGroups(db: Pool) {
    const client = await db.connect()
    try {
        await client.query('BEGIN')
        await client.query(`SELECT pg_advisory_xact_lock(hashtext('expense_groups_seed'))`)
        const { rows } = await client.query(
            `SELECT g.id, g.kind, lower(btrim(g.name)) AS key,
                    (SELECT count(*) FROM expense_categories c WHERE c.group_id = g.id)::int AS cats
             FROM expense_groups g
             ORDER BY g.kind, lower(btrim(g.name)), cats DESC, g.created_at ASC, g.id`)
        let keep: { id: string; kind: string; key: string } | null = null
        for (const r of rows) {
            if (keep && keep.kind === r.kind && keep.key === r.key) {
                await client.query(`UPDATE expense_categories SET group_id = $1 WHERE group_id = $2`, [keep.id, r.id])
                await client.query(`DELETE FROM expense_groups WHERE id = $1`, [r.id])
            } else {
                keep = r
            }
        }
        await client.query('COMMIT')
    } catch (err) {
        await client.query('ROLLBACK').catch(() => {})
        throw err
    } finally {
        client.release()
    }
}

/** Load the group setup; seeds the defaults on first use. `configurable` is false until the migration runs. */
export async function loadExpenseGroups(db: Pool): Promise<{ groups: ExpenseGroup[]; categories: ExpenseCategory[]; configurable: boolean }> {
    try {
        let { rows: groups } = await db.query(`SELECT id, name, kind, color, sort_order FROM expense_groups ORDER BY sort_order, name`)
        if (groups.length === 0) {
            await seedDefaults(db)
            groups = (await db.query(`SELECT id, name, kind, color, sort_order FROM expense_groups ORDER BY sort_order, name`)).rows
        }
        const seen = new Set<string>()
        if (groups.some(g => { const k = `${g.kind}:${String(g.name).trim().toLowerCase()}`; if (seen.has(k)) return true; seen.add(k); return false })) {
            await mergeDuplicateGroups(db)
            groups = (await db.query(`SELECT id, name, kind, color, sort_order FROM expense_groups ORDER BY sort_order, name`)).rows
        }
        const { rows: categories } = await db.query(
            `SELECT id, name, group_id, monthly_budget, is_active, sort_order FROM expense_categories ORDER BY sort_order, name`
        )
        return {
            groups,
            categories: categories.map(c => ({ ...c, monthly_budget: c.monthly_budget === null ? null : Number(c.monthly_budget) })),
            configurable: true,
        }
    } catch (err) {
        if (!isMissingTable(err)) throw err
        return { ...defaultsInMemory(), configurable: false }
    }
}
