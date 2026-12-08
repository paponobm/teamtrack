import { requireAuth, isAuthed } from '@/lib/auth'
import { computeAccountBalances } from '@/lib/accountBalances'
import { NextResponse } from 'next/server'

// GET /api/finance/account-balances — each account's real running balance, org-wide.
// See computeAccountBalances in src/lib/accountBalances.ts.
export async function GET() {
    const auth = await requireAuth(3) // Admin+
    if (!isAuthed(auth)) return auth
    return NextResponse.json({ balances: await computeAccountBalances(auth.db) })
}
