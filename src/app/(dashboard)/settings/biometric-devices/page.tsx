'use client'

import { useCallback, useEffect, useState } from 'react'
import Link from 'next/link'
import { useToast } from '@/lib/ToastContext'
import { useLiveRefresh } from '@/lib/useLiveRefresh'
import OutBadge from '@/components/common/OutBadge'

// Settings → Biometric Devices (Super Admin): register the fingerprint device and link each of its
// user numbers to an employee. Punches are only stored and shown; attendance is never changed here.

interface DeviceUser {
    device_user_id: string; punches: number; last_punch: string | null
    mapping_id: string | null; employee_id: string | null; employee_name: string | null; employee_active: boolean | null
}
interface Device {
    id: string; serial_number: string; name: string; is_active: boolean; last_seen_at: string | null
    punch_count: number; unreadable_count: number; users: DeviceUser[]
}
interface Employee { id: string; name: string; employee_id: string | null }
interface Config {
    receiver: 'off' | 'no_secret' | 'raw'; devices: Device[]; employees: Employee[]
    unregistered: { serial_number: string; at: string }[]
}

const API = '/api/biometric/devices'
const amber = { background: 'rgba(234,179,8,0.1)', border: '1px solid rgba(234,179,8,0.45)', color: '#92400E' }
const muted = { fontSize: '0.8125rem', color: 'var(--color-text-tertiary)' }
const inputStyle = { minHeight: '38px' }

const when = (iso: string) => new Date(iso).toLocaleString('en-GB', { timeZone: 'Asia/Dhaka', day: 'numeric', month: 'short', year: 'numeric', hour: 'numeric', minute: '2-digit', hour12: true })

const readConfig = async (): Promise<Config> => {
    const res = await fetch(API)
    const data = await res.json().catch(() => ({}))
    if (!res.ok) throw new Error(res.status === 403 ? 'Only a Super Admin can open this page.' : data.error || 'Could not load biometric devices.')
    return data
}

export default function BiometricDevicesSettings() {
    const toast = useToast()
    const [cfg, setCfg] = useState<Config | null>(null)
    const [error, setError] = useState('')
    const [busy, setBusy] = useState(false)
    const [form, setForm] = useState({ serial_number: '', name: '' })

    const load = useCallback(() => readConfig().then(d => { setCfg(d); setError('') }), [])
    useEffect(() => { load().catch(e => setError(e.message)) }, [load])
    useLiveRefresh(() => { load().catch(() => { /* keep what is shown */ }) })

    const send = async (method: 'POST' | 'PATCH' | 'DELETE', url: string, body: Record<string, unknown> | null, ok: string) => {
        setBusy(true)
        try {
            const res = await fetch(url, { method, ...(body ? { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) } : {}) })
            if (!res.ok) { const e = await res.json().catch(() => ({})); toast.error(e.error || 'Could not save'); return false }
            toast.success(ok)
            await load().catch(() => { /* saved; the next refresh will show it */ })
            return true
        } catch { toast.error('Could not save'); return false }
        finally { setBusy(false) }
    }

    if (!cfg) return error ? <div className="card" style={{ padding: '32px', textAlign: 'center' }}>{error}</div> : null

    const receiver = {
        off: { label: 'Off', text: 'The receiver is switched off, so no device can send punches to this server.' },
        no_secret: { label: 'Not ready', text: 'RAW mode is on, but ZK_PROXY_SECRET is missing or shorter than 32 characters. Punches are refused.' },
        raw: { label: 'On (RAW)', text: 'Punches are saved to attendance, so reports and payroll count them. Device times can be changed only by a Super Admin.' },
    }[cfg.receiver]

    return (
        <div style={{ display: 'flex', flexDirection: 'column', gap: '20px', maxWidth: '1100px' }}>
            <div className="page-header" style={{ marginBottom: 0 }}>
                <div>
                    <h1 className="page-title">Biometric Devices</h1>
                    <p className="page-subtitle">Register the fingerprint device and link its users to employees.</p>
                </div>
                <Link href="/attendance" className="btn btn-secondary btn-sm">Go to Attendance</Link>
            </div>

            <div className="card" style={{ padding: '14px 16px', fontSize: '0.875rem', display: 'flex', gap: '10px', alignItems: 'center', flexWrap: 'wrap', ...(cfg.receiver === 'no_secret' ? amber : {}) }}>
                <strong>Receiver: {receiver.label}</strong>
                <span style={{ color: cfg.receiver === 'no_secret' ? 'inherit' : 'var(--color-text-secondary)' }}>{receiver.text}</span>
            </div>

            {cfg.unregistered.length > 0 && (
                <section className="card" style={{ padding: '20px', ...amber }}>
                    <h2 style={{ margin: '0 0 4px', fontSize: '1.0625rem', fontWeight: 700 }}>Unregistered devices ({cfg.unregistered.length})</h2>
                    <p style={{ margin: '0 0 12px', fontSize: '0.8125rem' }}>These tried to connect and were refused. Register only a device you recognise.</p>
                    {cfg.unregistered.map(u => (
                        <div key={u.serial_number} style={{ display: 'flex', gap: '12px', alignItems: 'center', flexWrap: 'wrap', padding: '6px 0', fontSize: '0.875rem' }}>
                            <strong style={{ overflowWrap: 'anywhere' }}>{u.serial_number}</strong>
                            <span>last tried {when(u.at)}</span>
                            <button className="btn btn-secondary btn-sm" onClick={() => setForm(f => ({ ...f, serial_number: u.serial_number }))}>Use this serial</button>
                        </div>
                    ))}
                </section>
            )}

            <section className="card" style={{ padding: '20px' }}>
                <h2 style={{ margin: '0 0 4px', fontSize: '1.0625rem', fontWeight: 700 }}>Register a device</h2>
                <p style={{ ...muted, margin: '0 0 14px' }}>Find the serial number on the device under its system or device information menu.</p>
                <form className="bd-row" style={{ display: 'grid', gridTemplateColumns: '1fr 1fr 150px', gap: '8px' }}
                    onSubmit={async e => { e.preventDefault(); if (await send('POST', API, form, 'Device registered')) setForm({ serial_number: '', name: '' }) }}>
                    <input className="form-input" style={inputStyle} placeholder="Serial number" aria-label="Serial number" autoComplete="off" value={form.serial_number} onChange={e => setForm({ ...form, serial_number: e.target.value })} />
                    <input className="form-input" style={inputStyle} placeholder="Name, e.g. Office MB10-VL" aria-label="Device name" maxLength={80} value={form.name} onChange={e => setForm({ ...form, name: e.target.value })} />
                    <button className="btn btn-primary btn-sm" style={{ justifyContent: 'center' }} disabled={busy || !form.serial_number.trim() || !form.name.trim()}>+ Register</button>
                </form>
            </section>

            {cfg.devices.length === 0 && <div className="card" style={{ padding: '32px', textAlign: 'center', color: 'var(--color-text-secondary)' }}>No device is registered yet.</div>}
            {cfg.devices.map(d => <DeviceCard key={d.id} d={d} employees={cfg.employees} busy={busy} send={send} />)}
            <style>{`@media (max-width: 760px) { .bd-row { grid-template-columns: 1fr !important; } }`}</style>
        </div>
    )
}

function DeviceCard({ d, employees, busy, send }: {
    d: Device; employees: Employee[]; busy: boolean
    send: (method: 'POST' | 'PATCH' | 'DELETE', url: string, body: Record<string, unknown> | null, ok: string) => Promise<boolean>
}) {
    const [add, setAdd] = useState({ device_user_id: '', employee_id: '' })
    const unlinked = d.users.filter(u => !u.mapping_id).length
    const linkedIds = new Set(d.users.map(u => u.employee_id))
    const label = (e: Employee) => `${e.name}${e.employee_id ? ` (${e.employee_id})` : ''}`
    const link = (device_user_id: string, employee_id: string) => send('POST', '/api/biometric/mappings', { device_id: d.id, device_user_id, employee_id }, `User ID ${device_user_id} linked`)

    return (
        <section className="card" style={{ padding: '20px' }}>
            <div style={{ display: 'flex', gap: '12px', flexWrap: 'wrap', alignItems: 'flex-start', justifyContent: 'space-between', marginBottom: '14px' }}>
                <div style={{ minWidth: 0 }}>
                    <h2 style={{ margin: '0 0 4px', fontSize: '1.0625rem', fontWeight: 700, display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap' }}>
                        {d.name}
                        <span className="badge" style={d.is_active ? { background: 'rgba(22,163,74,0.12)', color: '#15803D' } : { background: 'rgba(220,38,38,0.1)', color: '#DC2626' }}>{d.is_active ? 'Allowed' : 'Blocked'}</span>
                        {unlinked > 0 && <span className="badge" style={{ background: 'rgba(234,179,8,0.18)', color: '#92400E' }}>{unlinked} not linked</span>}
                        {d.users.length === 0 && <span className="badge badge-neutral">No users yet</span>}
                    </h2>
                    <div style={{ ...muted, overflowWrap: 'anywhere' }}>
                        Serial {d.serial_number} · {d.last_seen_at ? `Last seen ${when(d.last_seen_at)}` : 'Never connected'} · {d.punch_count} punch{d.punch_count === 1 ? '' : 'es'}
                        {d.unreadable_count > 0 && <span style={{ color: '#DC2626' }}> · {d.unreadable_count} unreadable</span>}
                    </div>
                </div>
                <div style={{ display: 'flex', gap: '6px', flexWrap: 'wrap' }}>
                    <button className="btn btn-ghost btn-sm" disabled={busy} onClick={() => { const name = prompt('Device name', d.name)?.trim(); if (name && name !== d.name) send('PATCH', API, { id: d.id, name }, 'Device renamed') }}>Rename</button>
                    <button className="btn btn-secondary btn-sm" disabled={busy}
                        onClick={() => (!d.is_active || confirm(`Block “${d.name}”? Its punches will be refused until you allow it again.`)) && send('PATCH', API, { id: d.id, is_active: !d.is_active }, d.is_active ? 'Device blocked' : 'Device allowed')}>
                        {d.is_active ? 'Block' : 'Allow'}
                    </button>
                    {d.punch_count + d.unreadable_count === 0 && (
                        <button className="btn btn-ghost btn-sm" style={{ color: '#DC2626' }} disabled={busy}
                            onClick={() => confirm(`Delete “${d.name}” and its employee links?`) && send('DELETE', `${API}?id=${d.id}`, null, 'Device deleted')}>Delete</button>
                    )}
                </div>
            </div>

            {d.users.map(u => (
                <div key={u.device_user_id} className="bd-row" style={{ display: 'grid', gridTemplateColumns: '130px 1fr minmax(200px, 300px) 80px', gap: '8px', alignItems: 'center', padding: '8px 0', borderTop: '1px solid var(--color-border-light)' }}>
                    <span style={{ fontWeight: 600, fontSize: '0.875rem' }}>User ID {u.device_user_id}</span>
                    <span style={{ display: 'flex', gap: '8px', alignItems: 'center', flexWrap: 'wrap', ...muted }}>
                        {!u.mapping_id && <span className="badge" style={{ background: 'rgba(234,179,8,0.18)', color: '#92400E' }}>Not linked</span>}
                        {u.employee_active === false && <OutBadge />}
                        {u.last_punch ? `${u.punches} punch${u.punches === 1 ? '' : 'es'}, last ${when(u.last_punch)}` : 'No punches yet'}
                    </span>
                    <select className="form-input" style={inputStyle} value={u.employee_id ?? ''} disabled={busy} aria-label={`Employee for User ID ${u.device_user_id}`}
                        onChange={e => {
                            const to = employees.find(x => x.id === e.target.value)
                            if (to && (!u.employee_id || confirm(`Change User ID ${u.device_user_id} from ${u.employee_name} to ${to.name}? All its punches will show under ${to.name}.`))) link(u.device_user_id, to.id)
                        }}>
                        <option value="" disabled>Choose employee…</option>
                        {u.employee_id && !employees.some(e => e.id === u.employee_id) && <option value={u.employee_id}>{u.employee_name}</option>}
                        {employees.filter(e => e.id === u.employee_id || !linkedIds.has(e.id)).map(e => <option key={e.id} value={e.id}>{label(e)}</option>)}
                    </select>
                    {u.mapping_id ? (
                        <button className="btn btn-ghost btn-sm" style={{ color: '#DC2626' }} disabled={busy} aria-label={`Unlink User ID ${u.device_user_id}`}
                            onClick={() => confirm(`Unlink User ID ${u.device_user_id} from ${u.employee_name}? Saved punches are kept.`) && send('DELETE', `/api/biometric/mappings?id=${u.mapping_id}`, null, 'Unlinked')}>Unlink</button>
                    ) : <span />}
                </div>
            ))}

            <form className="bd-row" style={{ display: 'grid', gridTemplateColumns: '130px 1fr 150px', gap: '8px', paddingTop: '14px', marginTop: '6px', borderTop: '1px solid var(--color-border-light)' }}
                onSubmit={async e => {
                    e.preventDefault()
                    const id = add.device_user_id.trim()
                    const existing = d.users.find(u => u.device_user_id === id && u.mapping_id)
                    if (existing && !confirm(`User ID ${id} is already linked to ${existing.employee_name}. Change it?`)) return
                    if (await link(id, add.employee_id)) setAdd({ device_user_id: '', employee_id: '' })
                }}>
                <input className="form-input" style={inputStyle} placeholder="User ID" aria-label={`New User ID on ${d.name}`} autoComplete="off" maxLength={24} value={add.device_user_id} onChange={e => setAdd({ ...add, device_user_id: e.target.value })} />
                <select className="form-input" style={inputStyle} aria-label={`Employee for the new User ID on ${d.name}`} value={add.employee_id} onChange={e => setAdd({ ...add, employee_id: e.target.value })}>
                    <option value="">Choose employee…</option>
                    {employees.filter(e => !linkedIds.has(e.id)).map(e => <option key={e.id} value={e.id}>{label(e)}</option>)}
                </select>
                <button className="btn btn-primary btn-sm" style={{ justifyContent: 'center' }} disabled={busy || !add.device_user_id.trim() || !add.employee_id}>+ Link user</button>
            </form>
        </section>
    )
}
