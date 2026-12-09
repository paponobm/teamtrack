'use client'

import React, { useEffect, useMemo, useState } from 'react'
import { motion } from 'framer-motion'
import LoadingSpinner from '@/components/finance/LoadingSpinner'
import { accountName, accountNumberShort } from '@/lib/incomeDisplay'
import { useLiveRefresh } from '@/lib/useLiveRefresh'

// Finance → Overview (Super Admin). Every taka in, every taka out, and where it is sitting now.
// Read-only: the numbers come from /api/finance/overview, which uses the same rules as the
// Income, Expense Hub and Accounts & Transfers screens.

type Kind = 'income' | 'expense' | 'cashout' | 'transfer'
interface Move { id: string; kind: Kind; day: string; details: string; account: string | null; to?: string | null; by: string; amount: number; fee?: number }
interface Data {
    from: string; to: string
    income: { total: number; cash: { total: number; count: number }; advance: { total: number; count: number; byGateway: { account: string; amount: number }[] } }
    expense: { total: number; count: number }
    pending: { count: number; amount: number }
    balances: { account: string; amount: number }[]
    movement: Move[]; movementTotal: number
}
type Preset = 'today' | 'week' | 'month' | 'last' | 'custom'

const GREEN = '#047857', ORANGE = '#C2410C', BLUE = '#1D4ED8', PURPLE = '#6D28D9'
const tk = (n: number) => `${n < 0 ? '−' : ''}৳${Math.abs(Math.round(n)).toLocaleString('en-IN')}`
const pad = (n: number) => String(n).padStart(2, '0')
const ymd = (d: Date) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`
const parse = (s: string) => new Date(`${s}T00:00:00`)
const dayLabel = (d: string) => parse(d).toLocaleDateString('en-US', { month: 'short', day: 'numeric' })

function presetRange(p: Exclude<Preset, 'custom'>): { from: string; to: string } {
    const now = new Date()
    if (p === 'today') return { from: ymd(now), to: ymd(now) }
    if (p === 'week') {
        // Week starts on Saturday (the Bangladesh work week).
        const start = new Date(now); start.setDate(now.getDate() - ((now.getDay() + 1) % 7))
        return { from: ymd(start), to: ymd(now) }
    }
    const y = now.getFullYear(), m = now.getMonth() - (p === 'last' ? 1 : 0)
    return { from: ymd(new Date(y, m, 1)), to: ymd(new Date(y, m + 1, 0)) }
}
function rangeLabel(from: string, to: string) {
    const a = parse(from), b = parse(to)
    const full = (d: Date) => d.toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' })
    if (from === to) return full(a)
    if (a.getFullYear() === b.getFullYear() && a.getMonth() === b.getMonth()) return `${a.getDate()} – ${full(b)}`
    return `${full(a)} – ${full(b)}`
}

const KIND_META: Record<Kind, { label: string; color: string; bg: string }> = {
    income: { label: 'Income', color: GREEN, bg: 'rgba(16,185,129,0.12)' },
    expense: { label: 'Expense', color: ORANGE, bg: 'rgba(234,88,12,0.12)' },
    cashout: { label: 'Cash out', color: PURPLE, bg: 'rgba(109,40,217,0.1)' },
    transfer: { label: 'Transfer', color: PURPLE, bg: 'rgba(109,40,217,0.1)' },
}

interface Props {
    /** Bumped by the page when money changes elsewhere (e.g. an expense saved). */
    refreshKey?: number
    onManageAccounts?: () => void
}

export default function FinanceOverview({ refreshKey = 0, onManageAccounts }: Props) {
    const [preset, setPreset] = useState<Preset>('month')
    const [custom, setCustom] = useState(() => presetRange('month'))
    const { from, to } = preset === 'custom' ? custom : presetRange(preset)
    const key = `${from}|${to}`
    const [data, setData] = useState<Data | null>(null)
    const [loadedKey, setLoadedKey] = useState<string | null>(null)
    const [filter, setFilter] = useState<'all' | 'income' | 'expense' | 'transfer'>('all')
    const [showAll, setShowAll] = useState(false)
    const [liveKey, setLiveKey] = useState(0)
    // Live: re-read quietly every 15s (and on returning to the tab).
    useLiveRefresh(() => setLiveKey(k => k + 1))

    useEffect(() => {
        if (from > to) return
        let cancelled = false
        fetch(`/api/finance/overview?from=${from}&to=${to}`)
            .then(r => (r.ok ? r.json() : null))
            .then(d => { if (!cancelled && d) setData(d) })
            .catch(() => { /* keep what we have */ })
            .finally(() => { if (!cancelled) setLoadedKey(`${from}|${to}`) })
        return () => { cancelled = true }
    }, [from, to, refreshKey, liveKey])

    const moves = useMemo(() => (data?.movement ?? []).filter(m =>
        filter === 'all' || (filter === 'transfer' ? m.kind === 'cashout' || m.kind === 'transfer' : m.kind === filter)), [data, filter])

    if (!data) return <LoadingSpinner label="Loading overview…" />

    const switching = loadedKey !== key
    const income = data.income.total, expense = data.expense.total, net = income - expense
    const margin = income > 0 ? (net / income) * 100 : null
    const inHand = data.balances.reduce((s, b) => s + b.amount, 0)
    const cashPct = income > 0 ? Math.round((data.income.cash.total / income) * 100) : 0
    const visible = showAll ? moves : moves.slice(0, 15)

    const chip = (on: boolean): React.CSSProperties => ({
        padding: '8px 16px', borderRadius: '999px', fontSize: '0.875rem', fontWeight: 700, cursor: 'pointer',
        border: `1px solid ${on ? BLUE : 'var(--color-border-light)'}`, background: on ? 'rgba(29,78,216,0.08)' : 'var(--color-bg-primary, #fff)',
        color: on ? BLUE : 'var(--color-text-primary)',
    })
    const card: React.CSSProperties = { background: 'var(--color-bg-primary, #fff)', border: '1px solid var(--color-border-light)', borderRadius: '16px', padding: '20px' }
    const soonBadge = <span style={{ fontSize: '0.625rem', fontWeight: 700, letterSpacing: '0.03em', textTransform: 'uppercase', padding: '2px 6px', borderRadius: '999px', background: 'rgba(15,118,110,0.1)', color: '#0F766E', marginLeft: '6px' }}>Soon</span>
    const countBadge = (t: string) => <span style={{ fontSize: '0.75rem', fontWeight: 700, padding: '3px 9px', borderRadius: '999px', background: 'rgba(16,185,129,0.12)', color: GREEN }}>{t}</span>
    const statLabel: React.CSSProperties = { fontSize: '0.8125rem', fontWeight: 600, color: 'var(--color-text-secondary)' }
    const statValue: React.CSSProperties = { fontSize: '2rem', fontWeight: 800, margin: '6px 0 4px', lineHeight: 1.2 }
    const statSub: React.CSSProperties = { fontSize: '0.8125rem', color: 'var(--color-text-tertiary)' }
    const h2: React.CSSProperties = { fontSize: '1.25rem', fontWeight: 800, margin: 0, color: 'var(--color-text-primary)' }

    const amountCell = (m: Move) => {
        if (m.kind === 'income') return <span style={{ color: GREEN }}>+{tk(m.amount)}</span>
        if (m.kind === 'expense') return <span style={{ color: ORANGE }}>−{tk(m.amount)}</span>
        return <span style={{ color: PURPLE }}>⇄ {tk(m.amount)}</span>
    }
    const detailsOf = (m: Move) => (m.kind === 'cashout' || m.kind === 'transfer')
        ? <>{accountName(m.account || '—')} <span style={{ color: 'var(--color-text-tertiary)' }}>→</span> {accountName(m.to || '—')}{m.fee ? <span style={{ color: 'var(--color-text-tertiary)' }}> (fee {tk(m.fee)})</span> : null}</>
        : m.details

    return (
        <motion.div initial={{ opacity: 0 }} animate={{ opacity: 1 }} style={{ display: 'flex', flexDirection: 'column', gap: '24px' }}>
            {/* Range */}
            <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: '8px' }}>
                {([['today', 'Today'], ['week', 'This Week'], ['month', 'This Month'], ['last', 'Last Month'], ['custom', 'Custom range']] as [Preset, string][]).map(([p, l]) => (
                    <button key={p} style={chip(preset === p)} onClick={() => { if (p === 'custom') setCustom({ from, to }); setPreset(p); setShowAll(false) }}>{l}</button>
                ))}
                {preset === 'custom' && (
                    <span style={{ display: 'inline-flex', alignItems: 'center', gap: '6px' }}>
                        <input type="date" className="input" value={custom.from} max={custom.to} onChange={e => e.target.value && setCustom(c => ({ ...c, from: e.target.value }))} style={{ padding: '6px 10px' }} />
                        <span style={{ color: 'var(--color-text-tertiary)' }}>–</span>
                        <input type="date" className="input" value={custom.to} min={custom.from} onChange={e => e.target.value && setCustom(c => ({ ...c, to: e.target.value }))} style={{ padding: '6px 10px' }} />
                    </span>
                )}
                <span style={{ fontSize: '0.875rem', color: 'var(--color-text-secondary)', marginLeft: '6px' }}>{rangeLabel(from, to)}</span>
                {switching && <LoadingSpinner inline />}
            </div>

            {/* Headline numbers */}
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(220px, 1fr))', gap: '16px', opacity: switching ? 0.6 : 1 }}>
                <div style={card}>
                    <div style={statLabel}>Total Income</div>
                    <div style={{ ...statValue, color: GREEN }}>{tk(income)}</div>
                    <div style={statSub}>Cash + Order Advance + Courier</div>
                </div>
                <div style={card}>
                    <div style={statLabel}>Total Expense</div>
                    <div style={{ ...statValue, color: ORANGE }}>{tk(expense)}</div>
                    <div style={statSub}>Approved &amp; paid only</div>
                </div>
                <div style={{ ...card, background: net < 0 ? '#B91C1C' : BLUE, border: 'none', color: '#fff' }}>
                    <div style={{ ...statLabel, color: 'rgba(255,255,255,0.85)' }}>{net < 0 ? 'Net Loss' : 'Net Profit'}</div>
                    <div style={statValue}>{tk(net)}</div>
                    <div style={{ fontSize: '0.8125rem', color: 'rgba(255,255,255,0.85)' }}>{margin === null ? 'No income yet' : `${margin.toFixed(1)}% margin`} · Income − Expense</div>
                </div>
                <div style={card}>
                    <div style={statLabel}>Money in hand (all accounts)</div>
                    <div style={{ ...statValue, color: inHand < 0 ? '#DC2626' : 'var(--color-text-primary)' }}>{tk(inHand)}</div>
                    <div style={statSub}>Right now, across {data.balances.length} accounts</div>
                </div>
            </div>

            {/* Where the money comes from */}
            <div style={{ display: 'flex', flexDirection: 'column', gap: '12px' }}>
                <div style={{ display: 'flex', flexWrap: 'wrap', justifyContent: 'space-between', alignItems: 'baseline', gap: '8px' }}>
                    <h2 style={h2}>Where the money comes from</h2>
                    <span style={{ fontSize: '0.8125rem', color: 'var(--color-text-secondary)' }}>Only three income sources — nothing else counts as income</span>
                </div>
                <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(280px, 1fr))', gap: '16px', opacity: switching ? 0.6 : 1 }}>
                    <div style={card}>
                        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                            <span style={{ fontSize: '1rem', fontWeight: 700 }}>1 · Cash</span>
                            {countBadge(`${data.income.cash.count} ${data.income.cash.count === 1 ? 'entry' : 'entries'}`)}
                        </div>
                        <div style={{ ...statValue, fontSize: '1.75rem', margin: '10px 0 14px' }}>{tk(data.income.cash.total)}</div>
                        <div style={{ fontSize: '0.8125rem', color: 'var(--color-text-secondary)', marginBottom: '12px' }}>Walk-in / hand cash sales, recorded in Income → Cash.</div>
                        <div style={{ height: '8px', borderRadius: '999px', background: 'var(--color-bg-secondary)', overflow: 'hidden' }}>
                            <div style={{ width: `${cashPct}%`, height: '100%', background: GREEN, borderRadius: '999px' }} />
                        </div>
                        <div style={{ ...statSub, marginTop: '8px' }}>{cashPct}% of income</div>
                    </div>
                    <div style={card}>
                        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                            <span style={{ fontSize: '1rem', fontWeight: 700 }}>2 · Order Advance</span>
                            {countBadge(`${data.income.advance.count} ${data.income.advance.count === 1 ? 'order' : 'orders'}`)}
                        </div>
                        <div style={{ ...statValue, fontSize: '1.75rem', margin: '10px 0 14px' }}>{tk(data.income.advance.total)}</div>
                        <div style={{ display: 'flex', flexDirection: 'column', gap: '6px' }}>
                            {data.income.advance.byGateway.length === 0 && <div style={statSub}>No verified advances in this range.</div>}
                            {data.income.advance.byGateway.map(g => (
                                <div key={g.account} style={{ display: 'flex', justifyContent: 'space-between', fontSize: '0.8125rem' }}>
                                    <span style={{ color: 'var(--color-text-secondary)' }}>{accountName(g.account)}</span>
                                    <span style={{ fontWeight: 700 }}>{tk(g.amount)}</span>
                                </div>
                            ))}
                        </div>
                        {data.pending.count > 0 && (
                            <div style={{ marginTop: '12px', fontSize: '0.8125rem', fontWeight: 600, color: ORANGE }}>
                                {data.pending.count} advance{data.pending.count === 1 ? '' : 's'} ({tk(data.pending.amount)}) waiting for Trx ID verification
                            </div>
                        )}
                    </div>
                    <div style={card}>
                        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                            <span style={{ fontSize: '1rem', fontWeight: 700 }}>3 · Courier (COD){soonBadge}</span>
                        </div>
                        <div style={{ ...statValue, fontSize: '1.75rem', margin: '10px 0 14px', color: 'var(--color-text-tertiary)' }}>—</div>
                        <div style={{ fontSize: '0.8125rem', color: 'var(--color-text-secondary)' }}>Courier collections, charges and what is still due will show here once courier invoice upload is ready.</div>
                    </div>
                </div>
            </div>

            {/* Where the money is now */}
            <div style={{ display: 'flex', flexDirection: 'column', gap: '12px' }}>
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'baseline', gap: '8px' }}>
                    <h2 style={h2}>Where the money is now</h2>
                    {onManageAccounts && (
                        <button onClick={onManageAccounts} style={{ background: 'none', border: 'none', padding: 0, cursor: 'pointer', color: BLUE, fontWeight: 700, fontSize: '0.875rem', textDecoration: 'underline' }}>Manage accounts →</button>
                    )}
                </div>
                <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(165px, 1fr))', gap: '12px' }}>
                    {data.balances.map(b => {
                        const num = accountNumberShort(b.account)
                        return (
                            <div key={b.account} style={{ ...card, padding: '14px 16px' }} title={b.account}>
                                <div style={{ fontSize: '0.75rem', fontWeight: 600, color: 'var(--color-text-secondary)', minHeight: '2.2em' }}>
                                    {accountName(b.account)}{num ? ` · ${num}` : ''}
                                </div>
                                <div style={{ fontSize: '1.25rem', fontWeight: 800, marginTop: '4px', color: b.amount < 0 ? '#DC2626' : 'var(--color-text-primary)' }}>{tk(b.amount)}</div>
                            </div>
                        )
                    })}
                </div>
            </div>

            {/* All money movement */}
            <div style={{ ...card, padding: 0, overflow: 'hidden' }}>
                <div style={{ display: 'flex', flexWrap: 'wrap', justifyContent: 'space-between', alignItems: 'center', gap: '10px', padding: '16px 20px' }}>
                    <h2 style={{ ...h2, fontSize: '1.125rem' }}>All money movement</h2>
                    <div style={{ display: 'flex', gap: '6px' }}>
                        {([['all', 'All'], ['income', 'Income'], ['expense', 'Expense'], ['transfer', 'Transfer']] as const).map(([f, l]) => (
                            <button key={f} onClick={() => { setFilter(f); setShowAll(false) }} style={{ ...chip(filter === f), borderRadius: '8px', padding: '6px 12px', fontSize: '0.8125rem' }}>{l}</button>
                        ))}
                    </div>
                </div>
                <div style={{ overflowX: 'auto' }}>
                    <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: '0.875rem', color: 'var(--color-text-primary)' }}>
                        <thead>
                            <tr style={{ background: 'var(--color-bg-secondary)' }}>
                                {['Date', 'Type', 'Details', 'Account', 'By', 'Amount'].map(h => (
                                    <th key={h} style={{ padding: '10px 14px', fontSize: '0.6875rem', fontWeight: 700, letterSpacing: '0.04em', textTransform: 'uppercase', color: 'var(--color-text-tertiary)', textAlign: h === 'Amount' ? 'right' : 'left', whiteSpace: 'nowrap' }}>{h}</th>
                                ))}
                            </tr>
                        </thead>
                        <tbody>
                            {visible.length === 0 && (
                                <tr><td colSpan={6} style={{ padding: '28px', textAlign: 'center', color: 'var(--color-text-tertiary)' }}>No money movement in this range.</td></tr>
                            )}
                            {visible.map(m => {
                                const meta = KIND_META[m.kind]
                                return (
                                    <tr key={m.id} style={{ borderTop: '1px solid var(--color-border-light)' }}>
                                        <td style={{ padding: '12px 14px', whiteSpace: 'nowrap', fontWeight: 600 }}>{dayLabel(m.day)}</td>
                                        <td style={{ padding: '12px 14px' }}>
                                            <span style={{ fontSize: '0.75rem', fontWeight: 700, padding: '3px 8px', borderRadius: '999px', color: meta.color, background: meta.bg, whiteSpace: 'nowrap' }}>{meta.label}</span>
                                        </td>
                                        <td style={{ padding: '12px 14px', fontWeight: 500 }}>{detailsOf(m)}</td>
                                        <td style={{ padding: '12px 14px', whiteSpace: 'nowrap' }}>{m.account ? accountName(m.account) : '—'}</td>
                                        <td style={{ padding: '12px 14px', whiteSpace: 'nowrap', color: 'var(--color-text-secondary)' }}>{m.by}</td>
                                        <td style={{ padding: '12px 14px', textAlign: 'right', fontWeight: 800, whiteSpace: 'nowrap' }}>{amountCell(m)}</td>
                                    </tr>
                                )
                            })}
                        </tbody>
                    </table>
                </div>
                {moves.length > 15 && (
                    <div style={{ padding: '12px', textAlign: 'center', borderTop: '1px solid var(--color-border-light)' }}>
                        <button className="btn btn-ghost btn-sm" onClick={() => setShowAll(s => !s)} style={{ color: BLUE, fontWeight: 700 }}>
                            {showAll ? 'Show less' : `Show all ${moves.length}`}
                        </button>
                    </div>
                )}
                {data.movementTotal > data.movement.length && (
                    <div style={{ padding: '0 16px 12px', textAlign: 'center', fontSize: '0.75rem', color: 'var(--color-text-tertiary)' }}>
                        Showing the latest {data.movement.length} of {data.movementTotal}. Pick a shorter range to see older ones.
                    </div>
                )}
            </div>
        </motion.div>
    )
}
