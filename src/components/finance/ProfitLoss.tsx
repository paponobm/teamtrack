'use client'

import React, { useEffect, useState } from 'react'
import { motion } from 'framer-motion'
import LoadingSpinner from '@/components/finance/LoadingSpinner'
import { accountName } from '@/lib/incomeDisplay'
import { useLiveRefresh } from '@/lib/useLiveRefresh'

// Finance → Reports → Profit & Loss (Super Admin). Read-only; numbers from
// /api/finance/profit-loss. Income − Expense = Net Profit for one month, against the month before.

interface Pair { cur: number; prev: number }
interface Data {
    month: string; prevMonth: string
    income: { cash: Pair; advance: Pair; total: Pair; byGateway: { account: string; amount: number }[] }
    expense: { lines: ({ name: string } & Pair)[]; total: Pair }
    net: Pair
    keptOut: { transfers: number; family: number; advance: number; allocated: number }
    pending: { count: number; amount: number }
    cash: { opening: number; closing: number; income: number; expense: number; keptOut: number; allPaid: number }
}

const GREEN = '#047857', ORANGE = '#C2410C', BLUE = '#1D4ED8', AMBER = '#B45309'
const tk = (n: number) => `${n < 0 ? '−' : ''}৳${Math.abs(Math.round(n)).toLocaleString('en-IN')}`
const pad = (n: number) => String(n).padStart(2, '0')
const thisMonth = () => { const d = new Date(); return `${d.getFullYear()}-${pad(d.getMonth() + 1)}` }
const shift = (m: string, by: number) => { const [y, mo] = m.split('-').map(Number); const d = new Date(y, mo - 1 + by, 1); return `${d.getFullYear()}-${pad(d.getMonth() + 1)}` }
const monthLong = (m: string) => new Date(`${m}-01T00:00:00`).toLocaleDateString('en-US', { month: 'long', year: 'numeric' })
const monthShort = (m: string) => new Date(`${m}-01T00:00:00`).toLocaleDateString('en-US', { month: 'short', year: 'numeric' })
const monthOnly = (m: string) => new Date(`${m}-01T00:00:00`).toLocaleDateString('en-US', { month: 'short' })
const pct = (part: number, whole: number) => (whole > 0 ? `${((part / whole) * 100).toFixed(1)}%` : '—')
/** Change against last month: "+12%" / "−8%" / "new" / "—" */
function change(p: Pair): { text: string; color: string } {
    if (!p.prev && !p.cur) return { text: '—', color: 'var(--color-text-tertiary)' }
    if (!p.prev) return { text: 'new', color: 'var(--color-text-tertiary)' }
    const c = ((p.cur - p.prev) / Math.abs(p.prev)) * 100
    return { text: `${c >= 0 ? '+' : '−'}${Math.abs(c).toFixed(0)}%`, color: 'var(--color-text-secondary)' }
}

export default function ProfitLoss() {
    const [month, setMonth] = useState(thisMonth)
    const [data, setData] = useState<Data | null>(null)
    const [loadedMonth, setLoadedMonth] = useState<string | null>(null)
    const [liveKey, setLiveKey] = useState(0)
    // Live: re-read quietly every 15s (and on returning to the tab).
    useLiveRefresh(() => setLiveKey(k => k + 1))

    useEffect(() => {
        let cancelled = false
        fetch(`/api/finance/profit-loss?month=${month}`)
            .then(r => (r.ok ? r.json() : null))
            .then(d => { if (!cancelled && d) setData(d) })
            .catch(() => { /* keep what we have */ })
            .finally(() => { if (!cancelled) setLoadedMonth(month) })
        return () => { cancelled = true }
    }, [month, liveKey])

    if (!data) return <LoadingSpinner label="Loading profit & loss…" />

    const switching = loadedMonth !== month
    const now = thisMonth()
    const months = Array.from({ length: 12 }, (_, i) => shift(now, -i))
    const income = data.income.total.cur, expense = data.expense.total.cur, net = data.net.cur
    const margin = income > 0 ? (net / income) * 100 : null
    const spentPer100 = income > 0 ? Math.min(100, (expense / income) * 100) : 0
    const expected = data.cash.opening + data.cash.income - data.cash.allPaid
    const diff = data.cash.closing - expected
    const prevLabel = monthOnly(data.prevMonth)

    // ── Downloads ────────────────────────────────────────────────────
    const rows: [string, string, string][] = [
        ['INCOME', `vs ${prevLabel}`, 'Amount'],
        ['Cash sales', change(data.income.cash).text, String(Math.round(data.income.cash.cur))],
        ['Order Advance', change(data.income.advance).text, String(Math.round(data.income.advance.cur))],
        ...data.income.byGateway.map(g => [`  ${accountName(g.account)}`, '', String(Math.round(g.amount))] as [string, string, string]),
        ['Courier COD collected', '', 'coming soon'],
        ['Total Income', change(data.income.total).text, String(Math.round(income))],
        ['', '', ''],
        ['EXPENSES', '% of income', 'Amount'],
        ...data.expense.lines.map(l => [l.name, pct(l.cur, income), String(Math.round(l.cur))] as [string, string, string]),
        ['Total Expense', pct(expense, income), String(Math.round(expense))],
        ['', '', ''],
        ['NET PROFIT', margin === null ? '' : `${margin.toFixed(1)}%`, String(Math.round(net))],
    ]
    const downloadExcel = () => {
        const esc = (v: string) => /[",\n]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v
        const csv = [`Profit & Loss — ${monthLong(data.month)}`, '', ...rows.map(r => r.map(esc).join(','))].join('\n')
        const url = URL.createObjectURL(new Blob(['﻿' + csv], { type: 'text/csv;charset=utf-8' }))
        const a = document.createElement('a'); a.href = url; a.download = `profit-loss-${data.month}.csv`; a.click()
        URL.revokeObjectURL(url)
    }
    const downloadPdf = () => {
        const w = window.open('', '_blank')
        if (!w) return
        const h = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;')
        const body = rows.map(r => {
            const head = r[0] === 'INCOME' || r[0] === 'EXPENSES'
            const bold = head || r[0].startsWith('Total') || r[0] === 'NET PROFIT'
            return `<tr style="${bold ? 'font-weight:700;' : ''}${head ? 'background:#f1f5f9;' : ''}"><td>${h(r[0])}</td><td style="text-align:right">${h(r[1])}</td><td style="text-align:right">${h(r[2] && !isNaN(Number(r[2])) ? tk(Number(r[2])) : r[2])}</td></tr>`
        }).join('')
        w.document.write(`<!doctype html><html><head><meta charset="utf-8"><title>Profit &amp; Loss — ${h(monthLong(data.month))}</title>
            <style>body{font-family:system-ui,sans-serif;padding:32px;color:#0f172a}h1{margin:0 0 4px}p{color:#64748b;margin:0 0 20px}
            table{width:100%;border-collapse:collapse;font-size:14px}td{padding:8px 10px;border-bottom:1px solid #e2e8f0}</style></head>
            <body><h1>Profit &amp; Loss</h1><p>${h(monthLong(data.month))} · Income − Expense = Net Profit</p><table>${body}</table></body></html>`)
        w.document.close()
        w.focus()
        w.print()
    }

    const card: React.CSSProperties = { background: 'var(--color-bg-primary, #fff)', border: '1px solid var(--color-border-light)', borderRadius: '16px' }
    const statLabel: React.CSSProperties = { fontSize: '0.8125rem', fontWeight: 600, color: 'var(--color-text-secondary)' }
    const statValue: React.CSSProperties = { fontSize: '2rem', fontWeight: 800, marginTop: '6px', lineHeight: 1.2 }
    const td: React.CSSProperties = { padding: '12px 20px', borderTop: '1px solid var(--color-border-light)' }
    const num: React.CSSProperties = { ...td, textAlign: 'right', whiteSpace: 'nowrap' }
    const sideRow = (label: React.ReactNode, value: React.ReactNode, strong = false) => (
        <div style={{ display: 'flex', justifyContent: 'space-between', gap: '12px', fontSize: '0.875rem', padding: '5px 0', fontWeight: strong ? 800 : 500 }}>
            <span>{label}</span><span style={{ fontWeight: 700, textAlign: 'right', whiteSpace: 'nowrap' }}>{value}</span>
        </div>
    )
    const soon = <span style={{ fontSize: '0.625rem', fontWeight: 700, letterSpacing: '0.03em', textTransform: 'uppercase', padding: '2px 6px', borderRadius: '999px', background: 'rgba(15,118,110,0.1)', color: '#0F766E', marginLeft: '6px' }}>Soon</span>

    return (
        <motion.div initial={{ opacity: 0 }} animate={{ opacity: 1 }} style={{ display: 'flex', flexDirection: 'column', gap: '20px' }}>
            {/* Title + controls */}
            <div style={{ display: 'flex', flexWrap: 'wrap', justifyContent: 'space-between', alignItems: 'flex-end', gap: '12px' }}>
                <div>
                    <h2 style={{ fontSize: '2rem', fontWeight: 800, margin: 0, color: 'var(--color-text-primary)', display: 'flex', alignItems: 'center', gap: '10px' }}>
                        Profit &amp; Loss {switching && <LoadingSpinner inline />}
                    </h2>
                    <div style={{ fontSize: '0.9375rem', color: 'var(--color-text-secondary)', marginTop: '4px' }}>{monthLong(data.month)} · Income − Expense = Net Profit</div>
                </div>
                <div style={{ display: 'flex', flexWrap: 'wrap', gap: '8px' }}>
                    <select className="input" value={month} onChange={e => setMonth(e.target.value)}
                        style={{ width: 'auto', fontWeight: 700, padding: '10px 14px', borderRadius: '10px' }}>
                        {months.map(m => <option key={m} value={m}>{m === now ? 'This Month' : m === shift(now, -1) ? 'Last Month' : monthShort(m)}</option>)}
                    </select>
                    <span style={{ display: 'inline-flex', alignItems: 'center', padding: '10px 14px', borderRadius: '10px', border: '1px solid var(--color-border-light)', fontWeight: 700, fontSize: '0.875rem', background: 'var(--color-bg-primary, #fff)' }}>
                        Compare: {monthShort(data.prevMonth)}
                    </span>
                    <button className="btn btn-sm btn-secondary" onClick={downloadPdf} style={{ padding: '10px 14px', fontWeight: 700 }}>PDF</button>
                    <button className="btn btn-sm" onClick={downloadExcel} style={{ background: BLUE, color: '#fff', border: 'none', padding: '10px 16px', fontWeight: 700 }}>Download Excel</button>
                </div>
            </div>

            {/* Headline */}
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(220px, 1fr))', gap: '16px', opacity: switching ? 0.6 : 1 }}>
                <div style={{ ...card, padding: '20px' }}><div style={statLabel}>Total Income</div><div style={{ ...statValue, color: GREEN }}>{tk(income)}</div></div>
                <div style={{ ...card, padding: '20px' }}><div style={statLabel}>Total Expense</div><div style={{ ...statValue, color: ORANGE }}>{tk(expense)}</div></div>
                <div style={{ ...card, padding: '20px', background: net < 0 ? '#B91C1C' : BLUE, border: 'none', color: '#fff' }}>
                    <div style={{ ...statLabel, color: 'rgba(255,255,255,0.85)' }}>{net < 0 ? 'Net Loss' : 'Net Profit'}</div><div style={statValue}>{tk(net)}</div>
                </div>
                <div style={{ ...card, padding: '20px' }}><div style={statLabel}>Profit margin</div><div style={{ ...statValue, color: margin !== null && margin < 0 ? '#B91C1C' : 'var(--color-text-primary)' }}>{margin === null ? '—' : `${margin.toFixed(1)}%`}</div></div>
            </div>

            {/* Of every ৳100 */}
            <div style={{ ...card, padding: '18px 20px', opacity: switching ? 0.6 : 1 }}>
                <div style={{ fontWeight: 800, marginBottom: '10px' }}>Of every ৳100 earned</div>
                {income > 0 ? (
                    <div style={{ display: 'flex', height: '28px', borderRadius: '8px', overflow: 'hidden', fontSize: '0.75rem', fontWeight: 700, color: '#fff' }}>
                        <div style={{ width: `${spentPer100}%`, background: ORANGE, display: 'flex', alignItems: 'center', padding: spentPer100 > 0 ? '0 10px' : 0, whiteSpace: 'nowrap', overflow: 'hidden' }}>৳{spentPer100.toFixed(1)} spent</div>
                        {spentPer100 < 100 && <div style={{ flex: 1, background: BLUE, display: 'flex', alignItems: 'center', padding: '0 10px', whiteSpace: 'nowrap', overflow: 'hidden' }}>৳{(100 - spentPer100).toFixed(1)} profit</div>}
                    </div>
                ) : <div style={{ fontSize: '0.875rem', color: 'var(--color-text-tertiary)' }}>No income in {monthLong(data.month)} yet.</div>}
                {income > 0 && expense > income && <div style={{ marginTop: '8px', fontSize: '0.8125rem', fontWeight: 600, color: '#B91C1C' }}>Spent {tk(expense - income)} more than earned.</div>}
            </div>

            <div className="pl-grid" style={{ display: 'grid', gridTemplateColumns: 'minmax(0, 1fr) 340px', gap: '20px', alignItems: 'start', opacity: switching ? 0.6 : 1 }}>
                <style>{`@media (max-width: 1024px) { .pl-grid { grid-template-columns: 1fr !important; } }`}</style>

                {/* Income statement */}
                <div style={{ ...card, overflow: 'hidden' }}>
                    <div style={{ padding: '18px 20px', fontSize: '1.125rem', fontWeight: 800 }}>Income statement</div>
                    <div style={{ overflowX: 'auto' }}>
                        <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: '0.9375rem', color: 'var(--color-text-primary)' }}>
                            <tbody>
                                <tr style={{ background: 'rgba(16,185,129,0.1)', color: GREEN, fontWeight: 800 }}>
                                    <td style={{ ...td, borderTop: 'none' }}>INCOME</td>
                                    <td style={{ ...num, borderTop: 'none', fontSize: '0.75rem' }}>vs {prevLabel}</td>
                                    <td style={{ ...num, borderTop: 'none' }}>Amount</td>
                                </tr>
                                {([['Cash sales', data.income.cash], ['Order Advance', data.income.advance]] as [string, Pair][]).map(([l, p]) => {
                                    const c = change(p)
                                    return (
                                        <React.Fragment key={l}>
                                            <tr>
                                                <td style={td}>{l}</td>
                                                <td style={{ ...num, color: c.color, fontSize: '0.875rem' }}>{c.text}</td>
                                                <td style={{ ...num, fontWeight: 600 }}>{tk(p.cur)}</td>
                                            </tr>
                                            {l === 'Order Advance' && data.income.byGateway.map(g => (
                                                <tr key={g.account}>
                                                    <td style={{ ...td, paddingLeft: '40px', color: 'var(--color-text-secondary)', fontSize: '0.875rem' }}>{accountName(g.account)}</td>
                                                    <td style={num} />
                                                    <td style={{ ...num, color: 'var(--color-text-secondary)', fontSize: '0.875rem' }}>{tk(g.amount)}</td>
                                                </tr>
                                            ))}
                                        </React.Fragment>
                                    )
                                })}
                                <tr>
                                    <td style={{ ...td, color: 'var(--color-text-tertiary)' }}>Courier COD collected{soon}</td>
                                    <td style={num} />
                                    <td style={{ ...num, color: 'var(--color-text-tertiary)' }}>—</td>
                                </tr>
                                <tr style={{ fontWeight: 800 }}>
                                    <td style={td}>Total Income</td>
                                    <td style={{ ...num, fontSize: '0.875rem', fontWeight: 600, color: change(data.income.total).color }}>{change(data.income.total).text}</td>
                                    <td style={{ ...num, color: GREEN }}>{tk(income)}</td>
                                </tr>

                                <tr style={{ background: 'rgba(234,88,12,0.08)', color: ORANGE, fontWeight: 800 }}>
                                    <td style={td}>EXPENSES</td>
                                    <td style={{ ...num, fontSize: '0.75rem' }}>% of income</td>
                                    <td style={num}>Amount</td>
                                </tr>
                                {data.expense.lines.length === 0 && (
                                    <tr><td colSpan={3} style={{ ...td, textAlign: 'center', color: 'var(--color-text-tertiary)' }}>No approved expenses in {monthLong(data.month)}.</td></tr>
                                )}
                                {data.expense.lines.filter(l => l.cur > 0).map(l => (
                                    <tr key={l.name}>
                                        <td style={td}>{l.name}</td>
                                        <td style={{ ...num, color: 'var(--color-text-secondary)', fontSize: '0.875rem' }}>{pct(l.cur, income)}</td>
                                        <td style={{ ...num, fontWeight: 600 }}>{tk(l.cur)}</td>
                                    </tr>
                                ))}
                                <tr style={{ fontWeight: 800 }}>
                                    <td style={td}>Total Expense</td>
                                    <td style={{ ...num, fontSize: '0.875rem', fontWeight: 600, color: 'var(--color-text-secondary)' }}>{pct(expense, income)}</td>
                                    <td style={{ ...num, color: ORANGE }}>{tk(expense)}</td>
                                </tr>
                                <tr style={{ background: 'rgba(29,78,216,0.07)', color: net < 0 ? '#B91C1C' : BLUE, fontWeight: 800 }}>
                                    <td style={{ ...td, fontSize: '1rem' }}>{net < 0 ? 'NET LOSS' : 'NET PROFIT'}</td>
                                    <td style={num}>{margin === null ? '—' : `${margin.toFixed(1)}%`}</td>
                                    <td style={{ ...num, fontSize: '1.25rem' }}>{tk(net)}</td>
                                </tr>
                            </tbody>
                        </table>
                    </div>
                </div>

                {/* Side panels */}
                <div style={{ display: 'flex', flexDirection: 'column', gap: '16px' }}>
                    <div style={{ ...card, padding: '18px 20px' }}>
                        <div style={{ fontSize: '1.0625rem', fontWeight: 800 }}>Kept OUT of profit</div>
                        <div style={{ fontSize: '0.8125rem', color: 'var(--color-text-secondary)', margin: '6px 0 10px' }}>These move money but are not business income or cost. Shown here so nothing is hidden.</div>
                        {sideRow('Transfers & cash-outs (own accounts)', tk(data.keptOut.transfers))}
                        {sideRow('Owner / Family withdrawal', tk(data.keptOut.family))}
                        {sideRow('Salary advance (to recover)', tk(data.keptOut.advance))}
                        {sideRow(<>Fund allocated to admins <span style={{ color: 'var(--color-text-tertiary)', fontSize: '0.75rem' }}>(counted when spent)</span></>, tk(data.keptOut.allocated))}
                    </div>

                    <div style={{ ...card, padding: '18px 20px', background: 'rgba(245,158,11,0.08)', borderColor: 'rgba(245,158,11,0.45)' }}>
                        <div style={{ fontSize: '1.0625rem', fontWeight: 800, color: AMBER, marginBottom: '8px' }}>Money still to come</div>
                        {sideRow(<>Courier due{soon}</>, <span style={{ color: 'var(--color-text-tertiary)' }}>—</span>)}
                        {sideRow(`Advances pending verification${data.pending.count ? ` (${data.pending.count})` : ''}`, tk(data.pending.amount))}
                        {sideRow('Salary advance given (recovered from salary)', tk(data.keptOut.advance))}
                    </div>

                    <div style={{ ...card, padding: '18px 20px' }}>
                        <div style={{ fontSize: '1.0625rem', fontWeight: 800, marginBottom: '8px' }}>Cash check</div>
                        {sideRow(`Opening balance (1 ${monthOnly(data.month)})`, tk(data.cash.opening))}
                        {sideRow('+ Income received', tk(data.cash.income))}
                        {sideRow('− Expenses paid', tk(data.cash.expense))}
                        {sideRow('− Owner withdrawal & advances', tk(data.cash.keptOut))}
                        <div style={{ borderTop: '1px solid var(--color-border-light)', margin: '8px 0 4px' }} />
                        {sideRow('Should be in all accounts', tk(expected), true)}
                        {sideRow(data.month === now ? 'Actually in all accounts now' : `Actually in all accounts (end of ${monthOnly(data.month)})`, tk(data.cash.closing))}
                        {Math.round(diff) === 0
                            ? <div style={{ marginTop: '8px', fontSize: '0.8125rem', fontWeight: 700, color: GREEN }}>✓ Matches</div>
                            : <div style={{ marginTop: '8px', fontSize: '0.8125rem', fontWeight: 600, color: AMBER }}>
                                Off by {tk(diff)} — usually an expense with no account picked, or money in/out that was not recorded.
                            </div>}
                    </div>
                </div>
            </div>
        </motion.div>
    )
}
