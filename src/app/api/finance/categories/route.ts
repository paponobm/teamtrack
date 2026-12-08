import { requireAuth, isAuthed } from '@/lib/auth'
import { SYSTEM_CATEGORIES } from '@/lib/expenseGroups'
import { NextResponse } from 'next/server'
import type { Pool, PoolClient } from 'pg'

// The standard expense categories (same list as the Add Expense form). Seeded into
// finance_categories once, so they can be renamed / deleted from Finance → Expenses → Categories.
const DEFAULT_EXPENSE_CATEGORIES = [
    'Office Rent', 'Electricity Bill', 'Internet Bill', 'Telephone Bills', 'TalkFuze Bill',
    'Employee Snacks Bill', 'Guest Snacks', 'Office Supplies', 'Product Purchase', 'Courier Charges',
    'Transport Bill', 'Travel and Transportation', 'Marketing', 'Advertising', 'Maintenance',
    'Salaries', 'Bonus & Commission', 'Taxes', 'Development', 'Subscriptions', 'Donations',
    'Entertainment Bill', 'Family', 'Personal', 'Miscellaneous', 'Customer Refund',
]

// Names the code depends on (payroll / advances / EMI postings, refund proof rule, income
// mirrored from Work Log, product sales, monthly budget). They are listed but locked.
const LOCKED: Record<string, string[]> = {
    expense: [...SYSTEM_CATEGORIES, 'Customer Refund'],
    income: ['Order Advance', 'Product Sell', 'Monthly_Budget'],
}

// Make sure every category that exists anywhere has a row: the standard list (first time only,
// so a deleted one stays deleted), Settings → Expense Categories, and every category / income
// source already used on an entry (those can't be deleted while used, so re-adding is safe).
async function syncCategoriesWith(db: PoolClient) {
    const { rows: existing } = await db.query(`SELECT name, type FROM finance_categories`)
    const have = new Set(existing.map(r => `${r.type}:${String(r.name).toLowerCase()}`))
    const wanted: { name: string; type: 'expense' | 'income' }[] = []
    if (!existing.some(r => r.type === 'expense')) DEFAULT_EXPENSE_CATEGORIES.forEach(name => wanted.push({ name, type: 'expense' }))

    const { rows: usedExp } = await db.query(`SELECT DISTINCT category AS name FROM expenses WHERE category IS NOT NULL AND btrim(category) <> ''`)
    const { rows: usedInc } = await db.query(`SELECT DISTINCT source AS name FROM income WHERE source IS NOT NULL AND btrim(source) <> ''`)
    // Settings → Expense Categories table may not exist yet (migration pending).
    await db.query('SAVEPOINT settings_cats')
    let settingsCats: Record<string, unknown>[] = []
    try {
        settingsCats = (await db.query(`SELECT name FROM expense_categories`)).rows
    } catch (err) {
        if ((err as { code?: string }).code !== '42P01') throw err
        await db.query('ROLLBACK TO SAVEPOINT settings_cats')
    }
    usedExp.forEach(r => wanted.push({ name: String(r.name), type: 'expense' }))
    settingsCats.forEach(r => wanted.push({ name: String(r.name), type: 'expense' }))
    usedInc.forEach(r => wanted.push({ name: String(r.name), type: 'income' }))

    for (const w of wanted) {
        const key = `${w.type}:${w.name.toLowerCase()}`
        if (have.has(key)) continue
        have.add(key)
        await db.query(`INSERT INTO finance_categories (name, type) VALUES ($1, $2)`, [w.name, w.type])
    }
}

// Runs under a transaction-scoped advisory lock, so two pages loading at once can't both add
// the same category.
async function syncCategories(pool: Pool) {
    const client = await pool.connect()
    try {
        await client.query('BEGIN')
        await client.query(`SELECT pg_advisory_xact_lock(hashtext('finance_categories_sync'))`)
        await syncCategoriesWith(client)
        await client.query('COMMIT')
    } catch (err) {
        await client.query('ROLLBACK')
        throw err
    } finally {
        client.release()
    }
}

// GET /api/finance/categories — every income and expense category, with how many entries use it.
export async function GET() {
    const auth = await requireAuth(0)
    if (!isAuthed(auth)) return auth
    const db = auth.db

    await syncCategories(db)
    const { rows } = await db.query(
        `SELECT c.*,
            CASE WHEN c.type = 'income'
                THEN (SELECT count(*) FROM income i WHERE i.source = c.name)
                ELSE (SELECT count(*) FROM expenses e WHERE e.category = c.name) END::int AS usage_count,
            CASE WHEN c.type = 'income'
                THEN (SELECT COALESCE(SUM(amount), 0) FROM income i WHERE i.source = c.name)
                ELSE (SELECT COALESCE(SUM(amount), 0) FROM expenses e WHERE e.category = c.name) END::float AS usage_amount
         FROM finance_categories c ORDER BY c.name ASC`)
    return NextResponse.json(rows.map(r => ({ ...r, locked: (LOCKED[r.type as string] || []).includes(r.name as string) })))
}

// POST /api/finance/categories
export async function POST(request: Request) {
    const auth = await requireAuth(3) // Admin only
    if (!isAuthed(auth)) return auth

    const body = await request.json()
    const name = String(body.name || '').trim()
    const { type, parent_id } = body

    if (!name || !type) return NextResponse.json({ error: 'Name and type are required' }, { status: 400 })
    const { rows: dup } = await auth.db.query(`SELECT 1 FROM finance_categories WHERE type = $1 AND lower(name) = lower($2)`, [type, name])
    if (dup.length) return NextResponse.json({ error: `"${name}" already exists` }, { status: 409 })

    const { rows: [data] } = await auth.db.query(
        `INSERT INTO finance_categories (name, type, parent_id) VALUES ($1, $2, $3) RETURNING *`,
        [name, type, parent_id || null]
    )

    return NextResponse.json(data, { status: 201 })
}

// PUT /api/finance/categories — rename (Super Admin). Every entry using the old name moves to
// the new one, so totals, budgets and the Expense Hub stay correct.
export async function PUT(request: Request) {
    const auth = await requireAuth(2)
    if (!isAuthed(auth)) return auth
    const db = auth.db

    const body = await request.json()
    const id = body.id as string
    const name = String(body.name || '').trim()
    if (!id || !name) return NextResponse.json({ error: 'Name is required' }, { status: 400 })

    const { rows: [cat] } = await db.query(`SELECT * FROM finance_categories WHERE id = $1`, [id])
    if (!cat) return NextResponse.json({ error: 'Category not found' }, { status: 404 })
    const type = cat.type as string, oldName = cat.name as string
    if ((LOCKED[type] || []).includes(oldName)) return NextResponse.json({ error: `"${oldName}" is used by the system and can't be renamed` }, { status: 400 })
    const parentId = body.parent_id === undefined ? cat.parent_id : (body.parent_id || null)
    if (parentId === id) return NextResponse.json({ error: 'A category can’t be its own parent' }, { status: 400 })
    if (parentId) {
        const { rows: [{ kids }] } = await db.query(`SELECT count(*)::int AS kids FROM finance_categories WHERE parent_id = $1`, [id])
        if (Number(kids) > 0) return NextResponse.json({ error: 'This category has subcategories, so it must stay top-level' }, { status: 400 })
    }

    if (name !== oldName) {
        const { rows: dup } = await db.query(`SELECT 1 FROM finance_categories WHERE type = $1 AND lower(name) = lower($2) AND id <> $3`, [type, name, id])
        if (dup.length) return NextResponse.json({ error: `"${name}" already exists` }, { status: 409 })
    }

    // One client for the whole rename, so it all happens or none of it does.
    const client = await db.connect()
    try {
        await client.query('BEGIN')
        try {
            await client.query(`UPDATE finance_categories SET name = $1, parent_id = $2 WHERE id = $3`, [name, parentId, id])
            if (name !== oldName) {
                if (type === 'income') {
                    await client.query(`UPDATE income SET source = $1 WHERE source = $2`, [name, oldName])
                } else {
                    await client.query(`UPDATE expenses SET category = $1 WHERE category = $2`, [name, oldName])
                    await client.query('SAVEPOINT settings_cat')
                    try {
                        await client.query(`UPDATE expense_categories SET name = $1 WHERE name = $2`, [name, oldName])
                    } catch (err) {
                        if ((err as { code?: string }).code !== '42P01') throw err
                        await client.query('ROLLBACK TO SAVEPOINT settings_cat')
                    }
                }
            }
            await client.query('COMMIT')
        } catch (err) {
            await client.query('ROLLBACK')
            throw err
        }
    } finally {
        client.release()
    }
    return NextResponse.json({ success: true })
}

// DELETE /api/finance/categories — only when no entry uses it and it has no subcategories.
export async function DELETE(request: Request) {
    const auth = await requireAuth(3) // Admin only
    if (!isAuthed(auth)) return auth
    const db = auth.db

    const { searchParams } = new URL(request.url)
    const id = searchParams.get('id')
    if (!id) return NextResponse.json({ error: 'Missing id' }, { status: 400 })

    const { rows: [cat] } = await db.query(`SELECT * FROM finance_categories WHERE id = $1`, [id])
    if (!cat) return NextResponse.json({ success: true })
    const type = cat.type as string, name = cat.name as string
    if ((LOCKED[type] || []).includes(name)) return NextResponse.json({ error: `"${name}" is used by the system and can't be deleted` }, { status: 400 })

    const { rows: [{ n }] } = await db.query(
        type === 'income' ? `SELECT count(*)::int AS n FROM income WHERE source = $1` : `SELECT count(*)::int AS n FROM expenses WHERE category = $1`, [name])
    if (Number(n) > 0) return NextResponse.json({ error: `"${name}" is used by ${n} ${Number(n) === 1 ? 'entry' : 'entries'}. Rename it, or move those entries first.` }, { status: 400 })
    const { rows: [{ kids }] } = await db.query(`SELECT count(*)::int AS kids FROM finance_categories WHERE parent_id = $1`, [id])
    if (Number(kids) > 0) return NextResponse.json({ error: `Delete the ${kids} subcategories of "${name}" first.` }, { status: 400 })

    await db.query(`DELETE FROM finance_categories WHERE id = $1`, [id])
    // Also drop it from Settings → Expense Categories (it's unused), or it would come back here.
    if (type === 'expense') {
        try {
            await db.query(`DELETE FROM expense_categories WHERE name = $1`, [name])
        } catch (err) {
            if ((err as { code?: string }).code !== '42P01') throw err
        }
    }
    return NextResponse.json({ success: true })
}
