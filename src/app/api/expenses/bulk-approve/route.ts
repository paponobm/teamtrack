import { requireAuth, isAuthed } from '@/lib/auth'
import { approvePendingExpenses } from '@/lib/expenseApproval'
import { NextResponse } from 'next/server'

// POST /api/expenses/bulk-approve - approve many pending expenses at once (Super Admin only).
// The rules (fund-overdraw guard, approved_by stamping) live in src/lib/expenseApproval.ts.
export async function POST(request: Request) {
    const auth = await requireAuth(2) // Super Admin only
    if (!isAuthed(auth)) return auth

    const body = await request.json()
    const ids: string[] = Array.isArray(body.ids) ? body.ids : []
    if (ids.length === 0) return NextResponse.json({ error: 'No expenses selected' }, { status: 400 })

    const { approvedIds, skipped } = await approvePendingExpenses(auth.db, ids, auth.employee.id)
    return NextResponse.json({ approved: approvedIds.length, skipped })
}
