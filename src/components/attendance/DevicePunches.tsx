'use client'

import { useCallback, useEffect, useState } from 'react'
import Link from 'next/link'
import { IconChevronLeft, IconChevronRight, IconSearch } from '@/components/icons/Icons'
import OutBadge from '@/components/common/OutBadge'
import { formatLongDate } from '@/lib/format'
import { useLiveRefresh } from '@/lib/useLiveRefresh'
import PunchPreview from './PunchPreview'

// Attendance → Device Punches: what the fingerprint device sent, for comparing with attendance.
// View only. Nothing here changes attendance, leave or payroll.

interface PunchDay {
    date: string
    employee_id: string | null
    employee_name: string | null
    employee_code: string | null
    avatar_url: string | null
    is_active: boolean | null
    unlinked_user_id: string | null
    devices: string[]
    times: string[]
}
interface Data { month: string; rows: PunchDay[]; unreadable: number }

const dhakaMonth = () => new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Dhaka' }).slice(0, 7)

/** "14:05:09" → "2:05:09 PM" */
const time12 = (t: string) => {
    const [h, m, s] = t.split(':')
    return `${Number(h) % 12 || 12}:${m}:${s} ${Number(h) < 12 ? 'AM' : 'PM'}`
}

const readPunches = async (month: string): Promise<Data> => {
    const res = await fetch(`/api/biometric/punches?month=${month}`)
    const data = await res.json().catch(() => ({}))
    if (!res.ok) throw new Error(data.error || 'Could not load device punches')
    return { month, ...data }
}

export default function DevicePunches({ canManage }: { canManage: boolean }) {
    const [month, setMonth] = useState(dhakaMonth)
    const [data, setData] = useState<Data | null>(null)
    const [error, setError] = useState<{ month: string; text: string } | null>(null)
    const [search, setSearch] = useState('')
    const [onlyUnlinked, setOnlyUnlinked] = useState(false)
    const [preview, setPreview] = useState(false)

    useEffect(() => {
        let cancelled = false
        readPunches(month).then(d => { if (!cancelled) { setData(d); setError(null) } })
            .catch(e => { if (!cancelled) setError({ month, text: e.message }) })
        return () => { cancelled = true }
    }, [month])

    // A late answer for a month that is no longer selected is ignored.
    const refresh = useCallback(() => {
        readPunches(month).then(d => { setData(prev => (prev && prev.month !== month ? prev : d)); setError(null) }).catch(() => { /* keep what is shown */ })
    }, [month])
    useLiveRefresh(refresh)

    const changeMonth = (delta: number) => {
        const [y, m] = month.split('-').map(Number)
        setMonth(new Date(Date.UTC(y, m - 1 + delta, 1)).toISOString().slice(0, 7))
    }

    const current = data?.month === month ? data : null
    const failed = !current && error?.month === month ? error.text : null
    const q = search.trim().toLowerCase()
    const rows = (current?.rows ?? []).filter(r => (!onlyUnlinked || !r.employee_id)
        && (!q || [r.employee_name, r.employee_code, r.unlinked_user_id && `user id ${r.unlinked_user_id}`].some(v => v?.toLowerCase().includes(q))))
    const unlinked = new Set((current?.rows ?? []).filter(r => !r.employee_id).map(r => `${r.devices[0]}|${r.unlinked_user_id}`)).size

    return (
        <div>
            <div style={{ display: 'flex', gap: '10px', marginBottom: '16px', flexWrap: 'wrap', alignItems: 'center' }}>
                <div style={{ display: 'flex', alignItems: 'center', gap: '8px', background: 'var(--color-surface)', border: '1px solid var(--color-border-light)', borderRadius: '10px', padding: '4px' }}>
                    <button className="btn btn-ghost btn-icon" onClick={() => changeMonth(-1)} aria-label="Previous month" style={{ borderRadius: '8px' }}><IconChevronLeft size={16} /></button>
                    <input type="month" aria-label="Month" value={month} onChange={e => e.target.value && setMonth(e.target.value)} className="input" style={{ border: 'none', background: 'transparent', padding: '6px 8px', fontSize: '0.875rem', width: '160px', textAlign: 'center' }} />
                    <button className="btn btn-ghost btn-icon" onClick={() => changeMonth(1)} aria-label="Next month" style={{ borderRadius: '8px' }}><IconChevronRight size={16} /></button>
                </div>
                <div style={{ position: 'relative', flex: '1 1 200px', maxWidth: '280px' }}>
                    <span style={{ position: 'absolute', left: '10px', top: '50%', transform: 'translateY(-50%)', display: 'flex', opacity: 0.5, pointerEvents: 'none' }}><IconSearch size={14} color="var(--color-text-tertiary)" /></span>
                    <input className="input" type="text" placeholder="Search employee or User ID..." value={search} onChange={e => setSearch(e.target.value)}
                        style={{ width: '100%', padding: '8px 12px 8px 32px', fontSize: '0.8125rem' }} />
                </div>
                {!preview && (
                    <label style={{ display: 'flex', alignItems: 'center', gap: '6px', fontSize: '0.8125rem', color: 'var(--color-text-secondary)', cursor: 'pointer' }}>
                        <input type="checkbox" checked={onlyUnlinked} onChange={e => setOnlyUnlinked(e.target.checked)} /> Not linked only
                    </label>
                )}
                <div style={{ display: 'flex', gap: '8px', marginLeft: 'auto', flexWrap: 'wrap' }}>
                    <button className={`btn ${preview ? 'btn-secondary' : 'btn-primary'} btn-sm`} onClick={() => setPreview(p => !p)}>{preview ? 'Back to punches' : 'Preview attendance'}</button>
                    {canManage && <Link href="/settings/biometric-devices" className="btn btn-secondary btn-sm">Manage devices</Link>}
                </div>
            </div>

            <div className="card" style={{ padding: '12px 16px', marginBottom: '12px', fontSize: '0.8125rem', color: 'var(--color-text-secondary)' }}>
                {preview
                    ? 'Preview only: this shows what the saved punches would do to attendance. Nothing is saved or changed.'
                    : 'View only: these are the times saved by the fingerprint device. They do not change attendance, leave or payroll.'}
            </div>
            {unlinked > 0 && (
                <div className="card" style={{ padding: '12px 16px', marginBottom: '12px', fontSize: '0.8125rem', background: 'rgba(234,179,8,0.1)', border: '1px solid rgba(234,179,8,0.45)', color: '#92400E' }}>
                    {unlinked} device user{unlinked > 1 ? 's are' : ' is'} not linked to an employee.{' '}
                    {canManage ? <Link href="/settings/biometric-devices" style={{ fontWeight: 700, textDecoration: 'underline', color: 'inherit' }}>Link now</Link> : 'Ask a Super Admin to link them in Settings → Biometric Devices.'}
                </div>
            )}
            {!!current?.unreadable && (
                <div className="card" style={{ padding: '12px 16px', marginBottom: '12px', fontSize: '0.8125rem', border: '1px solid rgba(220,38,38,0.25)', background: 'rgba(220,38,38,0.06)', color: '#DC2626' }}>
                    {current.unreadable} line{current.unreadable > 1 ? 's' : ''} from the device this month could not be read and {current.unreadable > 1 ? 'are' : 'is'} not shown below.
                </div>
            )}

            {preview ? <PunchPreview month={month} search={search} /> : failed ? (
                <div className="card" style={{ padding: '16px 20px', border: '1px solid rgba(220,38,38,0.25)', background: 'rgba(220,38,38,0.06)', color: '#DC2626', fontSize: '0.875rem' }}>{failed}</div>
            ) : !current ? (
                <div className="card" style={{ padding: '16px 24px' }}>
                    {[1, 2, 3, 4].map(i => <div key={i} className="skeleton" style={{ height: '16px', margin: '16px 0' }} />)}
                </div>
            ) : rows.length === 0 ? (
                <div className="card" style={{ textAlign: 'center', padding: '48px 24px' }}>
                    <h3 style={{ marginBottom: '8px', color: 'var(--color-text-secondary)' }}>No device punches</h3>
                    <p style={{ color: 'var(--color-text-tertiary)', fontSize: '0.875rem' }}>{current.rows.length ? 'Nothing matches your search.' : 'No punches are saved for this month.'}</p>
                </div>
            ) : (
                <div className="table-container">
                    <table className="table" style={{ minWidth: '760px' }}>
                        <thead><tr><th>Employee</th><th>Date</th><th>First punch</th><th>Last punch</th><th>All punches</th></tr></thead>
                        <tbody>
                            {rows.map(r => (
                                <tr key={`${r.date}|${r.employee_id ?? `${r.devices[0]}|${r.unlinked_user_id}`}`}>
                                    <td>
                                        <div style={{ display: 'flex', alignItems: 'center', gap: '10px' }}>
                                            <div className="avatar avatar-sm" style={{ background: r.employee_id ? '#2563EB' : '#CA8A04', overflow: 'hidden', flexShrink: 0 }}>
                                                {r.avatar_url
                                                    // eslint-disable-next-line @next/next/no-img-element
                                                    ? <img src={r.avatar_url} alt="" onError={e => { e.currentTarget.style.display = 'none' }} style={{ width: '100%', height: '100%', objectFit: 'cover' }} />
                                                    : r.employee_id ? (r.employee_name || '?')[0].toUpperCase() : '?'}
                                            </div>
                                            <div>
                                                <div style={{ fontWeight: 500, display: 'flex', alignItems: 'center', gap: '6px', flexWrap: 'wrap' }}>
                                                    {r.employee_id ? r.employee_name : `User ID ${r.unlinked_user_id}`}
                                                    {r.is_active === false && <OutBadge />}
                                                    {!r.employee_id && <span className="badge" style={{ background: 'rgba(234,179,8,0.18)', color: '#92400E' }}>Not linked</span>}
                                                </div>
                                                <div style={{ fontSize: '0.6875rem', color: 'var(--color-text-tertiary)' }}>{[r.employee_code, ...r.devices].filter(Boolean).join(' • ')}</div>
                                            </div>
                                        </div>
                                    </td>
                                    <td style={{ whiteSpace: 'nowrap' }}>{formatLongDate(r.date)}</td>
                                    <td style={{ whiteSpace: 'nowrap', fontWeight: 600, color: '#16A34A' }}>{time12(r.times[0])}</td>
                                    <td style={{ whiteSpace: 'nowrap', fontWeight: 600 }}>
                                        {r.times.length > 1 ? time12(r.times[r.times.length - 1]) : <span style={{ fontWeight: 400, color: 'var(--color-text-tertiary)' }}>Only one punch</span>}
                                    </td>
                                    <td>
                                        <div style={{ display: 'flex', flexWrap: 'wrap', gap: '4px' }}>
                                            {r.times.map((t, i) => <span key={i} className="badge badge-neutral" style={{ whiteSpace: 'nowrap' }}>{time12(t)}</span>)}
                                        </div>
                                    </td>
                                </tr>
                            ))}
                        </tbody>
                    </table>
                </div>
            )}
        </div>
    )
}
