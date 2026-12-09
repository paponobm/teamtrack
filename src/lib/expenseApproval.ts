import type { Pool } from 'pg'
import { currentFundAdjustment } from '@/lib/fundOpening'

interface PendingExpense {
    id: string
    submitted_by: string | null
    amount: number
    payment_status: string
    created_at: string
}

// Approve many pending expenses at once. Mirrors the single-approve rules in PUT /api/expenses
// exactly (same fund-overdraw guard, same approved_by stamping), just applied to a batch.
// Shared by /api/expenses/bulk-approve and the Manager Funds "OK" action.
export async function approvePendingExpenses(db: Pool, ids: string[], approverId: string) {
    const { rows: expenses } = await db.query<PendingExpense>(
        `SELECT id, submitted_by, amount, payment_status, created_at FROM expenses WHERE id = ANY($1)`,
        [ids]
    )

    const pending = expenses.filter(e => e.payment_status === 'pending')
    if (pending.length === 0) return { approvedIds: [] as string[], skipped: [] as { id: string; reason: string }[] }

    // Group by submitter so each submitter's fund is checked cumulatively across the whole
    // batch — approving several of their expenses in one call must not collectively overdraw
    // the fund even though each looks fine individually against the pre-batch balance.
    const bySubmitter = new Map<string, PendingExpense[]>()
    for (const e of pending) {
        const key = e.submitted_by || ''
        if (!bySubmitter.has(key)) bySubmitter.set(key, [])
        bySubmitter.get(key)!.push(e)
    }

    const approvedIds: string[] = []
    const skipped: { id: string; reason: string }[] = []

    for (const [submittedBy, group] of bySubmitter) {
        if (!submittedBy) {
            approvedIds.push(...group.map(e => e.id))
            continue
        }

        const { rows: allocs } = await db.query(`SELECT amount FROM fund_allocations WHERE employee_id = $1`, [submittedBy])
        if (allocs.length === 0) {
            // Not a fund holder — unlimited, same rule as the single-approve endpoint.
            approvedIds.push(...group.map(e => e.id))
            continue
        }

        const allocated = allocs.reduce((s, a) => s + Number(a.amount || 0), 0)
        const { rows: paidExp } = await db.query(
            `SELECT amount FROM expenses WHERE submitted_by = $1 AND payment_status = 'paid'`,
            [submittedBy]
        )
        // + the owner's hand-set opening balance adjustment (Manager Funds), if any
        let remaining = allocated - paidExp.reduce((s, e) => s + Number(e.amount || 0), 0) + await currentFundAdjustment(db, submittedBy)

        // Deterministic order (oldest first) so which ones get skipped is predictable.
        const ordered = [...group].sort((a, b) => new Date(a.created_at).getTime() - new Date(b.created_at).getTime())
        for (const e of ordered) {
            const amt = Number(e.amount || 0)
            if (amt <= remaining) {
                approvedIds.push(e.id)
                remaining -= amt
            } else {
                skipped.push({ id: e.id, reason: 'Exceeds available fund' })
            }
        }
    }

    if (approvedIds.length > 0) {
        await db.query(
            `UPDATE expenses SET payment_status = 'paid', approved_by = $1 WHERE id = ANY($2)`,
            [approverId, approvedIds]
        )
        await stampApprovedAt(db, approvedIds)
    }

    return { approvedIds, skipped }
}

// Record when an expense was approved/rejected. Best-effort on purpose: the approved_at column
// comes from migration 20261206100000 — until it's applied this silently does nothing, so
// approving/rejecting never breaks because of it.
export async function stampApprovedAt(db: Pool, ids: string[]) {
    if (ids.length === 0) return
    try {
        await db.query(`UPDATE expenses SET approved_at = now() WHERE id = ANY($1)`, [ids])
    } catch (err) {
        if ((err as { code?: string }).code !== '42703') throw err
    }
}
