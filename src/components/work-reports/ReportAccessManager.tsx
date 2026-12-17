'use client'

import { useEffect, useState } from 'react'
import { motion } from 'framer-motion'
import { useToast } from '@/lib/ToastContext'
import { IconSearch, IconChevronRight, IconTrash } from '@/components/icons/Icons'

interface EmployeeOption {
    id: string
    name: string
    employee_id: string | null
    avatar_url: string | null
    designation: string | null
    role?: { level: number | null } | null
}

interface AccessRow { id: string; viewer_id: string; target_id: string }
interface WhatsAppContact { id: string; name: string; phone: string }

function getAvatarColor(name: string) {
    const colors = ['#2563EB', '#1D4ED8', '#1E40AF', '#3B82F6', '#60A5FA', '#1E3A5F', '#172554', '#93C5FD']
    return colors[(name || 'U').charCodeAt(0) % colors.length]
}

const item = { hidden: { opacity: 0, y: 10 }, show: { opacity: 1, y: 0, transition: { duration: 0.3 } } }

// Dedicated tab (next to Work Comparison, Super-Admin-only) for granting per-employee, per-target
// Daily Work Report visibility — e.g. giving "test member 2" the ability to see (and approve)
// only "salary"'s report, not everyone's. This is additive to, and independent of, the blanket
// "Daily Work Report (View All)" permission (still manageable from Members → Edit Member →
// Access → Work) — see work_report_access in prisma/schema.prisma and
// getWorkReportAccessTargets in src/lib/workReports.ts. Expanding an employee's row reveals a
// checklist of every other employee; checking one grants that specific visibility immediately.
export default function ReportAccessManager() {
    const { success: toastSuccess, error: toastError } = useToast()
    const [employees, setEmployees] = useState<EmployeeOption[]>([])
    const [grants, setGrants] = useState<AccessRow[]>([])
    const [loading, setLoading] = useState(true)
    const [expandedId, setExpandedId] = useState<string | null>(null)
    const [savingPairKey, setSavingPairKey] = useState<string | null>(null)
    const [savingAllForViewer, setSavingAllForViewer] = useState<string | null>(null)
    const [search, setSearch] = useState('')

    useEffect(() => {
        let mounted = true
        ;(async () => {
            setLoading(true)
            try {
                const [empRes, accessRes] = await Promise.all([
                    fetch('/api/members?status=active').then(r => r.json()),
                    fetch('/api/work-report-access').then(r => r.json()),
                ])
                if (!mounted) return
                // A Super Admin/Owner already sees and can approve every report by default (see
                // canViewAllWorkReports), so managing their access here is moot — excluded from
                // this list entirely, both as a grantable viewer and as a target to grant.
                if (Array.isArray(empRes)) setEmployees(empRes.filter((e: EmployeeOption) => (e.role?.level ?? 99) > 2))
                if (Array.isArray(accessRes)) setGrants(accessRes)
            } finally {
                if (mounted) setLoading(false)
            }
        })()
        return () => { mounted = false }
    }, [])

    const targetsFor = (viewerId: string) => new Set(grants.filter(g => g.viewer_id === viewerId).map(g => g.target_id))

    // Shared replace-all save used by both a single checkbox toggle and the Select All/Clear All
    // bulk actions — always sends the viewer's complete target list in one call.
    const saveTargets = async (viewerId: string, nextTargets: Set<string>, successMessage: string) => {
        const res = await fetch('/api/work-report-access', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ viewer_id: viewerId, target_ids: [...nextTargets] }),
        })
        if (res.ok) {
            setGrants(prev => {
                const withoutViewer = prev.filter(g => g.viewer_id !== viewerId)
                const rebuilt = [...nextTargets].map(t => ({ id: `${viewerId}:${t}`, viewer_id: viewerId, target_id: t }))
                return [...withoutViewer, ...rebuilt]
            })
            toastSuccess(successMessage)
        } else {
            const err = await res.json().catch(() => ({}))
            toastError(err.error || 'Failed to update access')
        }
    }

    const toggleTarget = async (viewerId: string, targetId: string) => {
        const currentTargets = targetsFor(viewerId)
        const wasGranted = currentTargets.has(targetId)
        const nextTargets = new Set(currentTargets)
        if (wasGranted) nextTargets.delete(targetId); else nextTargets.add(targetId)

        setSavingPairKey(`${viewerId}:${targetId}`)
        try {
            await saveTargets(viewerId, nextTargets, wasGranted ? 'Access removed' : 'Access granted')
        } finally {
            setSavingPairKey(null)
        }
    }

    const selectAllTargets = async (viewerId: string) => {
        const allOtherIds = new Set(employees.filter(e => e.id !== viewerId).map(e => e.id))
        setSavingAllForViewer(viewerId)
        try {
            await saveTargets(viewerId, allOtherIds, 'Access granted to everyone')
        } finally {
            setSavingAllForViewer(null)
        }
    }

    const clearAllTargets = async (viewerId: string) => {
        setSavingAllForViewer(viewerId)
        try {
            await saveTargets(viewerId, new Set(), 'Access cleared')
        } finally {
            setSavingAllForViewer(null)
        }
    }

    const filtered = employees.filter(e => !search || e.name.toLowerCase().includes(search.toLowerCase()) || (e.employee_id || '').toLowerCase().includes(search.toLowerCase()))

    return (
        <motion.div initial="hidden" animate="show" variants={item}>
            <div style={{ marginBottom: '20px' }}>
                <h2 style={{ fontSize: '1.125rem', fontWeight: 700, margin: 0 }}>Daily Work Report — Access</h2>
                <p style={{ fontSize: '0.875rem', color: 'var(--color-text-tertiary)', margin: '4px 0 0', maxWidth: '640px' }}>
                    Pick a person, then choose exactly whose Daily Work Report they can see and approve — e.g. give one employee access to just one other specific person&apos;s report, without opening up everyone else&apos;s. Normally a Member only sees their own report, a Manager also sees Members&apos;, and an Admin also sees Managers&apos;/Members&apos;; this grants a targeted exception on top of that.
                </p>
            </div>

            <div style={{ position: 'relative', width: '280px', marginBottom: '16px' }}>
                <span style={{ position: 'absolute', left: '11px', top: '50%', transform: 'translateY(-50%)', display: 'flex' }}><IconSearch size={15} color="var(--color-text-tertiary)" /></span>
                <input className="form-input" type="text" placeholder="Search employee..." value={search} onChange={e => setSearch(e.target.value)}
                    style={{ paddingLeft: '34px', height: '36px', fontSize: '0.8125rem', width: '100%' }} />
            </div>

            {loading ? (
                <div style={{ fontSize: '0.875rem', color: 'var(--color-text-tertiary)', padding: '24px', textAlign: 'center' }}>Loading...</div>
            ) : (
                <div className="card" style={{ padding: 0, overflow: 'hidden' }}>
                    {filtered.length === 0 ? (
                        <div style={{ fontSize: '0.875rem', color: 'var(--color-text-tertiary)', padding: '24px', textAlign: 'center' }}>No employees match your search.</div>
                    ) : filtered.map((emp, i) => {
                        const isExpanded = expandedId === emp.id
                        const grantedCount = targetsFor(emp.id).size
                        return (
                            <div key={emp.id} style={{ borderBottom: i < filtered.length - 1 ? '1px solid var(--color-border-light)' : 'none' }}>
                                <div
                                    onClick={() => setExpandedId(isExpanded ? null : emp.id)}
                                    style={{ display: 'flex', alignItems: 'center', gap: '12px', padding: '12px 16px', cursor: 'pointer' }}
                                >
                                    <div className="avatar avatar-sm" style={{ background: getAvatarColor(emp.name), overflow: 'hidden', flexShrink: 0 }}>
                                        {emp.avatar_url ? (
                                            <img src={emp.avatar_url} alt="" onError={(e) => { e.currentTarget.style.display = 'none' }} style={{ width: '100%', height: '100%', objectFit: 'cover' }} />
                                        ) : emp.name[0]?.toUpperCase()}
                                    </div>
                                    <div style={{ flex: 1, minWidth: 0 }}>
                                        <div style={{ fontWeight: 600, fontSize: '0.875rem' }}>{emp.name}</div>
                                        <div style={{ fontSize: '0.75rem', color: 'var(--color-text-tertiary)' }}>{emp.designation || emp.employee_id || ''}</div>
                                    </div>
                                    <span style={{
                                        fontSize: '0.75rem', fontWeight: 600, padding: '3px 10px', borderRadius: '999px',
                                        background: grantedCount > 0 ? 'rgba(22,163,74,0.1)' : 'var(--color-bg-secondary)',
                                        color: grantedCount > 0 ? '#16A34A' : 'var(--color-text-tertiary)',
                                    }}>
                                        {grantedCount > 0 ? `${grantedCount} report${grantedCount > 1 ? 's' : ''}` : 'No access'}
                                    </span>
                                    <span style={{ display: 'flex', transform: isExpanded ? 'rotate(90deg)' : 'none', transition: 'transform 0.15s' }}>
                                        <IconChevronRight size={16} color="var(--color-text-tertiary)" />
                                    </span>
                                </div>
                                {isExpanded && (() => {
                                    const otherEmployees = employees.filter(other => other.id !== emp.id)
                                    const allGranted = otherEmployees.length > 0 && otherEmployees.every(other => targetsFor(emp.id).has(other.id))
                                    const isSavingAll = savingAllForViewer === emp.id
                                    return (
                                        <div style={{ padding: '4px 16px 14px 52px', display: 'flex', flexDirection: 'column', gap: '2px' }}>
                                            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', margin: '4px 0 8px' }}>
                                                <div style={{ fontSize: '0.75rem', color: 'var(--color-text-tertiary)' }}>
                                                    Reports {emp.name} can see and approve:
                                                </div>
                                                <button
                                                    className="btn btn-sm btn-secondary"
                                                    disabled={isSavingAll || otherEmployees.length === 0}
                                                    onClick={() => allGranted ? clearAllTargets(emp.id) : selectAllTargets(emp.id)}
                                                    style={{ fontSize: '0.75rem', padding: '4px 10px', height: 'auto' }}
                                                >
                                                    {isSavingAll ? 'Saving...' : allGranted ? 'Clear All' : 'Select All'}
                                                </button>
                                            </div>
                                            {otherEmployees.map(other => {
                                                const checked = targetsFor(emp.id).has(other.id)
                                                const pairKey = `${emp.id}:${other.id}`
                                                const isSaving = savingPairKey === pairKey || isSavingAll
                                                return (
                                                    <label key={other.id} style={{ display: 'flex', alignItems: 'center', gap: '10px', padding: '6px 4px', fontSize: '0.8125rem', cursor: isSaving ? 'wait' : 'pointer', opacity: isSaving ? 0.6 : 1 }}>
                                                        <input
                                                            type="checkbox"
                                                            checked={checked}
                                                            disabled={isSaving}
                                                            onChange={() => toggleTarget(emp.id, other.id)}
                                                            style={{ width: '15px', height: '15px', cursor: 'pointer' }}
                                                        />
                                                        <span>{other.name}</span>
                                                        <span style={{ color: 'var(--color-text-tertiary)' }}>{other.designation || other.employee_id || ''}</span>
                                                    </label>
                                                )
                                            })}
                                        </div>
                                    )
                                })()}
                            </div>
                        )
                    })}
                </div>
            )}

            <WhatsAppContacts />
        </motion.div>
    )
}

// Who a Daily Work Report can be sent to on WhatsApp (the "Send on WhatsApp" menu in a report).
function WhatsAppContacts() {
    const { success: toastSuccess, error: toastError } = useToast()
    const [contacts, setContacts] = useState<WhatsAppContact[]>([])
    const [name, setName] = useState('')
    const [phone, setPhone] = useState('')
    const [saving, setSaving] = useState(false)

    useEffect(() => {
        fetch('/api/work-report-contacts').then(r => r.ok ? r.json() : []).then(rows => { if (Array.isArray(rows)) setContacts(rows) }).catch(() => {})
    }, [])

    const addContact = async (e: React.FormEvent) => {
        e.preventDefault()
        setSaving(true)
        try {
            const res = await fetch('/api/work-report-contacts', {
                method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ name, phone }),
            })
            const data = await res.json().catch(() => ({}))
            if (res.ok) {
                setContacts(prev => [...prev, data])
                setName(''); setPhone('')
                toastSuccess('WhatsApp contact added')
            } else toastError(data.error || 'Failed to add contact')
        } finally {
            setSaving(false)
        }
    }

    const removeContact = async (contact: WhatsAppContact) => {
        if (!confirm(`Remove ${contact.name}?`)) return
        const res = await fetch(`/api/work-report-contacts?id=${contact.id}`, { method: 'DELETE' })
        if (res.ok) {
            setContacts(prev => prev.filter(c => c.id !== contact.id))
            toastSuccess('WhatsApp contact removed')
        } else toastError('Failed to remove contact')
    }

    return (
        <div style={{ marginTop: '28px' }}>
            <h2 style={{ fontSize: '1.125rem', fontWeight: 700, margin: 0 }}>Send Report on WhatsApp — Contacts</h2>
            <p style={{ fontSize: '0.875rem', color: 'var(--color-text-tertiary)', margin: '4px 0 16px', maxWidth: '640px' }}>
                These names appear in the &quot;Send on WhatsApp&quot; menu of a Daily Work Report. Choosing one opens WhatsApp to that number with the report title and the numbered report.
            </p>
            <div className="card" style={{ padding: 0, overflow: 'hidden' }}>
                {contacts.length === 0 ? (
                    <div style={{ fontSize: '0.875rem', color: 'var(--color-text-tertiary)', padding: '16px', textAlign: 'center' }}>No contacts yet.</div>
                ) : contacts.map((c, i) => (
                    <div key={c.id} style={{ display: 'flex', alignItems: 'center', gap: '12px', padding: '10px 16px', borderBottom: i < contacts.length - 1 ? '1px solid var(--color-border-light)' : 'none' }}>
                        <div style={{ flex: 1, minWidth: 0 }}>
                            <div style={{ fontWeight: 600, fontSize: '0.875rem' }}>{c.name}</div>
                            <div style={{ fontSize: '0.75rem', color: 'var(--color-text-tertiary)' }}>{c.phone.startsWith('880') ? c.phone.slice(2) : c.phone}</div>
                        </div>
                        <button className="btn btn-ghost btn-sm" title="Remove" onClick={() => removeContact(c)} style={{ color: '#DC2626' }}>
                            <IconTrash size={15} color="#DC2626" />
                        </button>
                    </div>
                ))}
                <form onSubmit={addContact} style={{ display: 'flex', gap: '8px', padding: '12px 16px', borderTop: '1px solid var(--color-border-light)', flexWrap: 'wrap' }}>
                    <input className="form-input" type="text" placeholder="Name, e.g. CEO or Manager (Masud)" value={name} onChange={e => setName(e.target.value)} required maxLength={80}
                        style={{ flex: '1 1 200px', height: '36px', fontSize: '0.8125rem' }} />
                    <input className="form-input" type="tel" inputMode="numeric" pattern="01[0-9]{9}" maxLength={11} title="11-digit number starting with 01"
                        placeholder="WhatsApp number, e.g. 01712345678" value={phone} onChange={e => { const d = e.target.value.replace(/\D/g, ''); setPhone((d.startsWith('8801') ? d.slice(2) : d).slice(0, 11)) }} required
                        style={{ flex: '1 1 200px', height: '36px', fontSize: '0.8125rem' }} />
                    <button className="btn btn-primary btn-sm" type="submit" disabled={saving}>{saving ? 'Adding...' : 'Add'}</button>
                </form>
            </div>
        </div>
    )
}
