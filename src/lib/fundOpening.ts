import type { Pool } from 'pg'

// Manager Funds — opening balance set by hand.
//
// The owner can overwrite a fund holder's "Opening balance (1 <month>)" for the current month
// (e.g. after counting the cash). That month — and every month after it — then carries on from
// the typed figure instead of the auto one (all allocations − all paid expenses before the month).
//
// Stored as the typed amount; the difference to the auto figure (the "adjustment") is applied
// everywhere the holder's balance is used: Manager Funds, Team Funds "remaining" and the
// fund-overdraw guard when approving. Table from migration 20261209090000 — until it exists,
// everything behaves exactly as before (no adjustment).

const TZ = 'Asia/Dhaka'

export interface OpeningOverride { employee_id: string; month: string; amount: number }

const isMissingTable = (err: unknown) => (err as { code?: string }).code === '42P01'

/** Current month (YYYY-MM) in Dhaka time. */
export function dhakaMonth(d = new Date()) {
    const p = new Intl.DateTimeFormat('en-CA', { timeZone: TZ, year: 'numeric', month: '2-digit' }).formatToParts(d)
    return `${p.find(x => x.type === 'year')!.value}-${p.find(x => x.type === 'month')!.value}`
}

export async function loadOpeningOverrides(db: Pool, employeeIds: string[]): Promise<OpeningOverride[]> {
    if (employeeIds.length === 0) return []
    try {
        const { rows } = await db.query(
            `SELECT employee_id, month, amount FROM manager_fund_openings WHERE employee_id = ANY($1::uuid[]) ORDER BY month ASC`,
            [employeeIds]
        )
        return rows.map(r => ({ employee_id: r.employee_id, month: r.month, amount: Number(r.amount || 0) }))
    } catch (err) {
        if (isMissingTable(err)) return []
        throw err
    }
}

/**
 * The adjustment in force for `month`: from the latest override at or before it,
 * typed amount − auto opening of that override's month. 0 when there is none.
 * `autoOpeningAt(month)` = allocations − paid expenses dated before the 1st of that month.
 */
export function adjustmentFor(overrides: OpeningOverride[], employeeId: string, month: string, autoOpeningAt: (month: string) => number) {
    const anchor = overrides
        .filter(o => o.employee_id === employeeId && o.month <= month)
        .sort((a, b) => b.month.localeCompare(a.month))[0]
    if (!anchor) return { adjustment: 0, anchor: null as OpeningOverride | null }
    return { adjustment: anchor.amount - autoOpeningAt(anchor.month), anchor }
}

/** Adjustment for a holder's balance right now (used by Team Funds and the approval guard). */
export async function currentFundAdjustment(db: Pool, employeeId: string): Promise<number> {
    const [anchor] = (await loadOpeningOverrides(db, [employeeId]))
        .filter(o => o.month <= dhakaMonth())
        .sort((a, b) => b.month.localeCompare(a.month))
    if (!anchor) return 0
    const start = `${anchor.month}-01`
    const [{ rows: [a] }, { rows: [s] }] = await Promise.all([
        db.query(
            `SELECT COALESCE(SUM(amount), 0) AS t FROM fund_allocations
             WHERE employee_id = $1 AND (created_at AT TIME ZONE '${TZ}')::date < $2::date`,
            [employeeId, start]
        ),
        db.query(
            `SELECT COALESCE(SUM(amount), 0) AS t FROM expenses
             WHERE submitted_by = $1 AND payment_status = 'paid' AND date < $2::date`,
            [employeeId, start]
        ),
    ])
    return anchor.amount - (Number(a.t) - Number(s.t))
}

/** Adjustments for many holders at once (Team Funds list). */
export async function currentFundAdjustments(db: Pool, employeeIds: string[]): Promise<Record<string, number>> {
    const out: Record<string, number> = {}
    const overrides = await loadOpeningOverrides(db, employeeIds)
    const withAnchor = [...new Set(overrides.filter(o => o.month <= dhakaMonth()).map(o => o.employee_id))]
    await Promise.all(withAnchor.map(async id => { out[id] = await currentFundAdjustment(db, id) }))
    return out
}

export async function saveOpeningOverride(db: Pool, employeeId: string, month: string, amount: number | null, setBy: string) {
    try {
        if (amount === null) {
            await db.query(`DELETE FROM manager_fund_openings WHERE employee_id = $1 AND month = $2`, [employeeId, month])
        } else {
            await db.query(
                `INSERT INTO manager_fund_openings (employee_id, month, amount, set_by, updated_at)
                 VALUES ($1, $2, $3, $4, now())
                 ON CONFLICT (employee_id, month) DO UPDATE SET amount = EXCLUDED.amount, set_by = EXCLUDED.set_by, updated_at = now()`,
                [employeeId, month, amount, setBy]
            )
        }
        return true
    } catch (err) {
        if (isMissingTable(err)) return false
        throw err
    }
}
