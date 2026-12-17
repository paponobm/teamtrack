'use client'

import { useEffect, useState } from 'react'
import { formatLongDate } from '@/lib/format'

// Attendance → Device Punches → Preview attendance: a dry run. Nothing is saved.

type Action = 'create' | 'update' | 'skip' | 'review'
interface Day {
    date: string
    employee: { id: string; name: string; code: string | null } | null
    device_user_id: string
    devices: string[]
    duty: { start: string; end: string } | null
    punches: string[]
    current: { id: string; status: string | null; clock_in: string | null; clock_out: string | null } | null
    proposed: { status: string; clock_in: string; clock_out: string | null } | null
    action: Action
    reasons: string[]
}
interface Data { month: string; counts: Record<Action, number>; days: Day[] }

const ACTIONS: { key: Action; label: string; hint: string; color: string; text: string }[] = [
    { key: 'create', label: 'Create', hint: 'New attendance', color: '#16A34A', text: '#15803D' },
    { key: 'update', label: 'Update', hint: 'Replaces automatic absent', color: '#2563EB', text: '#1D4ED8' },
    { key: 'skip', label: 'Skip', hint: 'Already correct', color: '#6B7280', text: 'var(--color-text-secondary)' },
    { key: 'review', label: 'Review', hint: 'A person must decide', color: '#CA8A04', text: '#92400E' },
]

/** "14:05:09" or "2026-12-14 14:05:09" → "2:05 PM" */
const time12 = (t: string) => {
    const [h, m] = t.slice(-8).split(':')
    return `${Number(h) % 12 || 12}:${m} ${Number(h) < 12 ? 'AM' : 'PM'}`
}

function Result({ r, empty }: { r: { status: string | null; clock_in: string | null; clock_out: string | null } | null; empty: string }) {
    if (!r) return <span style={{ color: 'var(--color-text-tertiary)' }}>{empty}</span>
    return (
        <div>
            <div style={{ fontWeight: 600, textTransform: 'capitalize' }}>{(r.status || '-').replace('_', ' ')}</div>
            {(r.clock_in || r.clock_out) && (
                <div style={{ fontSize: '0.75rem', color: 'var(--color-text-secondary)', whiteSpace: 'nowrap' }}>
                    {r.clock_in ? time12(r.clock_in) : 'No check-in'} – {r.clock_out ? time12(r.clock_out) : 'no check-out'}
                </div>
            )}
        </div>
    )
}

export default function PunchPreview({ month, date, search }: { month: string; date?: string; search: string }) {
    const [data, setData] = useState<Data | null>(null)
    const [error, setError] = useState<{ month: string; text: string } | null>(null)
    const [only, setOnly] = useState<Action | null>(null)

    useEffect(() => {
        let cancelled = false
        fetch(`/api/biometric/attendance-preview?month=${month}`).then(async res => {
            const d = await res.json().catch(() => ({}))
            if (!res.ok) throw new Error(d.error || 'Could not load the preview')
            if (!cancelled) { setData({ month, ...d }); setError(null) }
        }).catch(e => { if (!cancelled) setError({ month, text: e.message }) })
        return () => { cancelled = true }
    }, [month])

    if (error?.month === month) return <div className="card" style={{ padding: '16px 20px', border: '1px solid rgba(220,38,38,0.25)', background: 'rgba(220,38,38,0.06)', color: '#DC2626', fontSize: '0.875rem' }}>{error.text}</div>
    if (data?.month !== month) return <div className="card" style={{ padding: '16px 24px' }}>{[1, 2, 3, 4].map(i => <div key={i} className="skeleton" style={{ height: '16px', margin: '16px 0' }} />)}</div>

    const q = search.trim().toLowerCase()
    // Only the chosen day, when one is given.
    const dayRows = data.days.filter(d => !date || d.date === date)
    const counts = { create: 0, update: 0, skip: 0, review: 0 } as Record<Action, number>
    for (const d of dayRows) counts[d.action]++
    const days = dayRows.filter(d => (!only || d.action === only)
        && (!q || [d.employee?.name, d.employee?.code, !d.employee && `user id ${d.device_user_id}`].some(v => v && v.toLowerCase().includes(q))))

    return (
        <div>
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(140px, 1fr))', gap: '10px', marginBottom: '12px' }}>
                {ACTIONS.map(a => (
                    <button key={a.key} type="button" aria-pressed={only === a.key} onClick={() => setOnly(only === a.key ? null : a.key)} className="card"
                        style={{ padding: '12px 16px', textAlign: 'left', cursor: 'pointer', font: 'inherit', color: 'inherit', borderColor: only === a.key ? a.color : undefined }}>
                        <div style={{ fontSize: '0.8125rem', fontWeight: 600, color: a.text }}>{a.label}</div>
                        <div style={{ fontSize: '1.5rem', fontWeight: 700 }}>{counts[a.key]}</div>
                        <div style={{ fontSize: '0.75rem', color: 'var(--color-text-tertiary)' }}>{a.hint}</div>
                    </button>
                ))}
            </div>

            {days.length === 0 ? (
                <div className="card" style={{ textAlign: 'center', padding: '48px 24px', color: 'var(--color-text-tertiary)', fontSize: '0.875rem' }}>
                    {dayRows.length ? 'Nothing matches your search or filter.' : `No punches are saved for this ${date ? 'day' : 'month'}.`}
                </div>
            ) : (
                <div className="table-container">
                    <table className="table" style={{ minWidth: '920px' }}>
                        <thead><tr><th>Employee</th><th>Date</th><th>Duty</th><th>Attendance now</th><th>From punches</th><th>Result</th></tr></thead>
                        <tbody>
                            {days.map(d => {
                                const a = ACTIONS.find(x => x.key === d.action)!
                                return (
                                    <tr key={`${d.date}|${d.employee?.id ?? `${d.devices[0]}|${d.device_user_id}`}`}>
                                        <td>
                                            <div style={{ fontWeight: 500 }}>{d.employee?.name ?? `User ID ${d.device_user_id}`}</div>
                                            <div style={{ fontSize: '0.6875rem', color: 'var(--color-text-tertiary)' }}>{d.employee?.code || d.devices.join(', ')}</div>
                                        </td>
                                        <td>{formatLongDate(d.date)}</td>
                                        <td style={{ whiteSpace: 'nowrap' }}>{d.duty ? `${time12(d.duty.start)} – ${time12(d.duty.end)}` : <span style={{ color: 'var(--color-text-tertiary)' }}>Not set</span>}</td>
                                        <td><Result r={d.current} empty="No record" /></td>
                                        <td title={`All punches: ${d.punches.map(time12).join(', ')}`}><Result r={d.proposed} empty="Can’t work out" /></td>
                                        <td style={{ minWidth: '220px' }}>
                                            <span className="badge" style={{ background: `${a.color}22`, color: a.text }}>{a.label}</span>
                                            {d.reasons.map(r => <div key={r} style={{ fontSize: '0.75rem', color: 'var(--color-text-secondary)', marginTop: '4px' }}>{r}</div>)}
                                        </td>
                                    </tr>
                                )
                            })}
                        </tbody>
                    </table>
                </div>
            )}
        </div>
    )
}
