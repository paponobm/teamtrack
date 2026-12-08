import type { Pool, PoolClient } from 'pg'

// Moving money between our own accounts (cash-out, transfer) is neither income nor expense —
// only the provider's fee is. It's booked as its own paid expense, paid FROM the source account,
// so that account's balance drops by amount + fee and the fee shows in the Expense Hub.
export const TRANSFER_FEE_CATEGORY = 'Mobile banking fee'
export const TRANSFER_FEE_SOURCE_LABEL = 'Accounts & Transfers'

export const isMissingColumn = (err: unknown) => (err as { code?: string }).code === '42703'

/** Normalises a fee from a request body: a finite amount ≥ 0, rounded to paisa. */
export function parseFee(raw: unknown): number | null {
    if (raw === undefined || raw === null || raw === '') return 0
    const n = Number(raw)
    if (!Number.isFinite(n) || n < 0) return null
    return Math.round(n * 100) / 100
}

export async function createFeeExpense(db: Pool | PoolClient, p: {
    kind: 'Cash-out' | 'Transfer'; date: string; fee: number; from: string; to: string; trxId: string | null; approverId: string
}): Promise<string> {
    // Make sure the category sits in "Payment & finance" (best-effort; never overrides a setting).
    await db.query(
        `INSERT INTO expense_categories (name, group_id)
         SELECT $1, (SELECT id FROM expense_groups WHERE lower(name) = 'payment & finance' ORDER BY sort_order LIMIT 1)
         ON CONFLICT (name) DO NOTHING`, [TRANSFER_FEE_CATEGORY]
    ).catch(() => { /* groups not set up yet */ })

    const description = `${p.kind} fee · ${p.from} → ${p.to}`
    const { rows: [row] } = await db.query(
        `INSERT INTO expenses (date, category, description, amount, payment_method, payment_status, submitted_by, approved_by, invoice_id, note, approved_at)
         VALUES ($1, $2, $3, $4, $5, 'paid', NULL, $6, $7, $8, now()) RETURNING id`,
        [p.date, TRANSFER_FEE_CATEGORY, description, p.fee, p.from, p.approverId, p.trxId, 'Auto-posted from Accounts & Transfers']
    )
    return row.id as string
}
