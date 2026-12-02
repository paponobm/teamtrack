import { requireAuth, isAuthed } from '@/lib/auth'
import { NextResponse } from 'next/server'

// Every account that could ever be picked as a Fund/Payment Gateway/Account/From/To across the
// app (Work Log's Payment Gateway, the Expense Hub's Fund (Method), Cashout/Transaction) —
// mirrors `paymentMethods` in src/app/(dashboard)/expenses/page.tsx. Seeded into the breakdown
// below at ৳0 so an account with no activity yet (e.g. "Bank") still shows up here instead of
// silently disappearing until its first transaction.
const KNOWN_ACCOUNTS = ['bKash - Personal(01601251704)', 'bKash - Merchant(01401251704)', 'bKash - Boss(01835251704)', 'Rocket(01835217045)', 'Nagad(01601251704)', 'Bank', 'Cash']

// GET /api/finance/account-balances — each account's real running balance, computed
// server-side from EVERY admin's income/expenses/cashouts/transactions, not just the
// requesting admin's own. A balance is a shared company fact (how much is actually in
// "bKash - Personal(...)" right now), unlike an Income/Expense LIST — which deliberately
// scopes a plain Admin to only what they personally recorded — so this endpoint always
// aggregates org-wide regardless of who calls it, and never applies that per-admin filter.
export async function GET() {
    const auth = await requireAuth(3) // Admin+
    if (!isAuthed(auth)) return auth
    const db = auth.db

    const [{ rows: income }, { rows: expenses }, { rows: cashouts }, { rows: transactions }, { rows: funds }] = await Promise.all([
        db.query(`SELECT amount, source, note FROM income WHERE source IS DISTINCT FROM 'Monthly_Budget'`),
        db.query(`SELECT amount, payment_method FROM expenses WHERE payment_status = 'paid' AND payment_method IS NOT NULL`),
        db.query(`SELECT amount, account, destination FROM cashouts`),
        db.query(`SELECT amount, from_account, to_account FROM fund_transactions`),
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

    const balances = Object.entries(breakdown).sort((a, b) => b[1] - a[1]).map(([account, amount]) => ({ account, amount }))
    return NextResponse.json({ balances })
}
