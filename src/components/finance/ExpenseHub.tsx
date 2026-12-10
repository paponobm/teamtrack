'use client'

import React, { useEffect, useMemo, useState } from 'react'
import Link from 'next/link'
import { motion } from 'framer-motion'
import LoadingSpinner from '@/components/finance/LoadingSpinner'

// Expense Hub overview — read-only view of APPROVED expenses for one month, grouped into the
// cost groups from Settings → Expense Categories and compared with the month before.

interface Group { id: string; name: string; kind: 'business' | 'family' | 'advance'; color: string; cur: number; prev: number }
interface Cat { name: string; group_id: string; cur: number; prev: number; count: number; budget: number | null }
interface Exp {
    id: string; day: string; category: string; group_id: string; description: string | null; amount: number
    invoice_id: string | null; spent_by: string; spent_by_id: string | null; person_id?: string | null; person_name?: string | null; source: string; method: string | null
    auto: boolean; approved_at: string | null; approver: string | null
}
interface HubData {
    month: string; prevMonth: string; configurable: boolean
    totals: { all: { cur: number; prev: number }; business: { cur: number; prev: number } }
    groups: Group[]; categories: Cat[]
    changes: { name: string; prev: number; cur: number; delta: number }[]
    overBudget: { name: string; cur: number; budget: number }[]
    expenses: Exp[]
    pendingReview: { count: number; amount: number }
}

const tk = (n: number) => `${n < 0 ? '−' : ''}৳${Math.abs(Math.round(n)).toLocaleString('en-IN')}`
const signed = (n: number) => `${n > 0 ? '+' : n < 0 ? '−' : ''}৳${Math.abs(Math.round(n)).toLocaleString('en-IN')}`
const pad = (n: number) => String(n).padStart(2, '0')
const thisMonth = () => { const d = new Date(); return `${d.getFullYear()}-${pad(d.getMonth() + 1)}` }
const shift = (m: string, by: number) => { const [y, mo] = m.split('-').map(Number); const d = new Date(y, mo - 1 + by, 1); return `${d.getFullYear()}-${pad(d.getMonth() + 1)}` }
const label = (m: string, style: 'long' | 'short' = 'short') => new Date(`${m}-01T00:00:00`).toLocaleDateString('en-US', { month: style, year: 'numeric' })
const shortMon = (m: string) => new Date(`${m}-01T00:00:00`).toLocaleDateString('en-US', { month: 'short' })
const day = (d: string) => new Date(`${d}T00:00:00`).toLocaleDateString('en-US', { month: 'short', day: 'numeric' })

const ORANGE = '#C2410C'

/** Spending change pill — up is red (more money out), down is green. */
function Change({ cur, prev, onDark }: { cur: number; prev: number; onDark?: boolean }) {
    const pct = prev > 0 ? ((cur - prev) / prev) * 100 : null
    const up = cur > prev, flat = cur === prev
    const color = flat ? 'var(--color-text-tertiary)' : up ? '#B91C1C' : '#047857'
    const bg = onDark ? '#FFFFFF' : flat ? 'var(--color-bg-secondary)' : up ? 'rgba(220,38,38,0.1)' : 'rgba(16,185,129,0.12)'
    return (
        <span style={{ display: 'inline-flex', alignItems: 'center', gap: '3px', padding: '2px 7px', borderRadius: '6px', fontSize: '0.75rem', fontWeight: 700, color, background: bg, whiteSpace: 'nowrap' }}>
            {flat ? '→' : up ? '↑' : '↓'} {pct === null ? (flat ? '0%' : 'new') : `${Math.abs(pct).toFixed(1)}%`}
        </span>
    )
}

interface Props {
    /** Bumped by the page after an expense is saved / deleted, so the hub reloads. */
    refreshKey?: number
}

export default function ExpenseHub({ refreshKey = 0 }: Props) {
    const [month, setMonth] = useState(thisMonth)
    const [data, setData] = useState<HubData | null>(null)
    const [loading, setLoading] = useState(true)
    const [groupFilter, setGroupFilter] = useState<string | null>(null)
    const [catFilter, setCatFilter] = useState<string | null>(null)
    const [search, setSearch] = useState('')
    const [person, setPerson] = useState('')
    // "Where business money goes" cards — hidden until opened.
    const [showGroups, setShowGroups] = useState(false)
    // Which month the shown data belongs to — differs from `month` while a new month loads.
    const [loadedMonth, setLoadedMonth] = useState<string | null>(null)

    useEffect(() => {
        let cancelled = false
        fetch(`/api/finance/expense-hub?month=${month}`)
            .then(r => (r.ok ? r.json() : null))
            .then(d => { if (!cancelled && d) setData(d) })
            .catch(() => { /* ignore */ })
            .finally(() => { if (!cancelled) { setLoading(false); setLoadedMonth(month) } })
        return () => { cancelled = true }
    }, [month, refreshKey])

    // Live: B2B POs paid in the sourcing app (and approvals made elsewhere) arrive on the server
    // at any moment — re-read quietly every 15s while this tab is visible, and right away when
    // the person comes back to the tab. No spinner, filters and search stay as they are.
    useEffect(() => {
        let cancelled = false
        const refresh = () => {
            if (document.visibilityState !== 'visible') return
            fetch(`/api/finance/expense-hub?month=${month}`)
                .then(r => (r.ok ? r.json() : null))
                .then(d => { if (!cancelled && d) setData(d) })
                .catch(() => { /* try again next tick */ })
        }
        const timer = setInterval(refresh, 15_000)
        document.addEventListener('visibilitychange', refresh)
        window.addEventListener('focus', refresh)
        return () => {
            cancelled = true
            clearInterval(timer)
            document.removeEventListener('visibilitychange', refresh)
            window.removeEventListener('focus', refresh)
        }
    }, [month])

    const pickMonth = (m: string) => { setMonth(m); setGroupFilter(null); setCatFilter(null) }

    const groupById = useMemo(() => Object.fromEntries((data?.groups ?? []).map(g => [g.id, g])), [data])
    const shown = useMemo(() => {
        if (!data) return []
        const q = search.trim().toLowerCase()
        return data.expenses.filter(e =>
            (!groupFilter || e.group_id === groupFilter) &&
            (!catFilter || e.category === catFilter) &&
            (!person || e.spent_by === person) &&
            (!q || [e.description, e.category, e.invoice_id, e.method, e.spent_by].some(v => (v || '').toLowerCase().includes(q))))
    }, [data, groupFilter, catFilter, person, search])

    if (loading && !data) return <LoadingSpinner label="Loading expenses…" />
    const switching = loadedMonth !== null && loadedMonth !== month
    if (!data) return <div className="card" style={{ padding: '40px', textAlign: 'center', color: 'var(--color-text-tertiary)' }}>Could not load the Expense Hub.</div>

    const prevShort = shortMon(data.prevMonth)
    const business = data.groups.filter(g => g.kind === 'business')
    const others = data.groups.filter(g => g.kind !== 'business')
    const bizTotal = data.totals.business.cur
    const people = [...new Set(data.expenses.map(e => e.spent_by))].sort()
    const topSpender = (() => {
        const by: Record<string, number> = {}
        shown.forEach(e => { by[e.spent_by] = (by[e.spent_by] || 0) + e.amount })
        return Object.entries(by).sort((a, b) => b[1] - a[1])[0]?.[0] ?? '—'
    })()
    const catsToShow = data.categories.filter(c => (!groupFilter || c.group_id === groupFilter) && (c.cur > 0 || c.prev > 0))
    const isThis = month === thisMonth(), isLast = month === shift(thisMonth(), -1)

    const chip = (on: boolean): React.CSSProperties => ({
        padding: '9px 14px', borderRadius: '999px', fontSize: '0.8125rem', fontWeight: 700, cursor: 'pointer',
        border: `1px solid ${on ? ORANGE : 'var(--color-border-light)'}`, background: on ? 'rgba(194,65,12,0.08)' : 'var(--color-bg-primary, #fff)',
        color: on ? ORANGE : 'var(--color-text-primary)',
    })
    const card: React.CSSProperties = { background: 'var(--color-bg-primary, #fff)', border: '1px solid var(--color-border-light)', borderRadius: '16px' }

    return (
        <motion.div initial={{ opacity: 0, y: 8 }} animate={{ opacity: 1, y: 0 }} style={{ display: 'flex', flexDirection: 'column', gap: '20px' }}>
            {/* Month filter */}
            <div style={{ display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap' }}>
                <button style={chip(isThis)} onClick={() => pickMonth(thisMonth())}>This Month · {label(thisMonth())}</button>
                <button style={chip(isLast)} onClick={() => pickMonth(shift(thisMonth(), -1))}>Last Month · {label(shift(thisMonth(), -1))}</button>
                <div style={{ display: 'flex', alignItems: 'center', gap: '4px', marginLeft: '4px' }}>
                    <button className="btn btn-secondary btn-sm" onClick={() => pickMonth(shift(month, -1))} aria-label="Previous month">‹</button>
                    <span style={{ minWidth: '120px', textAlign: 'center', fontWeight: 700, fontSize: '0.875rem', color: !isThis && !isLast ? ORANGE : 'var(--color-text-secondary)' }}>{label(month, 'long')}</span>
                    <button className="btn btn-secondary btn-sm" onClick={() => pickMonth(shift(month, 1))} disabled={isThis} aria-label="Next month">›</button>
                </div>
                {switching && <LoadingSpinner inline label="Loading month" />}
            </div>

            {/* Read-only note */}
            <div style={{ ...card, borderRadius: '12px', padding: '12px 16px', display: 'flex', alignItems: 'center', gap: '10px', fontSize: '0.875rem', color: 'var(--color-text-secondary)' }}>
                <svg width="16" height="16" viewBox="0 0 20 20" fill="currentColor" aria-hidden="true"><path fillRule="evenodd" d="M5 9V7a5 5 0 0110 0v2a2 2 0 012 2v5a2 2 0 01-2 2H5a2 2 0 01-2-2v-5a2 2 0 012-2zm8-2v2H7V7a3 3 0 016 0z" clipRule="evenodd" /></svg>
                Read-only. Staff add expenses in their own Manager Funds panel; only what you approve there appears here.
                {!data.configurable && <b style={{ color: '#92400E' }}> Using default groups — run the latest database migration to edit them in Settings.</b>}
            </div>

            {/* Budget warning */}
            {data.overBudget.length > 0 && (
                <div style={{ borderRadius: '12px', padding: '14px 16px', display: 'flex', alignItems: 'center', gap: '12px', flexWrap: 'wrap', background: 'rgba(220,38,38,0.06)', border: '1px solid rgba(220,38,38,0.3)' }}>
                    <div style={{ flex: 1, minWidth: '240px' }}>
                        <div style={{ fontWeight: 700, color: '#991B1B' }}>Budget reached in {data.overBudget.length} {data.overBudget.length === 1 ? 'category' : 'categories'}</div>
                        <div style={{ fontSize: '0.8125rem', color: '#991B1B', marginTop: '2px' }}>
                            {data.overBudget.map(o => `${o.name} (${tk(o.cur)} of ${tk(o.budget)})`).join(', ')}
                        </div>
                    </div>
                    <Link href="/settings/expense-categories" className="btn btn-sm" style={{ background: '#B91C1C', color: '#fff', border: 'none' }}>Raise budgets</Link>
                </div>
            )}

            {/* Summary cards */}
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(220px, 1fr))', gap: '14px' }}>
                <div style={{ borderRadius: '16px', padding: '20px', background: '#0F172A', color: '#fff', border: '2px solid #2563EB' }}>
                    <div style={{ fontSize: '0.8125rem', fontWeight: 600, opacity: 0.85 }}>Total money out</div>
                    <div style={{ fontSize: '1.75rem', fontWeight: 800, margin: '4px 0 8px' }}>{tk(data.totals.all.cur)}</div>
                    <div style={{ display: 'flex', gap: '8px', alignItems: 'center', fontSize: '0.75rem', flexWrap: 'wrap' }}>
                        <Change cur={data.totals.all.cur} prev={data.totals.all.prev} onDark />
                        <span style={{ opacity: 0.8 }}>{prevShort} {tk(data.totals.all.prev)} · {signed(data.totals.all.cur - data.totals.all.prev)}</span>
                    </div>
                </div>
                <div style={{ borderRadius: '16px', padding: '20px', background: ORANGE, color: '#fff' }}>
                    <div style={{ fontSize: '0.8125rem', fontWeight: 600, opacity: 0.9 }}>Business expense</div>
                    <div style={{ fontSize: '1.75rem', fontWeight: 800, margin: '4px 0 8px' }}>{tk(bizTotal)}</div>
                    <div style={{ display: 'flex', gap: '8px', alignItems: 'center', fontSize: '0.75rem', flexWrap: 'wrap' }}>
                        <Change cur={bizTotal} prev={data.totals.business.prev} onDark />
                        <span style={{ opacity: 0.85 }}>{prevShort} {tk(data.totals.business.prev)} · {signed(bizTotal - data.totals.business.prev)}</span>
                    </div>
                    <div style={{ fontSize: '0.75rem', opacity: 0.85, marginTop: '8px' }}>goes to Profit &amp; Loss</div>
                </div>
                {others.map(g => (
                    <button key={g.id} onClick={() => { setGroupFilter(groupFilter === g.id ? null : g.id); setCatFilter(null) }}
                        style={{ ...card, padding: '20px', textAlign: 'left', cursor: 'pointer', color: 'inherit', outline: groupFilter === g.id ? `2px solid ${g.color}` : 'none' }}>
                        <div style={{ fontSize: '0.8125rem', fontWeight: 600, color: 'var(--color-text-secondary)' }}>{g.name}</div>
                        <div style={{ fontSize: '1.75rem', fontWeight: 800, margin: '4px 0 8px' }}>{tk(g.cur)}</div>
                        <div style={{ display: 'flex', gap: '8px', alignItems: 'center', fontSize: '0.75rem', flexWrap: 'wrap', color: 'var(--color-text-tertiary)' }}>
                            <Change cur={g.cur} prev={g.prev} />
                            <span>{prevShort} {tk(g.prev)} · {signed(g.cur - g.prev)}</span>
                        </div>
                        <div style={{ fontSize: '0.75rem', color: 'var(--color-text-tertiary)', marginTop: '8px' }}>
                            {g.kind === 'family' ? 'owner drawing · not a business cost' : 'to recover from salary'}
                        </div>
                    </button>
                ))}
            </div>

            {/* Where business money goes */}
            <section style={{ ...card, padding: '20px' }}>
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'baseline', gap: '12px', flexWrap: 'wrap' }}>
                    <h2 style={{ margin: 0, fontSize: '1.125rem', fontWeight: 700 }}>Where business money goes · {business.length} cost groups</h2>
                    <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
                        {showGroups && (
                            <span style={{ fontSize: '0.75rem', color: 'var(--color-text-tertiary)' }}>
                                {groupFilter ? <button className="btn btn-ghost btn-sm" onClick={() => { setGroupFilter(null); setCatFilter(null) }}>Show all groups</button> : 'Click a group to see only its categories'}
                            </span>
                        )}
                        <button className="btn btn-secondary btn-sm" onClick={() => setShowGroups(v => !v)} aria-expanded={showGroups}
                            title={showGroups ? 'Hide the cost group details' : 'Show the cost group details'} style={{ display: 'inline-flex', alignItems: 'center', gap: '6px' }}>
                            {showGroups ? (
                                <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M4 14h6v6M20 10h-6V4M14 10l7-7M3 21l7-7" /></svg>
                            ) : (
                                <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M15 3h6v6M9 21H3v-6M21 3l-7 7M3 21l7-7" /></svg>
                            )}
                            {showGroups ? 'Minimize' : 'Maximize'}
                        </button>
                    </div>
                </div>
                <div style={{ display: 'flex', height: '14px', borderRadius: '99px', overflow: 'hidden', margin: showGroups ? '14px 0 16px' : '14px 0 0', background: 'var(--color-bg-secondary)' }}>
                    {bizTotal > 0 && business.filter(g => g.cur > 0).map(g => (
                        <div key={g.id} title={`${g.name} · ${tk(g.cur)}`} style={{ width: `${(g.cur / bizTotal) * 100}%`, background: g.color }} />
                    ))}
                </div>
                {showGroups && <div style={{ display: 'grid', gridTemplateColumns: 'repeat(5, minmax(0, 1fr))', gap: '10px' }} className="expense-hub-groups">
                    {business.map(g => {
                        const on = groupFilter === g.id
                        return (
                            <button key={g.id} onClick={() => { setGroupFilter(on ? null : g.id); setCatFilter(null) }}
                                style={{ textAlign: 'left', padding: '14px', borderRadius: '12px', cursor: 'pointer', color: 'inherit',
                                    border: `${on ? 2 : 1}px solid ${on ? g.color : 'var(--color-border-light)'}`, background: on ? `${g.color}12` : 'transparent' }}>
                                <div style={{ display: 'flex', alignItems: 'center', gap: '8px', fontSize: '0.8125rem', fontWeight: 700 }}>
                                    <span style={{ width: 10, height: 10, borderRadius: 3, background: g.color, flexShrink: 0 }} />{g.name}
                                </div>
                                <div style={{ fontSize: '1.375rem', fontWeight: 800, margin: '4px 0 6px' }}>{tk(g.cur)}</div>
                                <div style={{ display: 'flex', gap: '6px', alignItems: 'center', fontSize: '0.75rem', color: 'var(--color-text-tertiary)', flexWrap: 'wrap' }}>
                                    <Change cur={g.cur} prev={g.prev} /><span>{prevShort} {tk(g.prev)} · {signed(g.cur - g.prev)}</span>
                                </div>
                                <div style={{ fontSize: '0.75rem', color: 'var(--color-text-tertiary)', marginTop: '6px' }}>
                                    {bizTotal > 0 ? ((g.cur / bizTotal) * 100).toFixed(1) : '0'}% of business cost
                                </div>
                            </button>
                        )
                    })}
                </div>}
            </section>

            {/* Biggest changes */}
            {data.changes.length > 0 && (
                <section style={{ ...card, padding: '20px' }}>
                    <h2 style={{ margin: '0 0 12px', fontSize: '1.125rem', fontWeight: 700 }}>Biggest changes vs {prevShort}</h2>
                    <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(220px, 1fr))', gap: '10px' }}>
                        {data.changes.map(c => (
                            <button key={c.name} onClick={() => { setCatFilter(c.name); setGroupFilter(null) }}
                                style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '8px', padding: '12px 14px', borderRadius: '12px', border: '1px solid var(--color-border-light)', background: 'transparent', cursor: 'pointer', color: 'inherit', textAlign: 'left' }}>
                                <div style={{ minWidth: 0 }}>
                                    <div style={{ fontWeight: 700, fontSize: '0.875rem' }}>{c.name}</div>
                                    <div style={{ fontSize: '0.75rem', color: 'var(--color-text-tertiary)' }}>{prevShort} {tk(c.prev)} → {tk(c.cur)}</div>
                                </div>
                                <span style={{ padding: '3px 8px', borderRadius: '8px', fontSize: '0.75rem', fontWeight: 700, whiteSpace: 'nowrap',
                                    color: c.delta > 0 ? '#B91C1C' : '#047857', background: c.delta > 0 ? 'rgba(220,38,38,0.1)' : 'rgba(16,185,129,0.12)' }}>
                                    {c.delta > 0 ? '↑' : '↓'} {signed(c.delta)}
                                </span>
                            </button>
                        ))}
                    </div>
                </section>
            )}

            <div style={{ display: 'grid', gridTemplateColumns: 'minmax(300px, 1fr) minmax(0, 2fr)', gap: '20px', alignItems: 'start' }} className="expense-hub-grid">
                {/* Categories & budget */}
                <section style={{ ...card, padding: '18px' }}>
                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'baseline', marginBottom: '12px' }}>
                        <h2 style={{ margin: 0, fontSize: '1.125rem', fontWeight: 700 }}>Categories &amp; budget</h2>
                        <span style={{ fontSize: '0.75rem', color: 'var(--color-text-tertiary)' }}>Click to filter</span>
                    </div>
                    <button onClick={() => { setCatFilter(null); setGroupFilter(null) }}
                        style={{ display: 'flex', justifyContent: 'space-between', width: '100%', padding: '12px 14px', borderRadius: '10px', border: 'none', cursor: 'pointer', fontWeight: 700, fontSize: '0.9375rem',
                            background: !catFilter && !groupFilter ? '#0F172A' : 'var(--color-bg-secondary)', color: !catFilter && !groupFilter ? '#fff' : 'var(--color-text-primary)' }}>
                        <span>All categories</span><span>{tk(data.totals.all.cur)}</span>
                    </button>
                    {data.groups.filter(g => catsToShow.some(c => c.group_id === g.id)).map(g => (
                        <div key={g.id}>
                            <div style={{ fontSize: '0.6875rem', fontWeight: 700, letterSpacing: '0.06em', textTransform: 'uppercase', color: 'var(--color-text-tertiary)', margin: '16px 2px 8px' }}>{g.name}</div>
                            <div style={{ display: 'flex', flexDirection: 'column', gap: '8px' }}>
                                {catsToShow.filter(c => c.group_id === g.id).map(c => {
                                    const on = catFilter === c.name
                                    const pct = c.budget ? (c.cur / c.budget) * 100 : null
                                    const barColor = pct === null ? g.color : pct >= 100 ? '#B91C1C' : pct >= 90 ? '#EA580C' : '#1D4ED8'
                                    return (
                                        <button key={c.name} onClick={() => setCatFilter(on ? null : c.name)}
                                            style={{ textAlign: 'left', padding: '12px', borderRadius: '10px', cursor: 'pointer', color: 'inherit', background: on ? `${g.color}10` : 'transparent',
                                                border: `${on ? 2 : 1}px solid ${on ? g.color : 'var(--color-border-light)'}` }}>
                                            <div style={{ display: 'flex', justifyContent: 'space-between', gap: '8px', fontWeight: 800, fontSize: '0.9375rem', color: 'var(--color-text-primary)' }}>
                                                <span>{c.name}</span><span>{tk(c.cur)}</span>
                                            </div>
                                            <div style={{ height: 8, borderRadius: 99, background: 'var(--color-bg-secondary)', margin: '8px 0', overflow: 'hidden' }}>
                                                <div style={{ height: '100%', borderRadius: 99, background: barColor,
                                                    width: `${Math.min(100, pct ?? (g.cur > 0 ? (c.cur / g.cur) * 100 : 0))}%` }} />
                                            </div>
                                            <div style={{ display: 'flex', justifyContent: 'space-between', gap: '6px', flexWrap: 'wrap', fontSize: '0.8125rem', color: 'var(--color-text-secondary)' }}>
                                                <span>{c.budget ? `budget ${tk(c.budget)} · ` : ''}{c.count} {c.count === 1 ? 'entry' : 'entries'}</span>
                                                {pct !== null && (
                                                    <span style={{ fontWeight: 800, padding: '1px 7px', borderRadius: '6px', fontSize: '0.75rem',
                                                        color: pct >= 100 ? '#B91C1C' : pct >= 90 ? '#92400E' : '#047857',
                                                        background: pct >= 100 ? 'rgba(220,38,38,0.1)' : pct >= 90 ? 'rgba(245,158,11,0.15)' : 'rgba(16,185,129,0.12)' }}>
                                                        {pct >= 100 ? `Over budget · ${Math.round(pct)}%` : pct >= 90 ? `Near limit · ${Math.round(pct)}%` : `${Math.round(pct)}% used`}
                                                    </span>
                                                )}
                                            </div>
                                            <div style={{ display: 'flex', gap: '6px', alignItems: 'center', marginTop: '6px', fontSize: '0.8125rem', color: 'var(--color-text-secondary)' }}>
                                                <Change cur={c.cur} prev={c.prev} /><span>{prevShort} {tk(c.prev)} · {signed(c.cur - c.prev)}</span>
                                            </div>
                                        </button>
                                    )
                                })}
                            </div>
                        </div>
                    ))}
                    {catsToShow.length === 0 && <div style={{ padding: '20px 0 4px', textAlign: 'center', fontSize: '0.8125rem', color: 'var(--color-text-tertiary)' }}>No approved expenses.</div>}
                </section>

                {/* All expenses */}
                <section style={{ ...card, overflow: 'hidden' }}>
                    <div style={{ padding: '18px 20px 12px' }}>
                        <h2 style={{ margin: 0, fontSize: '1.125rem', fontWeight: 700 }}>All expenses</h2>
                        <div style={{ display: 'flex', gap: '18px', flexWrap: 'wrap', fontSize: '0.8125rem', color: 'var(--color-text-secondary)', margin: '6px 0 12px' }}>
                            <span>Shown <b>{shown.length} entries</b></span>
                            <span>Total shown <b>{tk(shown.reduce((s, e) => s + e.amount, 0))}</b></span>
                            <span>Most spent by <b>{topSpender}</b></span>
                            {(catFilter || groupFilter) && (
                                <button className="btn btn-ghost btn-sm" style={{ padding: '0 6px', fontSize: '0.75rem' }} onClick={() => { setCatFilter(null); setGroupFilter(null) }}>
                                    {catFilter || groupById[groupFilter!]?.name} ×
                                </button>
                            )}
                        </div>
                        <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap' }}>
                            <input className="form-input" style={{ flex: '1 1 240px' }} placeholder="Search details, Trx ID, invoice…" value={search} onChange={e => setSearch(e.target.value)} aria-label="Search expenses" />
                            <select className="form-input" style={{ flex: '0 1 180px' }} value={person} onChange={e => setPerson(e.target.value)} aria-label="Spent by">
                                <option value="">Everyone</option>
                                {people.map(p => <option key={p} value={p}>{p}</option>)}
                            </select>
                        </div>
                    </div>
                    <div style={{ overflowX: 'auto' }}>
                        <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: '0.875rem', color: 'var(--color-text-primary)' }}>
                            <thead>
                                <tr style={{ background: 'var(--color-bg-secondary)' }}>
                                    {['Date', 'Details', 'Spent by', 'Source', 'Approved', 'Amount'].map(h => (
                                        <th key={h} style={{ padding: '10px 12px', fontSize: '0.6875rem', fontWeight: 700, letterSpacing: '0.04em', textTransform: 'uppercase', color: 'var(--color-text-tertiary)', textAlign: h === 'Amount' ? 'right' : 'left', whiteSpace: 'nowrap' }}>{h}</th>
                                    ))}
                                </tr>
                            </thead>
                            <tbody>
                                {shown.length === 0 ? (
                                    <tr><td colSpan={6} style={{ padding: '28px', textAlign: 'center', color: 'var(--color-text-tertiary)' }}>No approved expenses here.</td></tr>
                                ) : shown.map(e => (
                                    <tr key={e.id} style={{ borderTop: '1px solid var(--color-border-light)' }}>
                                        <td style={{ padding: '14px 12px', whiteSpace: 'nowrap', fontWeight: 500 }}>{day(e.day)}</td>
                                        <td style={{ padding: '14px 12px', maxWidth: '260px' }}>
                                            <div style={{ fontWeight: 700, lineHeight: 1.6 }}>{describe(e)}</div>
                                            <div style={{ fontSize: '0.75rem', color: 'var(--color-text-tertiary)', marginTop: '2px' }}>{e.category} · {groupById[e.group_id]?.name}</div>
                                        </td>
                                        <td style={{ padding: '14px 12px', whiteSpace: 'nowrap', fontSize: '0.9375rem', fontWeight: 500 }}>{e.spent_by}</td>
                                        <td style={{ padding: '14px 12px', fontSize: '0.875rem', maxWidth: '160px' }}>
                                            <div style={{ fontWeight: 500 }}>{e.source}</div>
                                            {e.method && <div style={{ fontSize: '0.75rem', color: 'var(--color-text-tertiary)', wordBreak: 'break-word' }}>{e.method}</div>}
                                        </td>
                                        <td style={{ padding: '14px 12px', whiteSpace: 'nowrap', fontSize: '0.8125rem' }}>
                                            <div style={{ display: 'flex', alignItems: 'center', gap: '4px', fontWeight: 700, color: e.auto ? '#4338CA' : '#15803D' }}>
                                                <svg width="12" height="12" viewBox="0 0 20 20" fill="currentColor" aria-hidden="true"><path fillRule="evenodd" d="M5 9V7a5 5 0 0110 0v2a2 2 0 012 2v5a2 2 0 01-2 2H5a2 2 0 01-2-2v-5a2 2 0 012-2zm8-2v2H7V7a3 3 0 016 0z" clipRule="evenodd" /></svg>
                                                {e.auto ? 'Auto-posted' : e.approved_at ? `Approved · ${new Date(e.approved_at).toLocaleDateString('en-GB', { day: 'numeric', month: 'short' })}` : 'Approved'}
                                            </div>
                                            {!e.auto && e.approver && <div style={{ color: 'var(--color-text-tertiary)', fontSize: '0.6875rem' }}>by {e.approver}</div>}
                                        </td>
                                        <td style={{ padding: '14px 12px', textAlign: 'right', fontWeight: 800, fontSize: '0.9375rem', whiteSpace: 'nowrap', color: '#DC2626' }}>{tk(e.amount)}</td>
                                    </tr>
                                ))}
                            </tbody>
                        </table>
                    </div>
                </section>
            </div>
            <style>{`@media (max-width: 1280px) { .expense-hub-groups { grid-template-columns: repeat(4, minmax(0, 1fr)) !important; } } @media (max-width: 1100px) { .expense-hub-groups { grid-template-columns: repeat(3, minmax(0, 1fr)) !important; } } @media (max-width: 960px) { .expense-hub-grid { grid-template-columns: 1fr !important; } } @media (max-width: 760px) { .expense-hub-groups { grid-template-columns: repeat(2, minmax(0, 1fr)) !important; } } @media (max-width: 460px) { .expense-hub-groups { grid-template-columns: 1fr !important; } }`}</style>
        </motion.div>
    )
}

// Advance / salary / loan rows: the employee's name links to their Members profile.
function describe(e: { description: string | null; person_id?: string | null; person_name?: string | null }) {
    const text = e.description || '—'
    if (!e.person_id) return text
    const href = `/members?member=${encodeURIComponent(e.person_id)}`
    const link = (label: string) => (
        <Link href={href} title={`Open ${e.person_name || 'member'}'s profile`}
            style={{ color: 'inherit', textDecoration: 'underline', textDecorationColor: 'rgba(37,99,235,0.5)', textUnderlineOffset: '3px' }}>{label}</Link>
    )
    const name = e.person_name || ''
    const at = name ? text.indexOf(name) : -1
    if (at < 0) return link(text)
    return <>{text.slice(0, at)}{link(name)}{text.slice(at + name.length)}</>
}
