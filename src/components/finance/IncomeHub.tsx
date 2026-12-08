'use client'

import React, { useEffect, useMemo, useState } from 'react'
import { motion } from 'framer-motion'
import { useToast } from '@/lib/ToastContext'
import LoadingSpinner from '@/components/finance/LoadingSpinner'
import { getIncomeSourceDisplay } from '@/lib/incomeDisplay'

// Finance → Income. Three sources:
//   Cash          — recorded here (POST /api/income). Its `source` is the account that received
//                   it (a cash box or a Payment Gateway account), which is how account balances
//                   already bucket income.
//   Order Advance — comes in by itself when an advance is verified in Work Log (source
//                   'Order Advance', linked by work_entry_id) — read-only here.
//   Courier       — COD settlement upload, coming soon.
// Transfers and cash-outs live in Accounts & Transfers.

interface Entry {
    id: string; day: string; description: string | null; amount: number; source: string | null; note: string | null
    invoice_id: string | null; added_by: string | null; added_by_name: string | null
    order_no: string | null; order_sl: number | null; trx_id: string | null; work_entry_id: string | null
}
interface Holder { id: string; name: string; allocated_fund: string }
interface Data {
    month: string; isSuperAdmin: boolean; me: string
    entries: Entry[]; pending: { count: number; amount: number }
    holders: Holder[]; accounts: string[]
}

const GREEN = '#047857'
const tk = (n: number) => `৳${Math.round(n).toLocaleString('en-IN')}`
const pad = (n: number) => String(n).padStart(2, '0')
const thisMonth = () => { const d = new Date(); return `${d.getFullYear()}-${pad(d.getMonth() + 1)}` }
const shift = (m: string, by: number) => { const [y, mo] = m.split('-').map(Number); const d = new Date(y, mo - 1 + by, 1); return `${d.getFullYear()}-${pad(d.getMonth() + 1)}` }
const label = (m: string, style: 'long' | 'short' = 'short') => new Date(`${m}-01T00:00:00`).toLocaleDateString('en-US', { month: style, year: 'numeric' })
const dayLabel = (d: string) => new Date(`${d}T00:00:00`).toLocaleDateString('en-US', { month: 'short', day: 'numeric' })
const today = () => { const d = new Date(); return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}` }
/** "bKash - Personal(01601251704)" → "bKash Personal" */
const accountName = (raw: string) => (raw.match(/^(.*?)\s*\([^)]*\)\s*$/)?.[1] ?? raw).replace(/\s*-\s*/g, ' ').trim()
// Account column: one fixed colour per real account, so bKash Personal / Merchant / Boss never
// share (or swap) a colour. Unknown accounts fall back to the existing source colour.
const ACCOUNT_COLORS: [RegExp, string][] = [
    [/^bKash\s*-\s*Personal/i, '#E2136E'],
    [/^bKash\s*-\s*Merchant/i, '#F97316'],
    [/^bKash\s*-\s*Boss/i, '#7C3AED'],
    [/^Rocket/i, '#2563EB'],
    [/^Nagad/i, '#DC2626'],
    [/^Bank/i, '#0F766E'],
    [/^Cash/i, '#059669'],
]
const accountColor = (acct: string | null, fallback: string) => (acct && ACCOUNT_COLORS.find(([re]) => re.test(acct))?.[1]) || fallback

const isAdvance = (e: Entry) => e.source === 'Order Advance'
/** Which account received it: the gateway for an Order Advance, otherwise the entry's source. */
const accountOf = (e: Entry) => (isAdvance(e) ? getIncomeSourceDisplay(e).detail : e.source) || ''
const orderOf = (e: Entry) => isAdvance(e) ? (e.order_no || (e.order_sl ? `#${e.order_sl}` : null)) : e.invoice_id

interface Props {
    /** Bumped by the page when income changes elsewhere. */
    refreshKey?: number
}

export default function IncomeHub({ refreshKey = 0 }: Props) {
    const toast = useToast()
    const [month, setMonth] = useState(thisMonth)
    const [data, setData] = useState<Data | null>(null)
    const [loadedMonth, setLoadedMonth] = useState<string | null>(null)
    const [reloadKey, setReloadKey] = useState(0)
    const [addTab, setAddTab] = useState<'cash' | 'advance' | 'courier'>('cash')
    const [form, setForm] = useState({ amount: '', order: '', account: '', note: '', date: today() })
    const [saving, setSaving] = useState(false)
    const [search, setSearch] = useState('')
    const [accountFilter, setAccountFilter] = useState('')
    const [statusFilter, setStatusFilter] = useState<'' | 'verified' | 'received'>('')

    useEffect(() => {
        let cancelled = false
        fetch(`/api/finance/income-hub?month=${month}`)
            .then(r => (r.ok ? r.json() : null))
            .then(d => { if (!cancelled && d) setData(d) })
            .catch(() => { /* keep what we have */ })
            .finally(() => { if (!cancelled) setLoadedMonth(month) })
        return () => { cancelled = true }
    }, [month, refreshKey, reloadKey])

    const entries = useMemo(() => data?.entries ?? [], [data])
    const shown = useMemo(() => {
        const q = search.trim().toLowerCase()
        return entries.filter(e =>
            (!accountFilter || accountOf(e) === accountFilter) &&
            (!statusFilter || (statusFilter === 'verified') === isAdvance(e)) &&
            (!q || [orderOf(e), e.trx_id, e.description, e.note, accountOf(e)].some(v => (v || '').toLowerCase().includes(q))))
    }, [entries, search, accountFilter, statusFilter])

    if (!data) return <LoadingSpinner label="Loading income…" />

    const advances = entries.filter(isAdvance)
    const cash = entries.filter(e => !isAdvance(e))
    const sum = (list: Entry[]) => list.reduce((s, e) => s + e.amount, 0)
    const total = sum(entries)
    const usedAccounts = [...new Set(entries.map(accountOf).filter(Boolean))].sort()
    // Received by: people's cash boxes first, then the Payment Gateway accounts.
    const boxNames = new Set(data.holders.map(h => h.allocated_fund))
    const isThis = month === thisMonth(), isLast = month === shift(thisMonth(), -1)
    const switching = loadedMonth !== month

    const pickMonth = (m: string) => setMonth(m)

    const saveCash = async () => {
        const amount = Number(form.amount)
        if (!(amount > 0)) { toast.error('Enter an amount'); return }
        if (!form.account) { toast.error('Pick who received it'); return }
        setSaving(true)
        const order = form.order.trim()
        const res = await fetch('/api/income', {
            method: 'POST', headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
                date: form.date || today(), amount,
                source: form.account, // the receiving account — balances bucket income by source
                invoice_id: order || null,
                description: form.note.trim() || (order ? `Cash sale — Order ${order}` : 'Cash income'),
                note: form.note.trim() || null,
            }),
        })
        setSaving(false)
        if (res.ok) {
            toast.success('Income saved')
            setForm({ amount: '', order: '', account: form.account, note: '', date: today() })
            const savedMonth = (form.date || today()).slice(0, 7)
            if (savedMonth !== month) setMonth(savedMonth); else setReloadKey(k => k + 1)
        } else {
            toast.error((await res.json().catch(() => null))?.error || 'Could not save the income')
        }
    }

    const remove = async (e: Entry) => {
        if (!confirm(`Delete this income of ${tk(e.amount)}?`)) return
        const res = await fetch(`/api/income?id=${e.id}`, { method: 'DELETE' })
        if (res.ok) { toast.success('Deleted'); setReloadKey(k => k + 1) }
        else toast.error((await res.json().catch(() => null))?.error || 'Could not delete')
    }

    const exportCsv = () => {
        const rows = [['Date', 'Source', 'Order', 'Account', 'Trx ID', 'Status', 'Amount', 'Details']]
        shown.forEach(e => rows.push([e.day, isAdvance(e) ? 'Order Advance' : 'Cash', orderOf(e) || '', accountOf(e), e.trx_id || '', isAdvance(e) ? 'Verified' : 'Received', String(e.amount), e.description || '']))
        const csv = rows.map(r => r.map(c => `"${String(c).replace(/"/g, '""')}"`).join(',')).join('\n')
        const link = document.createElement('a')
        link.href = URL.createObjectURL(new Blob([csv], { type: 'text/csv;charset=utf-8' }))
        link.download = `income-${month}.csv`
        link.click()
        URL.revokeObjectURL(link.href)
    }

    const chip = (on: boolean): React.CSSProperties => ({
        padding: '9px 14px', borderRadius: '999px', fontSize: '0.8125rem', fontWeight: 700, cursor: 'pointer',
        border: `1px solid ${on ? GREEN : 'var(--color-border-light)'}`, background: on ? 'rgba(4,120,87,0.08)' : 'var(--color-bg-primary, #fff)',
        color: on ? GREEN : 'var(--color-text-primary)',
    })
    const card: React.CSSProperties = { background: 'var(--color-bg-primary, #fff)', border: '1px solid var(--color-border-light)', borderRadius: '16px' }
    const fieldLabel: React.CSSProperties = { display: 'block', fontSize: '0.8125rem', fontWeight: 600, marginBottom: '6px' }
    const soonBadge = <span style={{ fontSize: '0.625rem', fontWeight: 700, letterSpacing: '0.03em', textTransform: 'uppercase', padding: '2px 6px', borderRadius: '999px', background: 'rgba(15,118,110,0.1)', color: '#0F766E', marginLeft: '6px' }}>Soon</span>

    return (
        <motion.div initial={{ opacity: 0, y: 8 }} animate={{ opacity: 1, y: 0 }} style={{ display: 'flex', flexDirection: 'column', gap: '20px' }}>
            {/* Month filter + export */}
            <div style={{ display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap' }}>
                <button style={chip(isThis)} onClick={() => pickMonth(thisMonth())}>This Month · {label(thisMonth())}</button>
                <button style={chip(isLast)} onClick={() => pickMonth(shift(thisMonth(), -1))}>Last Month · {label(shift(thisMonth(), -1))}</button>
                <div style={{ display: 'flex', alignItems: 'center', gap: '4px', marginLeft: '4px' }}>
                    <button className="btn btn-secondary btn-sm" onClick={() => pickMonth(shift(month, -1))} aria-label="Previous month">‹</button>
                    <span style={{ minWidth: '120px', textAlign: 'center', fontWeight: 700, fontSize: '0.875rem', color: !isThis && !isLast ? GREEN : 'var(--color-text-secondary)' }}>{label(month, 'long')}</span>
                    <button className="btn btn-secondary btn-sm" onClick={() => pickMonth(shift(month, 1))} disabled={isThis} aria-label="Next month">›</button>
                </div>
                {switching && <LoadingSpinner inline label="Loading month" />}
                <button className="btn btn-secondary btn-sm" style={{ marginLeft: 'auto' }} onClick={exportCsv} disabled={shown.length === 0} title="Download the entries shown below as CSV">Export</button>
            </div>

            {/* Summary */}
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(220px, 1fr))', gap: '14px' }}>
                <div style={{ borderRadius: '16px', padding: '20px', background: GREEN, color: '#fff' }}>
                    <div style={{ fontSize: '0.8125rem', fontWeight: 600, opacity: 0.9 }}>Total Income · {isThis ? 'This Month' : label(month)}</div>
                    <div style={{ fontSize: '1.875rem', fontWeight: 800, margin: '6px 0 4px' }}>{tk(total)}</div>
                    <div style={{ fontSize: '0.8125rem', opacity: 0.85 }}>{entries.length} entries</div>
                </div>
                <div style={{ ...card, padding: '20px' }}>
                    <div style={{ fontSize: '0.8125rem', fontWeight: 600, color: 'var(--color-text-secondary)' }}>Cash</div>
                    <div style={{ fontSize: '1.75rem', fontWeight: 800, margin: '6px 0 4px' }}>{tk(sum(cash))}</div>
                    <div style={{ fontSize: '0.8125rem', color: 'var(--color-text-tertiary)' }}>{cash.length} entries</div>
                </div>
                <div style={{ ...card, padding: '20px' }}>
                    <div style={{ fontSize: '0.8125rem', fontWeight: 600, color: 'var(--color-text-secondary)' }}>Order Advance</div>
                    <div style={{ fontSize: '1.75rem', fontWeight: 800, margin: '6px 0 4px' }}>{tk(sum(advances))}</div>
                    <div style={{ fontSize: '0.8125rem', fontWeight: 600, color: '#C2410C' }}>
                        {advances.length} verified{data.pending.count > 0 ? ` · ${data.pending.count} pending (${tk(data.pending.amount)})` : ''}
                    </div>
                </div>
                <div style={{ ...card, padding: '20px', opacity: 0.75 }}>
                    <div style={{ fontSize: '0.8125rem', fontWeight: 600, color: 'var(--color-text-secondary)' }}>Courier (COD collected){soonBadge}</div>
                    <div style={{ fontSize: '1.75rem', fontWeight: 800, margin: '6px 0 4px', color: 'var(--color-text-tertiary)' }}>—</div>
                    <div style={{ fontSize: '0.8125rem', color: 'var(--color-text-tertiary)' }}>Courier invoice upload is coming</div>
                </div>
            </div>

            <div className="income-hub-grid" style={{ display: 'grid', gridTemplateColumns: 'minmax(300px, 1fr) minmax(0, 2fr)', gap: '20px', alignItems: 'start' }}>
                {/* Add income */}
                <section style={{ ...card, padding: '20px' }}>
                    <h2 style={{ margin: '0 0 14px', fontSize: '1.125rem', fontWeight: 700 }}>Add income</h2>
                    <div style={{ display: 'grid', gridTemplateColumns: 'repeat(3, 1fr)', gap: '4px', padding: '4px', borderRadius: '12px', background: 'var(--color-bg-secondary)', marginBottom: '18px' }}>
                        {([['cash', 'Cash'], ['advance', 'Order Advance'], ['courier', 'Courier']] as const).map(([k, l]) => (
                            <button key={k} onClick={() => setAddTab(k)}
                                style={{ padding: '9px 6px', borderRadius: '9px', border: 'none', cursor: 'pointer', fontWeight: 700, fontSize: '0.875rem', lineHeight: 1.2,
                                    background: addTab === k ? 'var(--color-bg-primary, #fff)' : 'transparent', color: addTab === k ? GREEN : 'var(--color-text-secondary)',
                                    boxShadow: addTab === k ? '0 1px 3px rgba(0,0,0,0.08)' : 'none' }}>
                                {l}
                            </button>
                        ))}
                    </div>

                    {addTab === 'cash' && (
                        <div style={{ display: 'flex', flexDirection: 'column', gap: '14px' }}>
                            <div>
                                <label style={fieldLabel}>Amount (৳)</label>
                                <input className="form-input" type="number" min="0" inputMode="decimal" value={form.amount} onChange={e => setForm({ ...form, amount: e.target.value })} placeholder="0" />
                            </div>
                            <div>
                                <label style={fieldLabel}>Order # (optional)</label>
                                <input className="form-input" value={form.order} onChange={e => setForm({ ...form, order: e.target.value })} placeholder="e.g. OBM-1052" />
                            </div>
                            <div>
                                <label style={fieldLabel}>Received by</label>
                                <select className="form-input" value={form.account} onChange={e => setForm({ ...form, account: e.target.value })}>
                                    <option value="">Select…</option>
                                    {data.holders.length > 0 && (
                                        <optgroup label="Cash box">
                                            {data.holders.map(h => <option key={h.id} value={h.allocated_fund}>{accountName(h.allocated_fund)} — {h.name}</option>)}
                                        </optgroup>
                                    )}
                                    <optgroup label="Account">
                                        {data.accounts.filter(a => !boxNames.has(a)).map(a => <option key={a} value={a}>{accountName(a)}{a.includes('(') ? ` (${a.match(/\(([^)]*)\)/)?.[1]})` : ''}</option>)}
                                    </optgroup>
                                </select>
                            </div>
                            <div>
                                <label style={fieldLabel}>Note</label>
                                <input className="form-input" value={form.note} onChange={e => setForm({ ...form, note: e.target.value })} placeholder="Walk-in sale, 2 items" />
                            </div>
                            <div>
                                <label style={fieldLabel}>Date</label>
                                <input className="form-input" type="date" value={form.date} max={today()} onChange={e => setForm({ ...form, date: e.target.value })} />
                            </div>
                            <button className="btn" onClick={saveCash} disabled={saving}
                                style={{ background: GREEN, color: '#fff', border: 'none', padding: '12px', fontWeight: 700, justifyContent: 'center' }}>
                                {saving ? 'Saving…' : 'Save income'}
                            </button>
                        </div>
                    )}
                    {addTab === 'advance' && (
                        <div style={{ fontSize: '0.875rem', color: 'var(--color-text-secondary)', lineHeight: 1.6, background: 'var(--color-bg-secondary)', borderRadius: '12px', padding: '14px' }}>
                            Order advances come in <b>by themselves</b>: when an order&apos;s advance is verified in <b>Work Log</b>, it appears here with its OBM order number and Trx ID.
                            {data.pending.count > 0 && <div style={{ marginTop: '8px', color: '#C2410C', fontWeight: 600 }}>{data.pending.count} advance{data.pending.count === 1 ? '' : 's'} ({tk(data.pending.amount)}) waiting for verification this month.</div>}
                        </div>
                    )}
                    {addTab === 'courier' && (
                        <div style={{ fontSize: '0.875rem', color: 'var(--color-text-secondary)', lineHeight: 1.6, background: 'var(--color-bg-secondary)', borderRadius: '12px', padding: '14px' }}>
                            Courier COD settlement (upload the courier&apos;s invoice, match charges and what they paid) is <b>coming soon</b>.
                        </div>
                    )}
                </section>

                {/* Income entries */}
                <section style={{ ...card, overflow: 'hidden' }}>
                    <div style={{ display: 'flex', alignItems: 'center', gap: '10px', flexWrap: 'wrap', padding: '18px 20px 12px' }}>
                        <h2 style={{ margin: 0, fontSize: '1.125rem', fontWeight: 700, marginRight: 'auto' }}>Income entries</h2>
                        <input className="form-input" style={{ flex: '1 1 200px', maxWidth: '240px' }} placeholder="Search order #, Trx ID, note…" value={search} onChange={e => setSearch(e.target.value)} aria-label="Search income" />
                        <select className="form-input" style={{ flex: '0 1 170px' }} value={accountFilter} onChange={e => setAccountFilter(e.target.value)} aria-label="Account">
                            <option value="">All accounts</option>
                            {usedAccounts.map(a => <option key={a} value={a}>{accountName(a)}</option>)}
                        </select>
                        <select className="form-input" style={{ flex: '0 1 140px' }} value={statusFilter} onChange={e => setStatusFilter(e.target.value as typeof statusFilter)} aria-label="Status">
                            <option value="">All status</option>
                            <option value="verified">Verified</option>
                            <option value="received">Received</option>
                        </select>
                    </div>
                    <div style={{ overflowX: 'auto' }}>
                        <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: '0.875rem', color: 'var(--color-text-primary)' }}>
                            <thead>
                                <tr style={{ background: 'var(--color-bg-secondary)' }}>
                                    {['Date', 'Source', 'Order', 'Account', 'Trx ID', 'Status', 'Amount', ''].map((h, i) => (
                                        <th key={i} style={{ padding: '10px 12px', fontSize: '0.6875rem', fontWeight: 700, letterSpacing: '0.04em', textTransform: 'uppercase', color: 'var(--color-text-tertiary)', textAlign: h === 'Amount' ? 'right' : 'left', whiteSpace: 'nowrap' }}>{h}</th>
                                    ))}
                                </tr>
                            </thead>
                            <tbody>
                                {shown.length === 0 ? (
                                    <tr><td colSpan={8} style={{ padding: '28px', textAlign: 'center', color: 'var(--color-text-tertiary)' }}>No income in {label(month, 'long')}{search || accountFilter || statusFilter ? ' for these filters' : ''}.</td></tr>
                                ) : shown.map(e => {
                                    const display = getIncomeSourceDisplay(e)
                                    const acct = accountOf(e)
                                    const advance = isAdvance(e)
                                    return (
                                        <tr key={e.id} style={{ borderTop: '1px solid var(--color-border-light)' }}>
                                            <td style={{ padding: '12px', whiteSpace: 'nowrap', fontWeight: 500 }}>{dayLabel(e.day)}</td>
                                            <td style={{ padding: '12px', whiteSpace: 'nowrap' }}>{advance ? 'Order Advance' : e.source === 'Product Sell' ? 'Product Sell' : 'Cash'}</td>
                                            <td style={{ padding: '12px', whiteSpace: 'nowrap', fontWeight: 600 }} title={e.description || ''}>{orderOf(e) || <span style={{ color: 'var(--color-text-tertiary)', fontWeight: 400 }}>—</span>}</td>
                                            <td style={{ padding: '12px', whiteSpace: 'nowrap', fontWeight: 600, color: accountColor(acct, display.color) }}>{acct ? accountName(acct) : '—'}</td>
                                            <td style={{ padding: '12px', fontFamily: 'ui-monospace, SFMono-Regular, Menlo, monospace', fontSize: '0.8125rem', whiteSpace: 'nowrap' }}>{e.trx_id || <span style={{ color: 'var(--color-text-tertiary)' }}>—</span>}</td>
                                            <td style={{ padding: '12px', whiteSpace: 'nowrap' }}>
                                                <span style={{ fontSize: '0.75rem', fontWeight: 700, padding: '3px 8px', borderRadius: '999px', color: GREEN, background: 'rgba(16,185,129,0.12)' }}>{advance ? 'Verified' : 'Received'}</span>
                                            </td>
                                            <td style={{ padding: '12px', textAlign: 'right', fontWeight: 800, whiteSpace: 'nowrap', color: display.amountColor }}>{tk(e.amount)}</td>
                                            <td style={{ padding: '8px 12px 8px 0', textAlign: 'right' }}>
                                                {/* Order Advance follows its Work Log entry, so it isn't deleted here. */}
                                                {!advance && (data.isSuperAdmin || e.added_by === data.me) && (
                                                    <button className="btn btn-ghost btn-sm" onClick={() => remove(e)} title="Delete" style={{ padding: '4px', color: '#DC2626' }}>
                                                        <svg width="14" height="14" viewBox="0 0 20 20" fill="currentColor" aria-hidden="true"><path fillRule="evenodd" d="M9 2a1 1 0 00-.894.553L7.382 4H4a1 1 0 000 2v10a2 2 0 002 2h8a2 2 0 002-2V6a1 1 0 100-2h-3.382l-.724-1.447A1 1 0 0011 2H9zM7 8a1 1 0 012 0v6a1 1 0 11-2 0V8zm5-1a1 1 0 00-1 1v6a1 1 0 102 0V8a1 1 0 00-1-1z" clipRule="evenodd" /></svg>
                                                    </button>
                                                )}
                                            </td>
                                        </tr>
                                    )
                                })}
                            </tbody>
                            {shown.length > 0 && (
                                <tfoot>
                                    <tr style={{ borderTop: '1px solid var(--color-border-light)' }}>
                                        <td colSpan={6} style={{ padding: '12px', fontWeight: 800 }}>{shown.length} entries</td>
                                        <td style={{ padding: '12px', textAlign: 'right', fontWeight: 800, whiteSpace: 'nowrap', color: GREEN }}>{tk(sum(shown))}</td>
                                        <td />
                                    </tr>
                                </tfoot>
                            )}
                        </table>
                    </div>
                </section>
            </div>

            {/* Courier settlement — placeholder until courier invoice upload is built */}
            <section style={{ ...card, padding: '18px 20px', display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '12px', flexWrap: 'wrap', borderStyle: 'dashed' }}>
                <div>
                    <div style={{ fontSize: '1.0625rem', fontWeight: 700 }}>Courier settlement{soonBadge}</div>
                    <div style={{ fontSize: '0.8125rem', color: 'var(--color-text-tertiary)', marginTop: '2px' }}>What each courier collected, kept as charges, paid us — and still owes.</div>
                </div>
            </section>
            <style>{`@media (max-width: 960px) { .income-hub-grid { grid-template-columns: 1fr !important; } }`}</style>
        </motion.div>
    )
}
