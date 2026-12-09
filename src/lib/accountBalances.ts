import type { Pool } from 'pg'

// Every account that could ever be picked as a Fund/Payment Gateway/Account/From/To across the
// app (Work Log's Payment Gateway, the Expense Hub's Fund (Method), Cashout/Transaction) —
// mirrors `paymentMethods` in src/app/(dashboard)/expenses/page.tsx. Seeded into the breakdown
// below at ৳0 so an account with no activity yet (e.g. "Bank") still shows up instead of
// silently disappearing until its first transaction.
/** finance_funds.category for accounts added with Accounts & Transfers → "+ Add account". */
export const ACCOUNT_CATEGORY = 'Account'

export const KNOWN_ACCOUNTS = ['bKash - Personal(01601251704)', 'bKash - Merchant(01401251704)', 'bKash - Boss(01835251704)', 'Rocket(01835217045)', 'Nagad(01601251704)', 'Bank', 'Cash']

// Each account's real running balance, computed from EVERY admin's income/expenses/cashouts/
// transactions, not just the requesting admin's own. A balance is a shared company fact (how
// much is actually in "bKash - Personal(...)" right now), unlike an Income/Expense LIST — which
// deliberately scopes a plain Admin to only what they personally recorded — so this always
// aggregates org-wide regardless of who calls it.
// (Moved here unchanged from /api/finance/account-balances so Accounts & Transfers shares it.)
// `before` (YYYY-MM-DD, optional): only count money dated before that day — the balance as it
// stood at the start of that day (used by the Profit & Loss cash check). Omitted = all time.
export async function computeAccountBalances(db: Pool, before?: string): Promise<{ account: string; amount: number }[]> {
    const cut = before ? ' AND date < $1' : ''
    const p = before ? [before] : []
    const [{ rows: income }, { rows: expenses }, { rows: cashouts }, { rows: transactions }, { rows: funds }] = await Promise.all([
        db.query(`SELECT amount, source, note FROM income WHERE source IS DISTINCT FROM 'Monthly_Budget'${cut}`, p),
        db.query(`SELECT amount, payment_method FROM expenses WHERE payment_status = 'paid' AND payment_method IS NOT NULL${cut}`, p),
        db.query(`SELECT amount, account, destination FROM cashouts${before ? ' WHERE date < $1' : ''}`, p),
        db.query(`SELECT amount, from_account, to_account FROM fund_transactions${before ? ' WHERE date < $1' : ''}`, p),
        db.query(`SELECT name FROM finance_funds`),
    ])

    const breakdown: Record<string, number> = {}
    const add = (key: string, amt: number) => { breakdown[key] = (breakdown[key] || 0) + amt }

    // Seed every known account (plus any custom Fund someone created) at ৳0 first, so one with
    // no activity yet still appears instead of being left out of the breakdown entirely.
    KNOWN_ACCOUNTS.forEach(acc => { breakdown[acc] = 0 })
    funds.forEach((f: { name: string }) => { breakdown[f.name] = 0 })

    // Same label rule as the Income Hub's getIncomeSourceDisplay: an 'Order Advance' entry
    // is bucketed by its specific gateway (stashed in `note` as "Paid via <gateway>"), every
    // other source (including plain Cash income) by its own `source` text verbatim.
    income.forEach((i: { amount: string | number; source: string | null; note: string | null }) => {
        const base = i.source || 'Other'
        const gatewayMatch = base === 'Order Advance' ? i.note?.match(/^Paid via (.+)$/) : null
        const label = gatewayMatch ? gatewayMatch[1] : base
        add(label, Number(i.amount) || 0)
    })
    expenses.forEach((e: { amount: string | number; payment_method: string }) => add(e.payment_method, -(Number(e.amount) || 0)))
    cashouts.forEach((c: { amount: string | number; account: string; destination: string }) => {
        add(c.account, -(Number(c.amount) || 0))
        add(c.destination, Number(c.amount) || 0)
    })
    transactions.forEach((t: { amount: string | number; from_account: string; to_account: string }) => {
        add(t.from_account, -(Number(t.amount) || 0))
        add(t.to_account, Number(t.amount) || 0)
    })

    return Object.entries(breakdown).sort((a, b) => b[1] - a[1]).map(([account, amount]) => ({ account, amount }))
}

/**
 * Balances of the REAL accounts only — the Payment Gateway list (Work Log), people's cash boxes
 * (employees.allocated_fund) and accounts added with "+ Add account" — in Payment Gateway order.
 * (Moved unchanged from /api/finance/accounts so the Finance Overview shows the same numbers.)
 */
export async function computeRealAccountBalances(db: Pool, before?: string): Promise<{
    balances: { account: string; amount: number }[]
    holders: { id: string; name: string; allocated_fund: string }[]
}> {
    const [allBalances, { rows: holders }, { rows: added }] = await Promise.all([
        computeAccountBalances(db, before),
        db.query(
            `SELECT id, name, allocated_fund FROM employees
             WHERE allocated_fund IS NOT NULL AND btrim(allocated_fund) <> '' AND COALESCE(is_active, true)
             ORDER BY name`),
        db.query(`SELECT name FROM finance_funds WHERE category = $1`, [ACCOUNT_CATEGORY]),
    ])
    const real = new Set<string>([
        ...KNOWN_ACCOUNTS,
        ...holders.map(h => h.allocated_fund as string),
        ...added.map(a => a.name as string),
    ])
    const order = (a: string) => { const i = KNOWN_ACCOUNTS.indexOf(a); return i === -1 ? KNOWN_ACCOUNTS.length : i }
    const byName = new Map(allBalances.map(b => [b.account, b.amount]))
    const balances = [...real]
        .map(account => ({ account, amount: byName.get(account) ?? 0 }))
        .sort((a, b) => order(a.account) - order(b.account) || a.account.localeCompare(b.account))
    return { balances, holders }
}
