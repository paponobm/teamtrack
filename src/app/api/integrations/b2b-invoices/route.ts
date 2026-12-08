import { NextResponse } from 'next/server'
import { timingSafeEqual } from 'crypto'
import { pool } from '@/lib/db'
import { B2B_EXPENSE_CATEGORY, B2B_SOURCE_LABEL, b2bExternalRef } from '@/lib/b2bSync'

// POST /api/integrations/b2b-invoices — called by the OBM sourcing backend (not by a browser).
// Header: x-teamtrack-secret: <B2B_SYNC_SECRET>   (same value set on both servers)
// Body:   { invoices: B2bInvoice[] }  — one PO after a change, or many during the periodic re-sync.
//
// Each PO is the full current state; this is idempotent. Fully PAID (and not cancelled) → one
// approved, auto-posted expense (upserted by external_ref). Anything else → that expense is removed.

interface B2bInvoice {
    id: string
    invoiceNumber: string
    vendorName?: string | null
    /** Goods + labour + courier − discount, in taka. */
    amount: number
    paid: boolean
    cancelled?: boolean
    /** When the PO became fully PAID (ISO). */
    paidAt?: string | null
}

const MAX_BATCH = 500

function authorized(request: Request) {
    const expected = process.env.B2B_SYNC_SECRET
    const given = request.headers.get('x-teamtrack-secret') || ''
    if (!expected || expected.length < 16) return false
    const a = Buffer.from(given), b = Buffer.from(expected)
    return a.length === b.length && timingSafeEqual(a, b)
}

/** The calendar day in Bangladesh — the business's own day, whatever the server's timezone. */
const dhakaDay = (iso: string) => new Date(iso).toLocaleDateString('en-CA', { timeZone: 'Asia/Dhaka' })

export async function POST(request: Request) {
    if (!process.env.B2B_SYNC_SECRET) return NextResponse.json({ error: 'B2B sync is not configured' }, { status: 503 })
    if (!authorized(request)) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })

    const body = await request.json().catch(() => null) as { invoices?: B2bInvoice[] } | null
    const invoices = Array.isArray(body?.invoices) ? body!.invoices : null
    if (!invoices) return NextResponse.json({ error: 'invoices[] is required' }, { status: 400 })
    if (invoices.length > MAX_BATCH) return NextResponse.json({ error: `At most ${MAX_BATCH} invoices per call` }, { status: 400 })

    // Make sure the category sits in the "Product cost" group (best-effort: the table may not
    // exist yet, and an existing setting is never overwritten).
    await pool.query(
        `INSERT INTO expense_categories (name, group_id)
         SELECT $1, (SELECT id FROM expense_groups WHERE lower(name) = 'product cost' ORDER BY sort_order LIMIT 1)
         ON CONFLICT (name) DO NOTHING`, [B2B_EXPENSE_CATEGORY]
    ).catch(() => { /* groups not set up yet */ })

    let posted = 0, removed = 0
    const errors: { id: string; error: string }[] = []
    for (const inv of invoices) {
        if (!inv || typeof inv.id !== 'string' || !inv.id || typeof inv.invoiceNumber !== 'string') {
            errors.push({ id: String(inv?.id ?? ''), error: 'id and invoiceNumber are required' })
            continue
        }
        const ref = b2bExternalRef(inv.id)
        const amount = Math.round(Number(inv.amount))
        const paidAt = inv.paidAt && !Number.isNaN(Date.parse(inv.paidAt)) ? inv.paidAt : null
        try {
            if (inv.paid && !inv.cancelled && amount > 0 && paidAt) {
                // Just the PO number and vendor — the item list is in the sourcing app.
                const description = [inv.invoiceNumber, inv.vendorName].filter(Boolean).join(' · ').slice(0, 500)
                await pool.query(
                    `INSERT INTO expenses (date, category, description, amount, payment_method, payment_status,
                                           submitted_by, approved_by, invoice_id, business_name, note, approved_at, external_ref)
                     VALUES ($1, $2, $3, $4, $5, 'paid', NULL, NULL, $6, $7, $8, $9, $10)
                     ON CONFLICT (external_ref) DO UPDATE SET
                        date = EXCLUDED.date, category = EXCLUDED.category, description = EXCLUDED.description,
                        amount = EXCLUDED.amount, payment_method = EXCLUDED.payment_method, payment_status = 'paid',
                        invoice_id = EXCLUDED.invoice_id, business_name = EXCLUDED.business_name,
                        note = EXCLUDED.note, approved_at = EXCLUDED.approved_at`,
                    [dhakaDay(paidAt), B2B_EXPENSE_CATEGORY, description, amount, B2B_SOURCE_LABEL, inv.invoiceNumber,
                     inv.vendorName || null, 'Auto-posted from the B2B sourcing app when the PO was fully paid', paidAt, ref]
                )
                posted++
            } else {
                const { rowCount } = await pool.query(`DELETE FROM expenses WHERE external_ref = $1`, [ref])
                removed += rowCount || 0
            }
        } catch (err) {
            errors.push({ id: inv.id, error: (err as Error).message })
        }
    }

    return NextResponse.json({ posted, removed, errors }, { status: errors.length && !posted && !removed ? 500 : 200 })
}
