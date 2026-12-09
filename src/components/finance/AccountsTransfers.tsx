'use client'

import React, { useEffect, useMemo, useState } from 'react'
import { motion, AnimatePresence } from 'framer-motion'
import { useToast } from '@/lib/ToastContext'
import LoadingSpinner from '@/components/finance/LoadingSpinner'
import { useLiveRefresh } from '@/lib/useLiveRefresh'

// Finance → Accounts & Transfers. Balances of every account, and moving money between them:
//   Cash Out  — a mobile wallet / bank → a person's cash box (POST /api/finance/cashouts; also
//               adds to that person's Manager Fund, as cash-outs always have)
//   Transfer  — account → account (POST /api/finance/fund-transactions)
// Moving our own money is neither income nor expense; only the fee is, and the server books it as
// a "Mobile banking fee" expense paid from the source account.

interface Balance { account: string; amount: number }
interface Holder { id: string; name: string; allocated_fund: string }
interface HistoryRow {
    id: string; type: 'cashout' | 'transfer'; day: string; amount: number; from_account: string; to_account: string
    trx_id: string | null; fee: number; created_by: string | null; by_name: string | null
}
interface Data {
    month: string; isSuperAdmin: boolean; feesAvailable: boolean; me: string
    balances: Balance[]; holders: Holder[]; history: HistoryRow[]; totals: { amount: number; fee: number }
}

const TEAL = '#0F766E'
const tk = (n: number) => `${n < 0 ? '−' : ''}৳${Math.abs(Math.round(n)).toLocaleString('en-IN')}`
const pad = (n: number) => String(n).padStart(2, '0')
const thisMonth = () => { const d = new Date(); return `${d.getFullYear()}-${pad(d.getMonth() + 1)}` }
const shift = (m: string, by: number) => { const [y, mo] = m.split('-').map(Number); const d = new Date(y, mo - 1 + by, 1); return `${d.getFullYear()}-${pad(d.getMonth() + 1)}` }
const monthLabel = (m: string) => new Date(`${m}-01T00:00:00`).toLocaleDateString('en-US', { month: 'long', year: 'numeric' })
const dayLabel = (d: string) => new Date(`${d}T00:00:00`).toLocaleDateString('en-US', { month: 'short', day: 'numeric' })
const today = () => { const d = new Date(); return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}` }

/** "bKash - Personal(01601251704)" → { name: "bKash Personal", sub: "01601251704" } */
function accountParts(raw: string) {
    const m = raw.match(/^(.*?)\s*\(([^)]*)\)\s*$/)
    const name = (m ? m[1] : raw).replace(/\s*-\s*/g, ' ').trim()
    return { name, sub: m ? m[2] : null }
}
function accountColor(raw: string) {
    const s = raw.toLowerCase()
    if (s.includes('bkash')) return '#E2136E'
    if (s.includes('nagad')) return '#EA580C'
    if (s.includes('rocket')) return '#8B2F8B'
    if (s.includes('bank')) return '#1D4ED8'
    if (s.includes('cash')) return TEAL
    return '#475569'
}

interface Props {
    /** "+ Add account" in the page header opens this. */
    addAccountOpen?: boolean
    onAddAccountClose?: () => void
    /** Called after a cash-out / transfer is saved or deleted (Manager Funds & Expenses refresh). */
    onChanged?: () => void
}

export default function AccountsTransfers({ addAccountOpen = false, onAddAccountClose, onChanged }: Props) {
    const toast = useToast()
    const [month, setMonth] = useState(thisMonth)
    const [data, setData] = useState<Data | null>(null)
    const [loadedMonth, setLoadedMonth] = useState<string | null>(null)
    const [reloadKey, setReloadKey] = useState(0)
    const [mode, setMode] = useState<'cashout' | 'transfer'>('cashout')
    const [form, setForm] = useState({ from: '', to: '', amount: '', fee: '', trx: '' })
    const [saving, setSaving] = useState(false)
    const [newAccount, setNewAccount] = useState('')
    const [addingAccount, setAddingAccount] = useState(false)

    useEffect(() => {
        let cancelled = false
        fetch(`/api/finance/accounts?month=${month}`)
            .then(r => (r.ok ? r.json() : null))
            .then(d => { if (!cancelled && d) setData(d) })
            .catch(() => { /* keep what we have */ })
            .finally(() => { if (!cancelled) setLoadedMonth(month) })
        return () => { cancelled = true }
    }, [month, reloadKey])
    // Live: re-read quietly every 15s (and on returning to the tab).
    useLiveRefresh(() => setReloadKey(k => k + 1))

    const reload = () => setReloadKey(k => k + 1)

    const balanceOf = useMemo(() => Object.fromEntries((data?.balances ?? []).map(b => [b.account, b.amount])), [data])
    const holdersByBox = useMemo(() => {
        const map: Record<string, string[]> = {}
        ;(data?.holders ?? []).forEach(h => { (map[h.allocated_fund] ??= []).push(h.name) })
        return map
    }, [data])

    if (!data) return <LoadingSpinner label="Loading accounts…" />

    const accounts = data.balances
    const total = accounts.reduce((s, a) => s + a.amount, 0)
    // Where a cash-out can go: a Super Admin picks any cash box; everyone else, their own.
    const intoOptions = data.isSuperAdmin ? data.holders : data.holders.filter(h => h.id === data.me)
    const from = form.from || ''
    const amount = Number(form.amount) || 0
    const fee = Number(form.fee) || 0
    const fromBalance = from ? balanceOf[from] ?? 0 : null
    const short = fromBalance !== null && amount > 0 && amount + fee > fromBalance
    const intoHolder = data.holders.find(h => h.id === form.to)

    const switchMode = (m: 'cashout' | 'transfer') => { setMode(m); setForm(f => ({ ...f, to: '' })) }
    const pickMonth = (m: string) => setMonth(m)

    const save = async () => {
        if (!from) { toast.error(mode === 'cashout' ? 'Pick the wallet to cash out from' : 'Pick the account to send from'); return }
        if (!form.to) { toast.error(mode === 'cashout' ? 'Pick whose cash box it goes into' : 'Pick the account to send to'); return }
        if (!(amount > 0)) { toast.error('Enter an amount'); return }
        if (fee < 0) { toast.error('Fee can’t be negative'); return }
        if ((fee > 0 || form.trx.trim()) && !data.feesAvailable) { toast.error('Fee and Trx ID need the latest database migration'); return }
        setSaving(true)
        const res = mode === 'cashout'
            ? await fetch('/api/finance/cashouts', {
                method: 'POST', headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ date: today(), amount, account: from, holder_id: form.to, fee, trx_id: form.trx.trim() || null }),
            })
            : await fetch('/api/finance/fund-transactions', {
                method: 'POST', headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ date: today(), amount, from_account: from, to_account: form.to, fee, trx_id: form.trx.trim() || null }),
            })
        setSaving(false)
        if (res.ok) {
            toast.success(mode === 'cashout' ? 'Cash-out saved' : 'Transfer saved')
            setForm({ from: '', to: '', amount: '', fee: '', trx: '' })
            if (month !== thisMonth()) setMonth(thisMonth()); else reload()
            onChanged?.()
        } else {
            toast.error((await res.json().catch(() => null))?.error || 'Could not save')
        }
    }

    const remove = async (h: HistoryRow) => {
        if (!confirm(`Delete this ${h.type === 'cashout' ? 'cash-out' : 'transfer'} of ${tk(h.amount)}?${h.fee > 0 ? ` Its ${tk(h.fee)} fee expense is removed too.` : ''}`)) return
        const res = await fetch(`/api/finance/${h.type === 'cashout' ? 'cashouts' : 'fund-transactions'}?id=${h.id}`, { method: 'DELETE' })
        if (res.ok) { toast.success('Deleted'); reload(); onChanged?.() }
        else toast.error((await res.json().catch(() => null))?.error || 'Could not delete')
    }

    const addAccount = async () => {
        const name = newAccount.trim()
        if (!name) return
        if (accounts.some(a => a.account.toLowerCase() === name.toLowerCase())) { toast.error(`"${name}" already exists`); return }
        setAddingAccount(true)
        const res = await fetch('/api/finance/funds', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ name, category: 'Account' }) }) // 'Account' = shown on this page (ACCOUNT_CATEGORY)
        setAddingAccount(false)
        if (res.ok) { toast.success('Account added'); setNewAccount(''); onAddAccountClose?.(); reload() }
        else toast.error((await res.json().catch(() => null))?.error || 'Could not add the account')
    }

    const card: React.CSSProperties = { background: 'var(--color-bg-primary, #fff)', border: '1px solid var(--color-border-light)', borderRadius: '16px' }
    const label: React.CSSProperties = { display: 'block', fontSize: '0.8125rem', fontWeight: 600, marginBottom: '6px', color: 'var(--color-text-primary)' }
    const optionText = (a: Balance) => `${accountParts(a.account).name}${accountParts(a.account).sub ? ` (${accountParts(a.account).sub})` : ''} · ${tk(a.amount)}`

    return (
        <motion.div initial={{ opacity: 0, y: 8 }} animate={{ opacity: 1, y: 0 }} style={{ display: 'flex', flexDirection: 'column', gap: '20px' }}>
            {/* Balances */}
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(200px, 1fr))', gap: '14px' }}>
                <div style={{ borderRadius: '16px', padding: '20px', background: '#0F172A', color: '#fff' }}>
                    <div style={{ fontSize: '0.8125rem', fontWeight: 600, opacity: 0.85 }}>Total in all accounts</div>
                    <div style={{ fontSize: '1.875rem', fontWeight: 800, margin: '6px 0 4px' }}>{tk(total)}</div>
                    <div style={{ fontSize: '0.8125rem', opacity: 0.8 }}>Across {accounts.length} accounts</div>
                </div>
                {accounts.map(a => {
                    const { name, sub } = accountParts(a.account)
                    const holders = holdersByBox[a.account]
                    return (
                        <div key={a.account} style={{ ...card, padding: '20px' }}>
                            <div style={{ fontSize: '0.75rem', fontWeight: 800, letterSpacing: '0.04em', textTransform: 'uppercase', color: accountColor(a.account) }}>{name}</div>
                            <div style={{ fontSize: '1.5rem', fontWeight: 800, margin: '6px 0 4px', color: a.amount < 0 ? '#DC2626' : 'var(--color-text-primary)' }}>{tk(a.amount)}</div>
                            <div style={{ fontSize: '0.8125rem', color: 'var(--color-text-tertiary)' }}>
                                {holders ? `Held by ${holders.join(' & ')}` : sub || 'Account'}
                            </div>
                        </div>
                    )
                })}
            </div>

            <div className="accounts-grid" style={{ display: 'grid', gridTemplateColumns: 'minmax(300px, 1fr) minmax(0, 2fr)', gap: '20px', alignItems: 'start' }}>
                {/* Move money */}
                <section style={{ ...card, padding: '20px' }}>
                    <h2 style={{ margin: '0 0 14px', fontSize: '1.125rem', fontWeight: 700 }}>Move money</h2>
                    <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '4px', padding: '4px', borderRadius: '12px', background: 'var(--color-bg-secondary)', marginBottom: '18px' }}>
                        {(['cashout', 'transfer'] as const).map(m => (
                            <button key={m} onClick={() => switchMode(m)}
                                style={{ padding: '10px', borderRadius: '9px', border: 'none', cursor: 'pointer', fontWeight: 700, fontSize: '0.9375rem',
                                    background: mode === m ? 'var(--color-bg-primary, #fff)' : 'transparent', color: mode === m ? TEAL : 'var(--color-text-secondary)',
                                    boxShadow: mode === m ? '0 1px 3px rgba(0,0,0,0.08)' : 'none' }}>
                                {m === 'cashout' ? 'Cash Out' : 'Transfer'}
                            </button>
                        ))}
                    </div>

                    <div style={{ display: 'flex', flexDirection: 'column', gap: '14px' }}>
                        <div>
                            <label style={label}>{mode === 'cashout' ? 'From wallet' : 'From account'}</label>
                            <select className="form-input" value={from} onChange={e => setForm({ ...form, from: e.target.value, to: mode === 'transfer' && form.to === e.target.value ? '' : form.to })}>
                                <option value="">Select…</option>
                                {accounts.map(a => <option key={a.account} value={a.account}>{optionText(a)}</option>)}
                            </select>
                        </div>
                        <div>
                            <label style={label}>{mode === 'cashout' ? 'Into' : 'To account'}</label>
                            {mode === 'cashout' ? (
                                intoOptions.length === 0 ? (
                                    <div style={{ fontSize: '0.8125rem', color: '#92400E', background: 'rgba(245,158,11,0.1)', borderRadius: '10px', padding: '10px 12px' }}>
                                        {data.isSuperAdmin ? 'Nobody has a cash box yet — set an allocated fund in Members → Edit → Profile.' : 'You have no cash box (allocated fund) yet — ask a Super Admin to set it.'}
                                    </div>
                                ) : (
                                    <select className="form-input" value={form.to} onChange={e => setForm({ ...form, to: e.target.value })}>
                                        <option value="">Select…</option>
                                        {intoOptions.map(h => <option key={h.id} value={h.id} disabled={h.allocated_fund === from}>{accountParts(h.allocated_fund).name} — {h.name}</option>)}
                                    </select>
                                )
                            ) : (
                                <select className="form-input" value={form.to} onChange={e => setForm({ ...form, to: e.target.value })}>
                                    <option value="">Select…</option>
                                    {accounts.filter(a => a.account !== from).map(a => <option key={a.account} value={a.account}>{accountParts(a.account).name}{accountParts(a.account).sub ? ` (${accountParts(a.account).sub})` : ''}</option>)}
                                </select>
                            )}
                        </div>
                        <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '12px' }}>
                            <div>
                                <label style={label}>Amount (৳)</label>
                                <input className="form-input" type="number" min="0" inputMode="decimal" value={form.amount} onChange={e => setForm({ ...form, amount: e.target.value })} placeholder="0" />
                            </div>
                            <div>
                                <label style={label}>{mode === 'cashout' ? 'Cash-out fee (৳)' : 'Fee (৳)'}</label>
                                <input className="form-input" type="number" min="0" inputMode="decimal" value={form.fee} onChange={e => setForm({ ...form, fee: e.target.value })} placeholder="0" />
                            </div>
                        </div>
                        <div>
                            <label style={label}>{mode === 'cashout' ? 'Agent number / Trx ID' : 'Trx ID'}</label>
                            <input className="form-input" value={form.trx} onChange={e => setForm({ ...form, trx: e.target.value })} placeholder={mode === 'cashout' ? 'e.g. BKC91XZ00P' : 'e.g. NGD5521AB'} />
                        </div>

                        <div style={{ borderRadius: '12px', padding: '12px 14px', background: 'rgba(15,118,110,0.07)', fontSize: '0.8125rem', color: TEAL, display: 'flex', flexDirection: 'column', gap: '6px' }}>
                            <div style={{ display: 'flex', justifyContent: 'space-between' }}><span>Leaves source</span><b>{tk(amount + fee)}</b></div>
                            <div style={{ display: 'flex', justifyContent: 'space-between' }}><span>Arrives{mode === 'cashout' && intoHolder ? ` in ${intoHolder.name}'s cash box` : ''}</span><b>{tk(amount)}</b></div>
                            <div style={{ display: 'flex', justifyContent: 'space-between' }}><span>Booked as expense (Mobile banking fee)</span><b>{tk(fee)}</b></div>
                            {short && <div style={{ color: '#B91C1C', fontWeight: 600 }}>More than the {tk(fromBalance ?? 0)} in this account.</div>}
                        </div>

                        <button className="btn" onClick={save} disabled={saving || (mode === 'cashout' && intoOptions.length === 0)}
                            style={{ background: TEAL, color: '#fff', border: 'none', padding: '12px', fontWeight: 700, justifyContent: 'center' }}>
                            {saving ? 'Saving…' : 'Save'}
                        </button>
                    </div>
                </section>

                {/* History */}
                <section style={{ ...card, overflow: 'hidden' }}>
                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '12px', flexWrap: 'wrap', padding: '18px 20px 12px' }}>
                        <h2 style={{ margin: 0, fontSize: '1.125rem', fontWeight: 700 }}>Transfer &amp; cash-out history</h2>
                        <div style={{ display: 'flex', alignItems: 'center', gap: '6px' }}>
                            <button className="btn btn-secondary btn-sm" onClick={() => pickMonth(shift(month, -1))} aria-label="Previous month">‹</button>
                            <span style={{ minWidth: '120px', textAlign: 'center', fontWeight: 700, fontSize: '0.875rem' }}>{monthLabel(month)}</span>
                            <button className="btn btn-secondary btn-sm" onClick={() => pickMonth(shift(month, 1))} disabled={month === thisMonth()} aria-label="Next month">›</button>
                            {loadedMonth !== month && <LoadingSpinner inline label="Loading month" />}
                        </div>
                    </div>
                    <div style={{ overflowX: 'auto' }}>
                        <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: '0.875rem', color: 'var(--color-text-primary)' }}>
                            <thead>
                                <tr style={{ background: 'var(--color-bg-secondary)' }}>
                                    {['Date', 'Type', 'From → To', 'Trx ID', 'By', 'Amount', 'Fee', ''].map((h, i) => (
                                        <th key={i} style={{ padding: '10px 12px', fontSize: '0.6875rem', fontWeight: 700, letterSpacing: '0.04em', textTransform: 'uppercase', color: 'var(--color-text-tertiary)', textAlign: h === 'Amount' || h === 'Fee' ? 'right' : 'left', whiteSpace: 'nowrap' }}>{h}</th>
                                    ))}
                                </tr>
                            </thead>
                            <tbody>
                                {data.history.length === 0 ? (
                                    <tr><td colSpan={8} style={{ padding: '28px', textAlign: 'center', color: 'var(--color-text-tertiary)' }}>No cash-outs or transfers in {monthLabel(month)}.</td></tr>
                                ) : data.history.map(h => (
                                    <tr key={`${h.type}-${h.id}`} style={{ borderTop: '1px solid var(--color-border-light)' }}>
                                        <td style={{ padding: '12px', whiteSpace: 'nowrap', fontWeight: 500 }}>{dayLabel(h.day)}</td>
                                        <td style={{ padding: '12px', whiteSpace: 'nowrap' }}>{h.type === 'cashout' ? 'Cash out' : 'Transfer'}</td>
                                        <td style={{ padding: '12px' }}>{accountParts(h.from_account).name} → {accountParts(h.to_account).name}</td>
                                        <td style={{ padding: '12px', fontFamily: 'ui-monospace, SFMono-Regular, Menlo, monospace', fontSize: '0.8125rem', whiteSpace: 'nowrap' }}>{h.trx_id || <span style={{ color: 'var(--color-text-tertiary)' }}>—</span>}</td>
                                        <td style={{ padding: '12px', whiteSpace: 'nowrap' }}>{h.by_name || '—'}</td>
                                        <td style={{ padding: '12px', textAlign: 'right', fontWeight: 800, whiteSpace: 'nowrap' }}>{tk(h.amount)}</td>
                                        <td style={{ padding: '12px', textAlign: 'right', fontWeight: 700, whiteSpace: 'nowrap', color: h.fee > 0 ? '#C2410C' : 'var(--color-text-tertiary)' }}>{h.fee > 0 ? tk(h.fee) : '—'}</td>
                                        <td style={{ padding: '8px 12px 8px 0', textAlign: 'right' }}>
                                            {data.isSuperAdmin && (
                                                <button className="btn btn-ghost btn-sm" onClick={() => remove(h)} title="Delete" style={{ padding: '4px', color: '#DC2626' }}>
                                                    <svg width="14" height="14" viewBox="0 0 20 20" fill="currentColor" aria-hidden="true"><path fillRule="evenodd" d="M9 2a1 1 0 00-.894.553L7.382 4H4a1 1 0 000 2v10a2 2 0 002 2h8a2 2 0 002-2V6a1 1 0 100-2h-3.382l-.724-1.447A1 1 0 0011 2H9zM7 8a1 1 0 012 0v6a1 1 0 11-2 0V8zm5-1a1 1 0 00-1 1v6a1 1 0 102 0V8a1 1 0 00-1-1z" clipRule="evenodd" /></svg>
                                                </button>
                                            )}
                                        </td>
                                    </tr>
                                ))}
                            </tbody>
                            {data.history.length > 0 && (
                                <tfoot>
                                    <tr style={{ borderTop: '1px solid var(--color-border-light)' }}>
                                        <td colSpan={5} style={{ padding: '12px', fontWeight: 800 }}>{month === thisMonth() ? 'This month' : monthLabel(month)}</td>
                                        <td style={{ padding: '12px', textAlign: 'right', fontWeight: 800, whiteSpace: 'nowrap' }}>{tk(data.totals.amount)}</td>
                                        <td style={{ padding: '12px', textAlign: 'right', fontWeight: 800, whiteSpace: 'nowrap', color: '#C2410C' }}>{tk(data.totals.fee)}</td>
                                        <td />
                                    </tr>
                                </tfoot>
                            )}
                        </table>
                    </div>
                </section>
            </div>
            <style>{`@media (max-width: 960px) { .accounts-grid { grid-template-columns: 1fr !important; } }`}</style>

            {/* Add account */}
            <AnimatePresence>
                {addAccountOpen && (
                    <motion.div className="modal-overlay" initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }} onClick={() => onAddAccountClose?.()}>
                        <motion.div className="modal" initial={{ opacity: 0, scale: 0.95, y: 20 }} animate={{ opacity: 1, scale: 1, y: 0 }} exit={{ opacity: 0, scale: 0.95, y: 20 }}
                            onClick={e => e.stopPropagation()} style={{ maxWidth: '420px', width: '100%' }}>
                            <div className="modal-header">
                                <h2 className="modal-title">Add account</h2>
                                <button className="btn btn-ghost btn-sm" onClick={() => onAddAccountClose?.()}>&times;</button>
                            </div>
                            <div className="modal-body" style={{ display: 'flex', flexDirection: 'column', gap: '10px' }}>
                                <div className="form-group">
                                    <label className="form-label">Account name</label>
                                    <input className="form-input" autoFocus value={newAccount} onChange={e => setNewAccount(e.target.value)} onKeyDown={e => { if (e.key === 'Enter') addAccount() }} placeholder="e.g. Upay(01700000000) or City Bank" />
                                </div>
                                <div style={{ fontSize: '0.75rem', color: 'var(--color-text-tertiary)' }}>
                                    Put the number in brackets to show it under the name. It starts at ৳0 — money comes in through income or a transfer.
                                </div>
                            </div>
                            <div className="modal-footer">
                                <button className="btn btn-secondary btn-sm" onClick={() => onAddAccountClose?.()}>Cancel</button>
                                <button className="btn btn-sm" style={{ background: TEAL, color: '#fff', border: 'none' }} onClick={addAccount} disabled={addingAccount || !newAccount.trim()}>
                                    {addingAccount ? 'Adding…' : 'Add account'}
                                </button>
                            </div>
                        </motion.div>
                    </motion.div>
                )}
            </AnimatePresence>
        </motion.div>
    )
}
