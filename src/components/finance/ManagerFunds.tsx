'use client'

import React, { useState, useEffect, useCallback, useMemo, useRef } from 'react'
import { motion, AnimatePresence } from 'framer-motion'
import { useToast } from '@/lib/ToastContext'
import LoadingSpinner from '@/components/finance/LoadingSpinner'
import { useLiveRefresh } from '@/lib/useLiveRefresh'
import { escapeHtml as esc, printDocument } from '@/lib/printDoc'

type Check = 'ok' | 'ask' | 'rejected' | null
interface HolderExpense {
    id: string; day: string | null; description: string | null; category: string | null; amount: number
    invoice_id: string | null; payment_method: string | null; status: string
    fund_id: string | null; note: string | null; business_name: string | null
    approved_at: string | null; approver_name: string | null; owner_check: Check; owner_check_note: string | null
}
interface Holder {
    employee_id: string; name: string; avatar_url: string | null; role: string
    opening: number; opening_auto?: number; opening_set?: boolean; received: number; spent: number; pending: number; closing: number
    categories: { category: string; amount: number }[]
    funds: { id: string; day: string; amount: number; note: string | null; allocated_by: string | null }[]
    expenses: HolderExpense[]
}
interface Data {
    isSuperAdmin: boolean; isFundHolder?: boolean; month: string; holders: Holder[]
    adminTargets: { id: string; name: string }[]; checksAvailable: boolean
}

const TEAL = '#0F766E'
const OTHER_GROUP = '__other__'
const RED = '#B91C1C'
const ORANGE = '#C2410C'
const taka = (n: number) => `${n < 0 ? '−' : ''}৳${Math.abs(Math.round(n)).toLocaleString()}`
const shortDay = (d: string | null) => d ? new Date(`${d}T00:00:00`).toLocaleDateString('en-US', { month: 'short', day: 'numeric' }) : '—'
const monthName = (m: string, style: 'long' | 'short' = 'long') => new Date(`${m}-01T00:00:00`).toLocaleDateString('en-US', { month: style, ...(style === 'long' ? { year: 'numeric' } : {}) })
const shiftMonth = (m: string, by: number) => {
    const [y, mo] = m.split('-').map(Number)
    const d = new Date(y, mo - 1 + by, 1)
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`
}
const formatStamp = (iso: string) => {
    const d = new Date(iso)
    return `${d.toLocaleDateString('en-US', { month: 'short', day: 'numeric' })}, ${d.toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' })}`
}
const currentMonth = () => { const d = new Date(); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}` }

interface Props {
    giveFundOpen: boolean
    onGiveFundClose: () => void
    /** Bumped by the page after the Add Expense form saves, so the list reloads. */
    refreshKey?: number
    /** Fund holder (plain Admin) edits / deletes their own still-pending expense via the page's form. */
    onEditExpense?: (x: HolderExpense) => void
    onDeleteExpense?: (id: string) => void
    /** Tells the page whether the current user is a fund holder (decides the header buttons). */
    onFundHolderChange?: (isFundHolder: boolean) => void
    /** Set by the page's Print menu — prints that document for the selected person and month. */
    printRequest?: { kind: PrintKind; id: number } | null
    onPrintDone?: () => void
}
export type PrintKind = 'statement' | 'funds' | 'expenses'
export type { HolderExpense }

export default function ManagerFunds({ giveFundOpen, onGiveFundClose, refreshKey = 0, onEditExpense, onDeleteExpense, onFundHolderChange, printRequest, onPrintDone }: Props) {
    const toast = useToast()
    const [month, setMonth] = useState(currentMonth)
    const [data, setData] = useState<Data | null>(null)
    const [loading, setLoading] = useState(true)
    // Which month the shown data belongs to — differs from `month` while a new month loads.
    const [loadedMonth, setLoadedMonth] = useState<string | null>(null)
    const [selectedId, setSelectedId] = useState<string | null>(null)
    const [filter, setFilter] = useState<'todo' | 'checked' | 'queried'>('todo')
    const [cashCounted, setCashCounted] = useState('')
    const [busy, setBusy] = useState(false)
    const [picked, setPicked] = useState<string[]>([])
    const [askFor, setAskFor] = useState<{ ids: string[]; note: string } | null>(null)
    const [catFilter, setCatFilter] = useState<string | null>(null) // from "Spent by category"
    const [showFunds, setShowFunds] = useState(false)
    const [form, setForm] = useState({ employee_id: '', amount: '', note: '' })
    const [saving, setSaving] = useState(false)
    // Opening balance being edited (current month, Super Admin) — null when not editing.
    const [openingDraft, setOpeningDraft] = useState<string | null>(null)
    const [savingOpening, setSavingOpening] = useState(false)

    const fetchData = useCallback(async () => {
        try {
            const res = await fetch(`/api/finance/manager-funds?month=${month}`)
            if (res.ok) setData(await res.json())
        } catch { /* ignore */ }
        finally { setLoading(false) }
    }, [month])

    useEffect(() => {
        let cancelled = false
        fetch(`/api/finance/manager-funds?month=${month}`)
            .then(res => (res.ok ? res.json() : null))
            .then(d => { if (!cancelled && d) { setData(d); onFundHolderChange?.(!!d.isFundHolder) } })
            .catch(() => { /* ignore */ })
            .finally(() => { if (!cancelled) { setLoading(false); setLoadedMonth(month) } })
        return () => { cancelled = true }
    }, [month, refreshKey, onFundHolderChange])
    // Live: re-read quietly every 15s (and on returning to the tab).
    useLiveRefresh(fetchData)

    const holders = useMemo(() => data?.holders ?? [], [data])
    const selected = holders.find(h => h.employee_id === selectedId) ?? holders[0] ?? null


    // OK = approve, Reject = reject, Ask = keep status + attach a note. Works on one or many rows.
    const runAction = async (ids: string[], action: 'ok' | 'ask' | 'rejected', note?: string) => {
        if (ids.length === 0) return
        if (action === 'rejected' && !confirm(ids.length === 1 ? 'Reject this expense?' : `Reject ${ids.length} expenses?`)) return
        setBusy(true)
        try {
            const res = await fetch('/api/finance/manager-funds', {
                method: 'POST', headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ ids, action, note }),
            })
            const r = await res.json().catch(() => ({}))
            if (!res.ok) { toast.error(r.error || 'Action failed'); return }
            if (action === 'ok') {
                const skipped = r.skipped?.length || 0
                if (skipped) toast.error(`${skipped} not approved — exceeds the available fund. Give more fund first.`)
                if (r.approved) toast.success(`${r.approved} approved`)
                if (!skipped && !r.approved) toast.success('Marked OK')
            } else if (action === 'rejected') toast.success(`${r.rejected} rejected`)
            else toast.success('Note sent')
            setPicked([]); setAskFor(null)
            await fetchData()
        } catch { toast.error('Action failed') }
        finally { setBusy(false) }
    }

    // Save (or with null, clear back to auto) the selected holder's opening balance for this month.
    const saveOpening = async (amount: number | null) => {
        if (!selected) return
        if (amount !== null && !Number.isFinite(amount)) { toast.error('Enter a valid amount'); return }
        setSavingOpening(true)
        try {
            const res = await fetch('/api/finance/manager-funds', {
                method: 'PUT', headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ employee_id: selected.employee_id, month, amount }),
            })
            const r = await res.json().catch(() => ({}))
            if (!res.ok) { toast.error(r.error || 'Could not save the opening balance'); return }
            toast.success(amount === null ? 'Opening balance back to auto' : 'Opening balance updated')
            setOpeningDraft(null)
            await fetchData()
        } catch { toast.error('Could not save the opening balance') }
        finally { setSavingOpening(false) }
    }

    const handleGiveFund = async () => {
        if (!form.amount || Number(form.amount) <= 0) return
        if (data?.isSuperAdmin && !form.employee_id) return
        setSaving(true)
        try {
            const res = await fetch('/api/funds', {
                method: 'POST', headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ employee_id: form.employee_id, amount: Number(form.amount), note: form.note || null }),
            })
            if (res.ok) {
                toast.success('Fund given successfully')
                onGiveFundClose(); setForm({ employee_id: '', amount: '', note: '' })
                await fetchData()
            } else { const e = await res.json().catch(() => ({})); toast.error(e.error || 'Failed to give fund') }
        } catch { toast.error('Failed to give fund') }
        finally { setSaving(false) }
    }

    // Asked or rejected → Queried; approved (paid) → Checked; everything else → To check.
    const bucketOf = (x: HolderExpense) =>
        x.owner_check === 'ask' || x.status === 'rejected' ? 'queried' : x.status === 'paid' ? 'checked' : 'todo'
    // "Spent by category" shows the top 3 by name and groups the rest as "Other" — the filter
    // follows the same grouping, so clicking "Other" lists every one of those smaller categories.
    const matchesCat = useCallback((x: HolderExpense) => {
        if (!catFilter || !selected) return true
        const cat = x.category || 'Other'
        if (catFilter === OTHER_GROUP) return !selected.categories.slice(0, 3).some(c => c.category === cat)
        return cat === catFilter
    }, [catFilter, selected])
    const filtered = useMemo(() => {
        if (!selected) return []
        return selected.expenses.filter(x => bucketOf(x) === filter && matchesCat(x))
    }, [selected, filter, matchesCat])
    // Approved or rejected rows are done — no checkbox, so bulk actions only touch open rows.
    const isDone = (x: HolderExpense) => bucketOf(x) === 'checked' || x.status === 'rejected'
    const selectable = filtered.filter(x => !isDone(x))
    const visiblePicked = picked.filter(id => selectable.some(x => x.id === id))
    const allPicked = selectable.length > 0 && visiblePicked.length === selectable.length
    const togglePick = (id: string) => setPicked(p => p.includes(id) ? p.filter(x => x !== id) : [...p, id])

    const short = monthName(month, 'short')
    const isThisMonth = month === currentMonth()
    const counted = cashCounted.trim() === '' ? null : Number(cashCounted)
    const diff = counted === null || Number.isNaN(counted) || !selected ? null : counted - selected.closing
    const checkedCount = selected ? selected.expenses.filter(x => bucketOf(x) === 'checked' || x.status === 'rejected').length : 0

    // ── Print (Statement / Fund given / Expenses) for the selected person and month ──────────
    const doPrint = (kind: PrintKind) => {
        if (!selected) { toast.error('Nothing to print yet'); return }
        const h = selected
        const period = monthName(month)
        const head = (docTitle: string) => `
            <div class="head">
                <div><div class="brand">Teamtrack</div><div class="muted">Finance · Manager Funds</div></div>
                <div><div class="doc">${esc(docTitle)}</div><div class="muted" style="text-align:right">Printed ${esc(new Date().toLocaleString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', hour: 'numeric', minute: '2-digit' }))}</div></div>
            </div>
            <div class="meta">
                <div><b>Fund holder</b> ${esc(h.name)}</div>
                <div><b>Role</b> ${esc(h.role)}</div>
                <div><b>Period</b> ${esc(period)}</div>
                <div><b>In hand now</b> ${esc(taka(h.closing))}</div>
            </div>`
        const sign = (a: string, b: string) => `<div class="sign"><div>${esc(a)}</div><div>${esc(b)}</div></div>`
        const foot = `<div class="foot">Generated by Teamtrack · ${esc(h.name)} · ${esc(period)}</div>`
        const statusLabel = (x: HolderExpense) => x.status === 'paid' ? 'Approved' : x.status === 'rejected' ? 'Rejected' : 'Pending'
        let body = ''
        if (kind === 'statement') {
            const cats = h.categories.map(c => `<tr><td>${esc(c.category)}</td><td class="r">${esc(taka(c.amount))}</td></tr>`).join('')
            const countedRow = diff !== null && counted !== null
                ? `<tr><td>Cash actually counted</td><td class="r">${esc(taka(counted))}</td></tr>
                   <tr><td>Difference</td><td class="r ${diff < 0 ? 'red' : diff > 0 ? 'orange' : 'green'}">${diff === 0 ? 'Matches' : esc((diff > 0 ? '+' : '') + taka(diff))}</td></tr>` : ''
            body = head('Fund Statement') + `
                <table class="sum">
                    <tr><td>Opening balance (1 ${esc(short)})</td><td class="r">${esc(taka(h.opening))}</td></tr>
                    <tr><td class="green">+ Fund received</td><td class="r green">${esc(taka(h.received))}</td></tr>
                    <tr><td class="orange">− Spent (approved entries)</td><td class="r orange">${esc(taka(h.spent))}</td></tr>
                    <tr class="total"><td>Should be in hand</td><td class="r">${esc(taka(h.closing))}</td></tr>
                    ${countedRow}
                    ${h.pending > 0 ? `<tr><td class="muted">Waiting for approval (not counted)</td><td class="r muted">${esc(taka(h.pending))}</td></tr>` : ''}
                </table>
                ${cats ? `<h3>Spent by category</h3><table><thead><tr><th>Category</th><th class="r">Amount</th></tr></thead><tbody>${cats}</tbody></table>` : ''}
                <h3>Entries</h3>
                <div class="muted">${h.funds.length} fund ${h.funds.length === 1 ? 'entry' : 'entries'} · ${h.expenses.length} expense ${h.expenses.length === 1 ? 'entry' : 'entries'} (${checkedCount} checked)</div>
                ${sign(`${h.name} (fund holder)`, 'Checked by (owner)')}${foot}`
        } else if (kind === 'funds') {
            const rows = h.funds.map((f, i) => `<tr><td>${i + 1}</td><td>${esc(shortDay(f.day))}</td><td>${esc(f.note || '—')}</td><td>${esc(f.allocated_by || '—')}</td><td class="r">${esc(taka(f.amount))}</td></tr>`).join('')
            body = head('Fund Given') + `
                <table>
                    <thead><tr><th>#</th><th>Date</th><th>How it was given</th><th>Given by</th><th class="r">Amount</th></tr></thead>
                    <tbody>${rows || `<tr><td colspan="5" class="muted" style="text-align:center">No fund given in ${esc(period)}.</td></tr>`}</tbody>
                    <tfoot><tr class="total"><td colspan="4">Total fund given</td><td class="r">${esc(taka(h.received))}</td></tr></tfoot>
                </table>
                ${sign('Given by', `Received by — ${h.name}`)}${foot}`
        } else {
            const list = [...h.expenses].sort((a, b) => (a.day || '').localeCompare(b.day || ''))
            const rows = list.map((x, i) => `<tr>
                <td>${i + 1}</td><td>${esc(shortDay(x.day))}</td>
                <td><b>${esc(x.description || '—')}</b><div class="muted">${esc(x.category || 'Uncategorized')}</div></td>
                <td>${esc(x.payment_method ? (x.invoice_id ? `${x.payment_method} (${x.invoice_id})` : x.payment_method) : '—')}</td>
                <td class="${x.status === 'rejected' ? 'red' : x.status === 'paid' ? 'green' : 'orange'}">${statusLabel(x)}</td>
                <td class="r">${esc(taka(x.amount))}</td></tr>`).join('')
            const sumOf = (st: string) => list.filter(x => x.status === st).reduce((s, x) => s + x.amount, 0)
            body = head('Expense Report') + `
                <table>
                    <thead><tr><th>#</th><th>Date</th><th>What</th><th>Method</th><th>Status</th><th class="r">Amount</th></tr></thead>
                    <tbody>${rows || `<tr><td colspan="6" class="muted" style="text-align:center">No expenses in ${esc(period)}.</td></tr>`}</tbody>
                </table>
                <table class="sum" style="margin-top:14px">
                    <tr><td class="green">Approved</td><td class="r green">${esc(taka(sumOf('paid')))}</td></tr>
                    <tr><td class="orange">Pending</td><td class="r orange">${esc(taka(sumOf('pending')))}</td></tr>
                    <tr><td class="red">Rejected</td><td class="r red">${esc(taka(sumOf('rejected')))}</td></tr>
                    <tr class="total"><td>Counted as spent (approved)</td><td class="r">${esc(taka(h.spent))}</td></tr>
                </table>
                ${sign(`Prepared by — ${h.name}`, 'Approved by')}${foot}`
        }
        const docName = kind === 'statement' ? 'Statement' : kind === 'funds' ? 'Fund given' : 'Expenses'
        printDocument(`${docName} — ${h.name} — ${period}`, body)
    }
    const printRef = useRef(doPrint)
    useEffect(() => { printRef.current = doPrint })
    useEffect(() => {
        if (!printRequest) return
        printRef.current(printRequest.kind)
        onPrintDone?.()
    }, [printRequest, onPrintDone])

    const giveFundModal = (
        <AnimatePresence>
            {giveFundOpen && data && (
                <motion.div className="modal-overlay" initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }} onClick={onGiveFundClose}
                    style={{ position: 'fixed', inset: 0, background: 'rgba(0,0,0,0.4)', display: 'flex', alignItems: 'center', justifyContent: 'center', zIndex: 1000, padding: '20px' }}>
                    <motion.div className="card" initial={{ opacity: 0, scale: 0.96, y: 16 }} animate={{ opacity: 1, scale: 1, y: 0 }} exit={{ opacity: 0, scale: 0.96, y: 16 }}
                        onClick={e => e.stopPropagation()} style={{ maxWidth: '420px', width: '100%', padding: '20px' }}>
                        <h3 style={{ fontSize: '1rem', fontWeight: 700, marginBottom: '14px' }}>Give Fund</h3>
                        <div style={{ display: 'flex', flexDirection: 'column', gap: '14px' }}>
                            {data.isSuperAdmin ? (
                                <div className="form-group">
                                    <label className="form-label">Give to *</label>
                                    <select className="form-input" value={form.employee_id} onChange={e => setForm({ ...form, employee_id: e.target.value })}>
                                        <option value="">Select Manager / AGM...</option>
                                        {data.adminTargets.map(t => <option key={t.id} value={t.id}>{t.name}</option>)}
                                    </select>
                                </div>
                            ) : (
                                <p style={{ fontSize: '0.8125rem', color: 'var(--color-text-tertiary)', margin: 0 }}>This adds to your own fund.</p>
                            )}
                            <div className="form-group">
                                <label className="form-label">Amount (৳) *</label>
                                <input className="form-input" type="number" min="1" value={form.amount} onChange={e => setForm({ ...form, amount: e.target.value })} placeholder="e.g. 20000" />
                            </div>
                            <div className="form-group">
                                <label className="form-label">How was it given?</label>
                                <input className="form-input" value={form.note} onChange={e => setForm({ ...form, note: e.target.value })} placeholder="e.g. bKash Boss → Trx BKX11, Cash by Abdullah, Cheque #4471" />
                            </div>
                        </div>
                        <div style={{ display: 'flex', justifyContent: 'flex-end', gap: '8px', marginTop: '18px' }}>
                            <button className="btn btn-secondary btn-sm" onClick={onGiveFundClose}>Cancel</button>
                            <button className="btn btn-sm" style={{ background: TEAL, color: '#fff', border: 'none' }} onClick={handleGiveFund}
                                disabled={saving || (data.isSuperAdmin && !form.employee_id) || !form.amount}>
                                {saving ? 'Saving...' : 'Give fund'}
                            </button>
                        </div>
                    </motion.div>
                </motion.div>
            )}
        </AnimatePresence>
    )

    if (loading && !data) return <LoadingSpinner label="Loading manager funds…" />

    // Month switcher
    const monthBar = (
        <div style={{ display: 'flex', alignItems: 'center', gap: '8px', marginBottom: '16px' }}>
            <button className="btn btn-secondary btn-sm" onClick={() => { setMonth(m => shiftMonth(m, -1)); setCashCounted(''); setCatFilter(null); setPicked([]); setOpeningDraft(null) }} title="Previous month">‹</button>
            <div style={{ minWidth: '140px', textAlign: 'center', fontWeight: 600, fontSize: '0.9375rem' }}>{monthName(month)}</div>
            <button className="btn btn-secondary btn-sm" onClick={() => { setMonth(m => shiftMonth(m, 1)); setCashCounted(''); setCatFilter(null); setPicked([]); setOpeningDraft(null) }} disabled={isThisMonth} title="Next month">›</button>
            {!isThisMonth && <button className="btn btn-ghost btn-sm" onClick={() => { setMonth(currentMonth()); setCashCounted(''); setCatFilter(null); setPicked([]); setOpeningDraft(null) }}>This month</button>}
            {loadedMonth !== null && loadedMonth !== month && <LoadingSpinner inline label="Loading month" />}
        </div>
    )

    if (!data || holders.length === 0) {
        return (
            <>
                {monthBar}
                <div className="card" style={{ padding: '48px 24px', textAlign: 'center', color: 'var(--color-text-tertiary)', fontSize: '0.875rem' }}>
                    {data && !data.isSuperAdmin ? 'No fund has been given to you yet.' : 'No funds given yet. Use “Give fund” to hand money to the Manager or AGM.'}
                </div>
                {giveFundModal}
            </>
        )
    }

    const totalCount = selected?.expenses.length ?? 0
    const firstName = selected?.name.split(' ')[0] ?? ''
    const topCats = selected ? selected.categories.slice(0, 3) : []
    const otherCats = selected ? selected.categories.slice(3) : []

    return (
        <motion.div initial={{ opacity: 0, y: 8 }} animate={{ opacity: 1, y: 0 }}>
            {monthBar}

            {/* Holder cards */}
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(280px, 1fr))', gap: '16px', marginBottom: '24px' }}>
                {holders.map(h => {
                    const active = selected?.employee_id === h.employee_id
                    const over = h.closing < 0
                    return (
                        <button key={h.employee_id} onClick={() => { setSelectedId(h.employee_id); setCashCounted(''); setPicked([]); setCatFilter(null); setShowFunds(false); setOpeningDraft(null) }}
                            style={{
                                textAlign: 'left', cursor: 'pointer', padding: '22px 22px 20px', borderRadius: '16px',
                                border: `${active ? 2 : 1}px solid ${active ? TEAL : 'var(--color-border-light)'}`,
                                background: active ? 'rgba(15,118,110,0.06)' : 'var(--color-bg-primary, #fff)',
                                color: 'inherit', transition: 'border-color 0.15s, background 0.15s',
                            }}>
                            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '8px' }}>
                                <span style={{ fontSize: '1rem', fontWeight: 800, textTransform: 'uppercase', letterSpacing: '0.01em' }}>{h.name}</span>
                                <span style={{ fontSize: '0.75rem', fontWeight: 600, color: 'var(--color-text-secondary)' }}>{h.role}</span>
                            </div>
                            <div style={{ display: 'flex', alignItems: 'baseline', gap: '6px', marginTop: '8px' }}>
                                <span style={{ fontSize: '1.75rem', fontWeight: 800, color: over ? RED : TEAL }}>{taka(h.closing)}</span>
                                <span style={{ fontSize: '0.8125rem', fontWeight: 600, color: 'var(--color-text-secondary)' }}>{over ? 'overspent' : 'in hand'}</span>
                            </div>
                            <div style={{ fontSize: '0.8125rem', color: 'var(--color-text-tertiary)', marginTop: '6px' }}>
                                {short}: received {taka(h.received)} · spent {taka(h.spent)}
                            </div>
                        </button>
                    )
                })}
            </div>

            {selected && (
                <div style={{ display: 'grid', gridTemplateColumns: 'minmax(300px, 1fr) minmax(0, 2.1fr)', gap: '20px', alignItems: 'start' }} className="manager-funds-grid">
                    {/* Statement */}
                    <div className="card" style={{ padding: '22px' }}>
                        <div style={{ fontSize: '1.125rem', fontWeight: 700, marginBottom: '12px' }}>{selected.name} · {new Date(`${month}-01T00:00:00`).toLocaleDateString('en-US', { month: 'long' })} statement</div>
                        {/* Opening balance — the owner can set it by hand for the current month only;
                            Should be in hand (and every later month) then counts from the typed figure. */}
                        {openingDraft !== null ? (
                            <div style={{ padding: '6px 0' }}>
                                <div style={{ fontSize: '0.9375rem', marginBottom: '6px' }}>Opening balance (1 {short})</div>
                                <div style={{ display: 'flex', gap: '6px', alignItems: 'center' }}>
                                    <input className="form-input" type="number" autoFocus value={openingDraft} onChange={e => setOpeningDraft(e.target.value)}
                                        onKeyDown={e => { if (e.key === 'Enter' && openingDraft.trim() !== '') saveOpening(Number(openingDraft)); if (e.key === 'Escape') setOpeningDraft(null) }}
                                        placeholder="৳ opening amount" style={{ flex: 1, minWidth: 0 }} />
                                    <button className="btn btn-sm" style={{ background: TEAL, color: '#fff', border: 'none' }}
                                        disabled={savingOpening || openingDraft.trim() === ''} onClick={() => saveOpening(Number(openingDraft))}>
                                        {savingOpening ? 'Saving...' : 'Save'}
                                    </button>
                                    <button className="btn btn-secondary btn-sm" disabled={savingOpening} onClick={() => setOpeningDraft(null)}>Cancel</button>
                                </div>
                                <div style={{ display: 'flex', justifyContent: 'space-between', gap: '8px', fontSize: '0.75rem', color: 'var(--color-text-tertiary)', marginTop: '6px' }}>
                                    <span>Auto figure: {taka(selected.opening_auto ?? selected.opening)}</span>
                                    {selected.opening_set && (
                                        <button onClick={() => saveOpening(null)} disabled={savingOpening}
                                            style={{ border: 'none', background: 'transparent', padding: 0, color: TEAL, fontWeight: 600, cursor: 'pointer', fontSize: '0.75rem' }}>
                                            Reset to auto
                                        </button>
                                    )}
                                </div>
                            </div>
                        ) : (
                            <div title="Left in hand at the end of last month" style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'baseline', padding: '6px 0', fontSize: '0.9375rem' }}>
                                <span>
                                    Opening balance (1 {short})
                                    {selected.opening_set && <span style={{ marginLeft: '6px', fontSize: '0.6875rem', fontWeight: 700, color: '#92400E' }}>set by owner</span>}
                                </span>
                                <span style={{ display: 'inline-flex', alignItems: 'center', gap: '6px' }}>
                                    <span style={{ fontWeight: 700 }}>{taka(selected.opening)}</span>
                                    {data.isSuperAdmin && isThisMonth && (
                                        <button className="btn btn-ghost btn-sm" onClick={() => setOpeningDraft(String(Math.round(selected.opening)))}
                                            title="Edit opening balance" aria-label="Edit opening balance" style={{ padding: '4px', color: TEAL }}>
                                            <svg width="14" height="14" viewBox="0 0 20 20" fill="currentColor"><path d="M13.586 3.586a2 2 0 112.828 2.828l-.793.793-2.828-2.828.793-.793zM11.379 5.793L3 14.172V17h2.828l8.38-8.379-2.83-2.828z" /></svg>
                                        </button>
                                    )}
                                </span>
                            </div>
                        )}
                        <Row label="+ Fund received" value={taka(selected.received)} color={TEAL} />
                        <Row label="− Spent (paid entries)" value={taka(selected.spent)} color={ORANGE} />
                        {selected.pending > 0 && (
                            <div style={{ fontSize: '0.75rem', color: '#92400E', margin: '-2px 0 2px' }}>
                                + {taka(selected.pending)} waiting for approval — not counted until paid
                            </div>
                        )}
                        <div style={{ borderTop: '2px solid var(--color-text-primary)', margin: '10px 0 8px' }} />
                        <Row label={<b>Should be in hand</b>} value={<b>{taka(selected.closing)}</b>} big />

                        <label style={{ display: 'block', fontSize: '0.8125rem', fontWeight: 600, margin: '18px 0 6px' }}>Cash actually counted in hand</label>
                        <input className="form-input" type="number" value={cashCounted} onChange={e => setCashCounted(e.target.value)} placeholder="৳ amount counted" />
                        {diff !== null && (
                            <div style={{
                                marginTop: '12px', padding: '12px 14px', borderRadius: '10px', fontSize: '0.875rem', fontWeight: 600,
                                background: diff === 0 ? 'rgba(15,118,110,0.08)' : diff < 0 ? 'rgba(220,38,38,0.08)' : 'rgba(234,179,8,0.12)',
                                color: diff === 0 ? TEAL : diff < 0 ? RED : '#92400E',
                            }}>
                                {diff === 0 ? 'Cash matches — all good.'
                                    : diff < 0 ? `Short by ${taka(-diff)} — ask ${firstName} to explain or add the missing entry`
                                        : `Extra ${taka(diff)} in hand — an income or fund entry may be missing`}
                            </div>
                        )}

                        <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: '0.8125rem', marginTop: '18px' }}>
                            <span>Entries checked by owner</span><b>{checkedCount} of {totalCount}</b>
                        </div>
                        <div style={{ height: 8, borderRadius: 4, background: 'var(--color-bg-secondary)', marginTop: '6px', overflow: 'hidden' }}>
                            <div style={{ height: '100%', width: `${totalCount ? (checkedCount / totalCount) * 100 : 0}%`, background: TEAL, borderRadius: 4, transition: 'width 0.3s' }} />
                        </div>

                        {selected.categories.length > 0 && (
                            <>
                                <div style={{ fontSize: '0.8125rem', fontWeight: 700, margin: '18px 0 6px' }}>Spent by category</div>
                                {[...topCats.map(c => ({ key: c.category, label: c.category, amount: c.amount })),
                                    ...(otherCats.length > 0 ? [{ key: OTHER_GROUP, label: 'Other', amount: otherCats.reduce((s, c) => s + c.amount, 0) }] : []),
                                ].map(c => {
                                    const on = catFilter === c.key
                                    return (
                                        <button key={c.key} onClick={() => { setCatFilter(on ? null : c.key); setPicked([]) }}
                                            title={on ? 'Click to show all categories' : `Show only ${c.label} in Check each expense`}
                                            style={{
                                                display: 'flex', justifyContent: 'space-between', width: '100%', padding: '4px 8px', margin: '0 -8px', boxSizing: 'content-box',
                                                border: 'none', borderRadius: '6px', cursor: 'pointer', fontSize: '0.8125rem', color: on ? TEAL : 'inherit',
                                                background: on ? 'rgba(15,118,110,0.1)' : 'transparent', fontWeight: on ? 700 : 400, textAlign: 'left',
                                            }}>
                                            <span>{c.label}</span><span style={{ fontWeight: on ? 700 : 600 }}>{taka(c.amount)}</span>
                                        </button>
                                    )
                                })}
                            </>
                        )}
                    </div>

                    {/* Right column: Fund given, then Check each expense */}
                    <div style={{ display: 'flex', flexDirection: 'column', gap: '16px', minWidth: 0 }}>
                        {/* Fund given this month — its own section above Check each expense, collapsed by default */}
                        <div style={{ borderRadius: '16px', border: '1px solid rgba(15,118,110,0.22)', background: 'rgba(219, 28, 14, 0.17)' }}>
                            <button onClick={() => setShowFunds(v => !v)} aria-expanded={showFunds}
                                style={{ display: 'flex', alignItems: 'center', gap: '10px', width: '100%', padding: '12px 14px', border: 'none', background: 'transparent', cursor: 'pointer', color: 'inherit', textAlign: 'left' }}>
                                <span style={{ fontSize: '0.9375rem', fontWeight: 700 }}>Fund given to {firstName}</span>
                                <span style={{ fontSize: '0.75rem', color: 'var(--color-text-tertiary)' }}>
                                    {selected.funds.length} {selected.funds.length === 1 ? 'entry' : 'entries'}
                                </span>
                                <b style={{ marginLeft: 'auto', color: TEAL, fontSize: '0.875rem' }}>+{taka(selected.received)}</b>
                                <span style={{ fontSize: '0.75rem', fontWeight: 600, color: TEAL }}>{showFunds ? 'Hide' : 'Show'}</span>
                                <svg width="14" height="14" viewBox="0 0 20 20" fill={TEAL} style={{ transform: showFunds ? 'rotate(180deg)' : 'none', transition: 'transform 0.2s' }}>
                                    <path fillRule="evenodd" d="M5.293 7.293a1 1 0 011.414 0L10 10.586l3.293-3.293a1 1 0 111.414 1.414l-4 4a1 1 0 01-1.414 0l-4-4a1 1 0 010-1.414z" clipRule="evenodd" />
                                </svg>
                            </button>
                            {showFunds && (
                                <div style={{ padding: '2px 14px 12px', borderTop: '1px solid rgba(15,118,110,0.15)' }}>
                                    {selected.funds.length === 0 ? (
                                        <div style={{ fontSize: '0.8125rem', color: 'var(--color-text-tertiary)', paddingTop: '8px' }}>No fund given in {monthName(month)}.</div>
                                    ) : selected.funds.map(f => (
                                        <div key={f.id} style={{ display: 'flex', justifyContent: 'space-between', gap: '12px', fontSize: '0.8125rem', padding: '6px 0 0' }}>
                                            <span>{shortDay(f.day)}{f.note ? ` · ${f.note}` : ''}{f.allocated_by ? <span style={{ color: 'var(--color-text-tertiary)' }}> · by {f.allocated_by}</span> : null}</span>
                                            <b style={{ color: TEAL, whiteSpace: 'nowrap' }}>+{taka(f.amount)}</b>
                                        </div>
                                    ))}
                                </div>
                            )}
                        </div>

                    {/* Check each expense */}
                    <div className="card" style={{ padding: 0, overflow: 'hidden' }}>
                        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '12px', padding: '18px 20px', flexWrap: 'wrap' }}>
                            <div style={{ fontSize: '1.125rem', fontWeight: 700 }}>Check each expense</div>
                            <div style={{ display: 'flex', gap: '6px' }}>
                                {([['todo', 'To check'], ['checked', 'Checked'], ['queried', 'Queried']] as const).map(([k, label]) => (
                                    <button key={k} onClick={() => { setFilter(k); setPicked([]) }} className="btn btn-sm"
                                        style={{
                                            border: `1px solid ${filter === k ? TEAL : 'var(--color-border-light)'}`,
                                            background: filter === k ? 'rgba(15,118,110,0.06)' : 'transparent',
                                            color: filter === k ? TEAL : 'var(--color-text-secondary)', fontWeight: 600,
                                        }}>{label} <span style={{ opacity: 0.7 }}>{selected.expenses.filter(x => bucketOf(x) === k && matchesCat(x)).length}</span></button>
                                ))}
                            </div>
                        </div>
                        {catFilter && (
                            <div style={{ display: 'flex', alignItems: 'center', gap: '8px', margin: '-6px 20px 12px', fontSize: '0.75rem' }}>
                                <span style={{ color: 'var(--color-text-tertiary)' }}>Category:</span>
                                <span style={{ display: 'inline-flex', alignItems: 'center', gap: '6px', padding: '3px 6px 3px 10px', borderRadius: '999px', background: 'rgba(15,118,110,0.1)', color: TEAL, fontWeight: 700 }}>
                                    {catFilter === OTHER_GROUP ? 'Other' : catFilter}
                                    <button onClick={() => { setCatFilter(null); setPicked([]) }} title="Clear category filter"
                                        style={{ border: 'none', background: 'transparent', color: TEAL, cursor: 'pointer', padding: '0 2px', fontSize: '0.875rem', lineHeight: 1 }}>×</button>
                                </span>
                            </div>
                        )}
                        {!data.checksAvailable && (
                            <div style={{ margin: '0 20px 12px', padding: '8px 12px', borderRadius: '8px', fontSize: '0.75rem', background: 'rgba(234,179,8,0.12)', color: '#92400E' }}>
                                OK and Reject work. To save Ask notes, the database needs the latest migration (npx prisma migrate deploy).
                            </div>
                        )}
                        {data.isSuperAdmin && visiblePicked.length > 0 && (
                            <div style={{ display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap', margin: '0 20px 12px', padding: '10px 12px', borderRadius: '10px', background: 'rgba(15,118,110,0.06)', border: `1px solid rgba(15,118,110,0.25)` }}>
                                <span style={{ fontSize: '0.8125rem', fontWeight: 600 }}>
                                    {visiblePicked.length} selected · {taka(selectable.filter(x => visiblePicked.includes(x.id)).reduce((s, x) => s + x.amount, 0))}
                                </span>
                                <div style={{ marginLeft: 'auto', display: 'flex', gap: '6px' }}>
                                    <CheckBtn label="OK all" kind="ok" active={false} disabled={busy} onClick={() => runAction(visiblePicked, 'ok')} />
                                    <CheckBtn label="Ask all" kind="ask" active={false} disabled={busy || !data.checksAvailable} onClick={() => setAskFor({ ids: visiblePicked, note: '' })} />
                                    <CheckBtn label="Reject all" kind="reject" active={false} disabled={busy} onClick={() => runAction(visiblePicked, 'rejected')} />
                                    <button className="btn btn-ghost btn-sm" onClick={() => setPicked([])}>Clear</button>
                                </div>
                            </div>
                        )}
                        <div style={{ overflowX: 'auto' }}>
                            <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: '0.875rem', color: 'var(--color-text-primary)' }}>
                                <thead>
                                    <tr style={{ background: 'var(--color-bg-secondary)', textAlign: 'left' }}>
                                        {data.isSuperAdmin && (
                                            <th style={{ padding: '10px 0 10px 14px', width: '28px' }}>
                                                {selectable.length > 0 && (
                                                    <input type="checkbox" checked={allPicked} title="Select all"
                                                        onChange={() => setPicked(allPicked ? [] : selectable.map(x => x.id))} style={{ accentColor: TEAL, cursor: 'pointer' }} />
                                                )}
                                            </th>
                                        )}
                                        {['#', 'Date', 'What', 'Method', 'Amount', filter === 'checked' ? 'Approved on' : 'Your check'].map(h => (
                                            <th key={h} style={{ padding: '10px 12px', fontSize: '0.6875rem', fontWeight: 700, letterSpacing: '0.04em', textTransform: 'uppercase', color: 'var(--color-text-tertiary)', textAlign: h === 'Amount' || h === 'Your check' || h === 'Approved on' ? 'right' : 'left', whiteSpace: 'nowrap' }}>{h}</th>
                                        ))}
                                    </tr>
                                </thead>
                                <tbody>
                                    {filtered.length === 0 ? (
                                        <tr><td colSpan={data.isSuperAdmin ? 7 : 6} style={{ padding: '28px', textAlign: 'center', color: 'var(--color-text-tertiary)' }}>
                                            {filter === 'todo' ? 'Nothing left to check.' : filter === 'checked' ? 'No checked entries yet.' : 'No queried entries.'}
                                        </td></tr>
                                    ) : filtered.map((x, i) => (
                                        <tr key={x.id} style={{ borderTop: '1px solid var(--color-border-light)', background: picked.includes(x.id) ? 'rgba(15,118,110,0.04)' : undefined }}>
                                            {data.isSuperAdmin && (
                                                <td style={{ padding: '14px 0 14px 14px' }}>
                                                    {!isDone(x) && (
                                                        <input type="checkbox" checked={picked.includes(x.id)} onChange={() => togglePick(x.id)} style={{ accentColor: TEAL, cursor: 'pointer' }} />
                                                    )}
                                                </td>
                                            )}
                                            <td style={{ padding: '14px 12px', color: 'var(--color-text-tertiary)', fontWeight: 600 }}>{i + 1}</td>
                                            <td style={{ padding: '14px 12px', whiteSpace: 'nowrap', fontWeight: 500 }}>{shortDay(x.day)}</td>
                                            <td style={{ padding: '14px 12px', maxWidth: '280px' }}>
                                                <div style={{ fontWeight: 700, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }} title={x.description || ''}>{x.description || '—'}</div>
                                                <div style={{ fontSize: '0.75rem', color: 'var(--color-text-tertiary)', marginTop: '2px', display: 'flex', alignItems: 'center', gap: '6px' }}>
                                                    {x.category || 'Uncategorized'}
                                                    <span style={{
                                                        fontSize: '0.625rem', fontWeight: 700, padding: '1px 6px', borderRadius: '999px',
                                                        background: x.status === 'paid' ? 'rgba(15,118,110,0.1)' : x.status === 'rejected' ? 'rgba(220,38,38,0.1)' : 'rgba(245,158,11,0.15)',
                                                        color: x.status === 'paid' ? TEAL : x.status === 'rejected' ? RED : '#92400E',
                                                    }}>{x.status === 'paid' ? 'Approved' : x.status === 'rejected' ? 'Rejected' : 'Pending'}</span>
                                                </div>
                                                {x.owner_check_note && <div style={{ fontSize: '0.6875rem', color: '#92400E', marginTop: '2px', whiteSpace: 'normal' }}>{x.owner_check === 'rejected' ? 'Reason' : 'Note'}: {x.owner_check_note}</div>}
                                            </td>
                                            <td style={{ padding: '14px 12px', fontSize: '0.8125rem', fontWeight: 500, color: 'var(--color-text-secondary)', width: '160px', maxWidth: '160px' }}>
                                                {/* Same text as the Expenses list's Method column, wrapped to at most 3 lines */}
                                                {(() => {
                                                    const method = x.payment_method ? (x.invoice_id ? `${x.payment_method} (${x.invoice_id})` : x.payment_method) : '-'
                                                    return (
                                                        <div title={method} style={{ whiteSpace: 'normal', wordBreak: 'break-word', lineHeight: 1.35, display: '-webkit-box', WebkitLineClamp: 3, WebkitBoxOrient: 'vertical', overflow: 'hidden' }}>
                                                            {method}
                                                        </div>
                                                    )
                                                })()}
                                            </td>
                                            <td style={{ padding: '14px 12px', textAlign: 'right', fontWeight: 800, fontSize: '0.9375rem', whiteSpace: 'nowrap', color: '#DC2626' }}>{taka(x.amount)}</td>
                                            <td style={{ padding: '10px 12px', whiteSpace: 'nowrap', textAlign: 'right' }}>
                                                {/* Once approved or rejected the row is final — just show the result, no actions. */}
                                                {isDone(x) ? (
                                                    <div style={{ fontSize: '0.8125rem', lineHeight: 1.35 }}>
                                                        <div style={{ fontWeight: 700, color: x.status === 'rejected' ? '#DC2626' : '#15803D' }}>
                                                            {x.status === 'rejected' ? 'Rejected ' : ''}{x.approved_at ? formatStamp(x.approved_at) : '—'}
                                                        </div>
                                                        {x.approver_name && <div style={{ color: 'var(--color-text-tertiary)', fontSize: '0.6875rem' }}>by {x.approver_name}</div>}
                                                    </div>
                                                ) : data.isSuperAdmin ? (
                                                    <div style={{ display: 'flex', gap: '4px', justifyContent: 'flex-end', opacity: busy ? 0.6 : 1 }}>
                                                        <RowAction kind="ok" title="Approve" active={false} disabled={busy} onClick={() => runAction([x.id], 'ok')} />
                                                        <RowAction kind="ask" title={data.checksAvailable ? 'Ask — add a note' : 'Ask needs the latest database migration'} active={x.owner_check === 'ask'} disabled={busy || !data.checksAvailable} onClick={() => setAskFor({ ids: [x.id], note: x.owner_check === 'ask' ? x.owner_check_note || '' : '' })} />
                                                        <RowAction kind="reject" title="Reject" active={false} disabled={busy} onClick={() => runAction([x.id], 'rejected')} />
                                                    </div>
                                                ) : x.status === 'pending' && (onEditExpense || onDeleteExpense) ? (
                                                    <div style={{ display: 'flex', gap: '4px', justifyContent: 'flex-end', alignItems: 'center' }}>
                                                        {x.owner_check === 'ask' && <span style={{ fontSize: '0.6875rem', fontWeight: 700, color: '#92400E', marginRight: '4px' }}>Asked</span>}
                                                        {onEditExpense && (
                                                            <button className="btn btn-ghost btn-sm" onClick={() => onEditExpense(x)} style={{ padding: '4px' }} title="Edit">
                                                                <svg width="14" height="14" viewBox="0 0 20 20" fill="currentColor"><path d="M13.586 3.586a2 2 0 112.828 2.828l-.793.793-2.828-2.828.793-.793zM11.379 5.793L3 14.172V17h2.828l8.38-8.379-2.83-2.828z" /></svg>
                                                            </button>
                                                        )}
                                                        {onDeleteExpense && (
                                                            <button className="btn btn-ghost btn-sm" onClick={() => onDeleteExpense(x.id)} style={{ padding: '4px', color: '#DC2626' }} title="Delete">
                                                                <svg width="14" height="14" viewBox="0 0 20 20" fill="currentColor"><path fillRule="evenodd" d="M9 2a1 1 0 00-.894.553L7.382 4H4a1 1 0 000 2v10a2 2 0 002 2h8a2 2 0 002-2V6a1 1 0 100-2h-3.382l-.724-1.447A1 1 0 0011 2H9zM7 8a1 1 0 012 0v6a1 1 0 11-2 0V8zm5-1a1 1 0 00-1 1v6a1 1 0 102 0V8a1 1 0 00-1-1z" clipRule="evenodd" /></svg>
                                                            </button>
                                                        )}
                                                    </div>
                                                ) : (
                                                    <span style={{ fontSize: '0.8125rem', fontWeight: 700, color: x.owner_check === 'ask' ? '#92400E' : x.status === 'paid' ? TEAL : x.status === 'rejected' ? RED : 'var(--color-text-tertiary)' }}>
                                                        {x.owner_check === 'ask' ? 'Asked' : x.status === 'paid' ? 'Approved' : x.status === 'rejected' ? 'Rejected' : 'Waiting'}
                                                    </span>
                                                )}
                                            </td>
                                        </tr>
                                    ))}
                                </tbody>
                            </table>
                        </div>

                    </div>
                    </div>
                </div>
            )}

            <style>{`@media (max-width: 900px) { .manager-funds-grid { grid-template-columns: 1fr !important; } }`}</style>
            {giveFundModal}
            <AnimatePresence>
                {askFor && (
                    <motion.div className="modal-overlay" initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }} onClick={() => setAskFor(null)}
                        style={{ position: 'fixed', inset: 0, background: 'rgba(0,0,0,0.4)', display: 'flex', alignItems: 'center', justifyContent: 'center', zIndex: 1000, padding: '20px' }}>
                        <motion.div className="card" initial={{ opacity: 0, scale: 0.96, y: 16 }} animate={{ opacity: 1, scale: 1, y: 0 }} exit={{ opacity: 0, scale: 0.96, y: 16 }}
                            onClick={e => e.stopPropagation()} style={{ maxWidth: '440px', width: '100%', padding: '20px' }}>
                            <h3 style={{ fontSize: '1rem', fontWeight: 700, marginBottom: '6px' }}>Ask {firstName}</h3>
                            <p style={{ fontSize: '0.8125rem', color: 'var(--color-text-tertiary)', margin: '0 0 12px' }}>
                                {askFor.ids.length === 1 ? 'Add a note on this expense.' : `This note is added to ${askFor.ids.length} expenses.`} It moves to “Queried” until you press OK or Reject.
                            </p>
                            <textarea className="form-input" rows={4} autoFocus value={askFor.note} onChange={e => setAskFor({ ...askFor, note: e.target.value })}
                                placeholder="e.g. Please add the receipt photo / Why was this paid in cash?" style={{ resize: 'vertical', width: '100%' }} />
                            <div style={{ display: 'flex', justifyContent: 'flex-end', gap: '8px', marginTop: '14px' }}>
                                <button className="btn btn-secondary btn-sm" onClick={() => setAskFor(null)}>Cancel</button>
                                <button className="btn btn-sm" style={{ background: '#F59E0B', color: '#fff', border: 'none' }} disabled={busy || !askFor.note.trim()}
                                    onClick={() => runAction(askFor.ids, 'ask', askFor.note.trim())}>
                                    {busy ? 'Saving...' : 'Send note'}
                                </button>
                            </div>
                        </motion.div>
                    </motion.div>
                )}
            </AnimatePresence>
        </motion.div>
    )
}

function Row({ label, value, color, hint, big, small }: { label: React.ReactNode; value: React.ReactNode; color?: string; hint?: string; big?: boolean; small?: boolean }) {
    return (
        <div title={hint} style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'baseline', padding: small ? '3px 0' : '6px 0', fontSize: big ? '1.0625rem' : small ? '0.8125rem' : '0.9375rem', color }}>
            <span>{label}</span>
            <span style={{ fontWeight: small ? 600 : 700 }}>{value}</span>
        </div>
    )
}

function CheckBtn({ label, active, kind, disabled, onClick }: { label: string; active: boolean; kind: 'ok' | 'ask' | 'reject'; disabled: boolean; onClick: () => void }) {
    const palette = {
        ok: { bg: TEAL, fg: '#fff', border: TEAL },
        ask: { bg: '#F59E0B', fg: '#fff', border: '#F59E0B' },
        reject: { bg: RED, fg: '#fff', border: RED },
    }[kind]
    const idle = kind === 'ok'
        ? { bg: 'rgba(15,118,110,0.85)', fg: '#fff', border: TEAL }
        : kind === 'reject'
            ? { bg: 'transparent', fg: RED, border: 'rgba(185,28,28,0.35)' }
            : { bg: 'transparent', fg: 'var(--color-text-secondary)', border: 'var(--color-border-light)' }
    const s = active ? palette : idle
    return (
        <button onClick={onClick} disabled={disabled}
            style={{
                padding: '7px 12px', borderRadius: '8px', fontSize: '0.75rem', fontWeight: 700, cursor: disabled ? 'default' : 'pointer',
                background: s.bg, color: s.fg, border: `1px solid ${s.border}`, boxShadow: active ? '0 0 0 2px rgba(0,0,0,0.06)' : 'none',
            }}>
            {active ? `${label} ✓` : label}
        </button>
    )
}

// Icon-only row action, same look as the Expenses list's Actions column (ghost button + icon).
function RowAction({ kind, title, active, disabled, onClick }: { kind: 'ok' | 'ask' | 'reject'; title: string; active: boolean; disabled: boolean; onClick: () => void }) {
    const color = kind === 'ok' ? '#10B981' : kind === 'ask' ? '#F59E0B' : '#DC2626'
    const tint = kind === 'ok' ? 'rgba(16,185,129,0.14)' : kind === 'ask' ? 'rgba(245,158,11,0.16)' : 'rgba(220,38,38,0.12)'
    return (
        <button className="btn btn-ghost btn-sm" onClick={onClick} disabled={disabled} title={title} aria-label={title}
            style={{ padding: '4px', color, background: active ? tint : undefined, borderRadius: '6px', opacity: disabled && !active ? 0.45 : 1, cursor: disabled ? 'default' : 'pointer' }}>
            {kind === 'ok' && (
                <svg width="14" height="14" viewBox="0 0 20 20" fill="currentColor"><path fillRule="evenodd" d="M16.707 5.293a1 1 0 010 1.414l-8 8a1 1 0 01-1.414 0l-4-4a1 1 0 011.414-1.414L8 12.586l7.293-7.293a1 1 0 011.414 0z" clipRule="evenodd" /></svg>
            )}
            {kind === 'ask' && (
                <svg width="14" height="14" viewBox="0 0 20 20" fill="currentColor"><path fillRule="evenodd" d="M18 10c0 3.866-3.582 7-8 7a8.84 8.84 0 01-4.083-.98L2 17l1.338-3.123C2.493 12.767 2 11.434 2 10c0-3.866 3.582-7 8-7s8 3.134 8 7zM7 9H5v2h2V9zm8 0h-2v2h2V9zM9 9h2v2H9V9z" clipRule="evenodd" /></svg>
            )}
            {kind === 'reject' && (
                <svg width="14" height="14" viewBox="0 0 20 20" fill="currentColor"><path fillRule="evenodd" d="M4.293 4.293a1 1 0 011.414 0L10 8.586l4.293-4.293a1 1 0 111.414 1.414L11.414 10l4.293 4.293a1 1 0 01-1.414 1.414L10 11.414l-4.293 4.293a1 1 0 01-1.414-1.414L8.586 10 4.293 5.707a1 1 0 010-1.414z" clipRule="evenodd" /></svg>
            )}
        </button>
    )
}
