'use client'

import { useCallback, useEffect, useMemo, useState } from 'react'
import Link from 'next/link'
import { useToast } from '@/lib/ToastContext'

// Settings → Expense Categories: the cost groups used by Finance → Expenses → Overview.
// Each group is a business cost, owner/family or salary advance; each category sits in one
// group and can carry a monthly budget. New categories added here also appear in the
// Add Expense form.

type Kind = 'business' | 'family' | 'advance'
interface Group { id: string; name: string; kind: Kind; color: string }
interface Category { id: string; name: string; group_id: string | null; monthly_budget: number | null; is_active: boolean }
interface Config { groups: Group[]; categories: Category[]; used: { name: string; count: number }[]; configurable: boolean; canEdit: boolean }

const KINDS: { value: Kind; label: string; hint: string }[] = [
    { value: 'business', label: 'Business cost', hint: 'Counts in Business expense and Profit & Loss' },
    { value: 'family', label: 'Owner / Family', hint: 'Owner drawing — not a business cost' },
    { value: 'advance', label: 'Salary advance / loan', hint: 'Recovered from salary later' },
]

export default function ExpenseCategoriesSettings() {
    const toast = useToast()
    const [cfg, setCfg] = useState<Config | null>(null)
    const [loading, setLoading] = useState(true)
    const [newGroup, setNewGroup] = useState({ name: '', kind: 'business' as Kind, color: '#0F766E' })
    const [newCat, setNewCat] = useState({ name: '', group_id: '', monthly_budget: '' })
    const [busy, setBusy] = useState(false)

    const load = useCallback(async () => {
        try {
            const res = await fetch('/api/finance/expense-groups')
            if (res.ok) setCfg(await res.json())
        } catch { /* ignore */ }
        finally { setLoading(false) }
    }, [])
    useEffect(() => {
        let cancelled = false
        fetch('/api/finance/expense-groups').then(r => (r.ok ? r.json() : null))
            .then(d => { if (!cancelled && d) setCfg(d) }).catch(() => { /* ignore */ })
            .finally(() => { if (!cancelled) setLoading(false) })
        return () => { cancelled = true }
    }, [])

    const send = async (body: Record<string, unknown>, ok?: string) => {
        setBusy(true)
        try {
            const res = await fetch('/api/finance/expense-groups', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) })
            if (!res.ok) { const e = await res.json().catch(() => ({})); toast.error(e.error || 'Could not save'); return false }
            if (ok) toast.success(ok)
            await load()
            return true
        } catch { toast.error('Could not save'); return false }
        finally { setBusy(false) }
    }

    const usedCount = useMemo(() => Object.fromEntries((cfg?.used ?? []).map(u => [u.name, u.count])), [cfg])
    const unplaced = useMemo(() => {
        if (!cfg) return []
        const known = new Set(cfg.categories.map(c => c.name))
        return cfg.used.filter(u => !known.has(u.name))
    }, [cfg])

    if (loading) return null
    if (!cfg) return <div className="card" style={{ padding: '32px', textAlign: 'center' }}>Could not load expense categories.</div>

    const editable = cfg.canEdit && cfg.configurable
    const inputStyle = { minHeight: '38px' }

    return (
        <div style={{ display: 'flex', flexDirection: 'column', gap: '20px', maxWidth: '1100px' }}>
            <div className="page-header">
                <div>
                    <h1 className="page-title">Expense Categories</h1>
                    <p className="page-subtitle">Choose which categories are business costs, owner / family, or salary advance. Used by Finance → Expenses → Overview.</p>
                </div>
                <Link href="/expenses" className="btn btn-secondary btn-sm">Back to Expenses</Link>
            </div>

            {!cfg.configurable && (
                <div className="card" style={{ padding: '14px 16px', background: 'rgba(234,179,8,0.1)', color: '#92400E', fontSize: '0.875rem' }}>
                    Showing the default setup. To edit it, run the latest database migration (<code>npx prisma migrate deploy</code>).
                </div>
            )}
            {cfg.configurable && !cfg.canEdit && (
                <div className="card" style={{ padding: '14px 16px', fontSize: '0.875rem', color: 'var(--color-text-secondary)' }}>Only a Super Admin can change these settings.</div>
            )}

            {/* Groups */}
            <section className="card" style={{ padding: '20px' }}>
                <h2 style={{ margin: '0 0 4px', fontSize: '1.0625rem', fontWeight: 700 }}>Cost groups</h2>
                <p style={{ margin: '0 0 14px', fontSize: '0.8125rem', color: 'var(--color-text-tertiary)' }}>
                    Business groups make up “Where business money goes”. Owner / Family and Salary advance groups get their own card.
                </p>
                <div style={{ display: 'flex', flexDirection: 'column', gap: '8px' }}>
                    {cfg.groups.map(g => (
                        <div key={g.id} style={{ display: 'grid', gridTemplateColumns: '44px minmax(160px, 1fr) 220px 90px 40px', gap: '8px', alignItems: 'center' }} className="ec-row">
                            <input type="color" aria-label={`${g.name} colour`} defaultValue={g.color} disabled={!editable}
                                onBlur={e => e.target.value !== g.color && send({ action: 'updateGroup', id: g.id, color: e.target.value })}
                                style={{ width: '40px', height: '38px', border: '1px solid var(--color-border-light)', borderRadius: '8px', padding: '2px', background: 'transparent' }} />
                            <input className="form-input" style={inputStyle} defaultValue={g.name} disabled={!editable} aria-label="Group name"
                                onBlur={e => e.target.value.trim() && e.target.value.trim() !== g.name && send({ action: 'updateGroup', id: g.id, name: e.target.value })} />
                            <select className="form-input" style={inputStyle} value={g.kind} disabled={!editable} aria-label="Group type"
                                onChange={e => send({ action: 'updateGroup', id: g.id, kind: e.target.value })}>
                                {KINDS.map(k => <option key={k.value} value={k.value}>{k.label}</option>)}
                            </select>
                            <span style={{ fontSize: '0.75rem', color: 'var(--color-text-tertiary)' }}>
                                {cfg.categories.filter(c => c.group_id === g.id).length} categories
                            </span>
                            {editable && (
                                <button className="btn btn-ghost btn-sm" title="Delete group" aria-label={`Delete ${g.name}`} style={{ color: '#DC2626', padding: '4px' }} disabled={busy}
                                    onClick={() => confirm(`Delete the group “${g.name}”? Its categories stay, but without a group.`) && send({ action: 'deleteGroup', id: g.id }, 'Group deleted')}>
                                    <svg width="14" height="14" viewBox="0 0 20 20" fill="currentColor"><path fillRule="evenodd" d="M9 2a1 1 0 00-.894.553L7.382 4H4a1 1 0 000 2v10a2 2 0 002 2h8a2 2 0 002-2V6a1 1 0 100-2h-3.382l-.724-1.447A1 1 0 0011 2H9zM7 8a1 1 0 012 0v6a1 1 0 11-2 0V8zm5-1a1 1 0 00-1 1v6a1 1 0 102 0V8a1 1 0 00-1-1z" clipRule="evenodd" /></svg>
                                </button>
                            )}
                        </div>
                    ))}
                </div>
                {editable && (
                    <div style={{ display: 'grid', gridTemplateColumns: '44px minmax(160px, 1fr) 220px 130px', gap: '8px', alignItems: 'center', marginTop: '14px', paddingTop: '14px', borderTop: '1px solid var(--color-border-light)' }} className="ec-row">
                        <input type="color" aria-label="New group colour" value={newGroup.color} onChange={e => setNewGroup({ ...newGroup, color: e.target.value })}
                            style={{ width: '40px', height: '38px', border: '1px solid var(--color-border-light)', borderRadius: '8px', padding: '2px', background: 'transparent' }} />
                        <input className="form-input" style={inputStyle} placeholder="New group name, e.g. Warehouse" value={newGroup.name} onChange={e => setNewGroup({ ...newGroup, name: e.target.value })} aria-label="New group name" />
                        <select className="form-input" style={inputStyle} value={newGroup.kind} onChange={e => setNewGroup({ ...newGroup, kind: e.target.value as Kind })} aria-label="New group type">
                            {KINDS.map(k => <option key={k.value} value={k.value}>{k.label}</option>)}
                        </select>
                        <button className="btn btn-primary btn-sm" disabled={busy || !newGroup.name.trim()}
                            onClick={async () => { if (await send({ action: 'addGroup', ...newGroup }, 'Group added')) setNewGroup({ name: '', kind: 'business', color: '#0F766E' }) }}>
                            + Add group
                        </button>
                    </div>
                )}
            </section>

            {/* Categories not yet in a group */}
            {unplaced.length > 0 && (
                <section className="card" style={{ padding: '20px', border: '1px solid rgba(234,179,8,0.45)' }}>
                    <h2 style={{ margin: '0 0 4px', fontSize: '1.0625rem', fontWeight: 700 }}>Used on expenses but not in a group ({unplaced.length})</h2>
                    <p style={{ margin: '0 0 12px', fontSize: '0.8125rem', color: 'var(--color-text-tertiary)' }}>These show as “Not in a group” in the Expense Hub until you place them.</p>
                    <div style={{ display: 'flex', flexDirection: 'column', gap: '8px' }}>
                        {unplaced.map(u => (
                            <div key={u.name} style={{ display: 'grid', gridTemplateColumns: 'minmax(160px, 1fr) 90px 240px', gap: '8px', alignItems: 'center' }} className="ec-row">
                                <span style={{ fontWeight: 600 }}>{u.name}</span>
                                <span style={{ fontSize: '0.75rem', color: 'var(--color-text-tertiary)' }}>{u.count} entries</span>
                                <select className="form-input" style={inputStyle} defaultValue="" disabled={!editable || busy} aria-label={`Group for ${u.name}`}
                                    onChange={e => e.target.value && send({ action: 'addCategory', name: u.name, group_id: e.target.value }, `${u.name} placed`)}>
                                    <option value="">Put in group…</option>
                                    {cfg.groups.map(g => <option key={g.id} value={g.id}>{g.name}</option>)}
                                </select>
                            </div>
                        ))}
                    </div>
                </section>
            )}

            {/* Categories */}
            <section className="card" style={{ padding: '20px' }}>
                <h2 style={{ margin: '0 0 4px', fontSize: '1.0625rem', fontWeight: 700 }}>Categories</h2>
                <p style={{ margin: '0 0 14px', fontSize: '0.8125rem', color: 'var(--color-text-tertiary)' }}>
                    Monthly budget is optional; the Expense Hub warns when a category reaches it. Hidden categories no longer show in the Add Expense form (built-in ones always do).
                </p>
                {editable && (
                    <div style={{ display: 'grid', gridTemplateColumns: 'minmax(160px, 1fr) 220px 150px 130px', gap: '8px', alignItems: 'center', marginBottom: '14px' }} className="ec-row">
                        <input className="form-input" style={inputStyle} placeholder="New category, e.g. Packaging" value={newCat.name} onChange={e => setNewCat({ ...newCat, name: e.target.value })} aria-label="New category name" />
                        <select className="form-input" style={inputStyle} value={newCat.group_id} onChange={e => setNewCat({ ...newCat, group_id: e.target.value })} aria-label="New category group">
                            <option value="">Choose group…</option>
                            {cfg.groups.map(g => <option key={g.id} value={g.id}>{g.name}</option>)}
                        </select>
                        <input className="form-input" style={inputStyle} type="number" min="0" placeholder="Budget ৳ (optional)" value={newCat.monthly_budget} onChange={e => setNewCat({ ...newCat, monthly_budget: e.target.value })} aria-label="New category monthly budget" />
                        <button className="btn btn-primary btn-sm" disabled={busy || !newCat.name.trim() || !newCat.group_id}
                            onClick={async () => { if (await send({ action: 'addCategory', ...newCat }, 'Category added')) setNewCat({ name: '', group_id: '', monthly_budget: '' }) }}>
                            + Add category
                        </button>
                    </div>
                )}
                {cfg.groups.map(g => {
                    const cats = cfg.categories.filter(c => c.group_id === g.id)
                    return (
                        <div key={g.id} style={{ marginTop: '12px' }}>
                            <div style={{ display: 'flex', alignItems: 'center', gap: '8px', fontSize: '0.75rem', fontWeight: 700, letterSpacing: '0.05em', textTransform: 'uppercase', color: 'var(--color-text-tertiary)', marginBottom: '6px' }}>
                                <span style={{ width: 10, height: 10, borderRadius: 3, background: g.color }} />{g.name}
                                <span style={{ fontWeight: 600, textTransform: 'none', letterSpacing: 0 }}>· {KINDS.find(k => k.value === g.kind)?.label}</span>
                            </div>
                            {cats.length === 0 && <div style={{ fontSize: '0.8125rem', color: 'var(--color-text-tertiary)', padding: '4px 0 8px' }}>No categories yet.</div>}
                            {cats.map(c => <CategoryRow key={c.id} c={c} groups={cfg.groups} used={usedCount[c.name] || 0} editable={editable} busy={busy} send={send} />)}
                        </div>
                    )
                })}
                {cfg.categories.some(c => !c.group_id || !cfg.groups.some(g => g.id === c.group_id)) && (
                    <div style={{ marginTop: '12px' }}>
                        <div style={{ fontSize: '0.75rem', fontWeight: 700, letterSpacing: '0.05em', textTransform: 'uppercase', color: '#92400E', marginBottom: '6px' }}>Not in a group</div>
                        {cfg.categories.filter(c => !c.group_id || !cfg.groups.some(g => g.id === c.group_id)).map(c =>
                            <CategoryRow key={c.id} c={c} groups={cfg.groups} used={usedCount[c.name] || 0} editable={editable} busy={busy} send={send} />)}
                    </div>
                )}
            </section>
            <style>{`@media (max-width: 760px) { .ec-row { grid-template-columns: 1fr !important; } }`}</style>
        </div>
    )
}

function CategoryRow({ c, groups, used, editable, busy, send }: {
    c: Category; groups: Group[]; used: number; editable: boolean; busy: boolean
    send: (body: Record<string, unknown>, ok?: string) => Promise<boolean>
}) {
    return (
        <div style={{ display: 'grid', gridTemplateColumns: 'minmax(160px, 1fr) 220px 150px 90px 80px', gap: '8px', alignItems: 'center', padding: '6px 0', borderTop: '1px solid var(--color-border-light)', opacity: c.is_active ? 1 : 0.55 }} className="ec-row">
            <span style={{ fontWeight: 600, fontSize: '0.875rem' }}>{c.name}{!c.is_active && <span style={{ fontWeight: 500, color: 'var(--color-text-tertiary)' }}> (hidden)</span>}</span>
            <select className="form-input" style={{ minHeight: '36px' }} value={c.group_id || ''} disabled={!editable || busy} aria-label={`Group for ${c.name}`}
                onChange={e => send({ action: 'updateCategory', id: c.id, group_id: e.target.value })}>
                <option value="">No group</option>
                {groups.map(g => <option key={g.id} value={g.id}>{g.name}</option>)}
            </select>
            <input className="form-input" style={{ minHeight: '36px' }} type="number" min="0" placeholder="No budget" defaultValue={c.monthly_budget ?? ''} disabled={!editable} aria-label={`Monthly budget for ${c.name}`}
                onBlur={e => { const v = e.target.value; if ((v === '' ? null : Number(v)) !== c.monthly_budget) send({ action: 'updateCategory', id: c.id, monthly_budget: v }, 'Budget saved') }} />
            <span style={{ fontSize: '0.75rem', color: 'var(--color-text-tertiary)' }}>{used} entries</span>
            {editable ? (
                <div style={{ display: 'flex', gap: '2px' }}>
                    <button className="btn btn-ghost btn-sm" style={{ padding: '4px 6px', fontSize: '0.75rem' }} disabled={busy}
                        onClick={() => send({ action: 'updateCategory', id: c.id, is_active: !c.is_active })}>{c.is_active ? 'Hide' : 'Show'}</button>
                    {used === 0 && (
                        <button className="btn btn-ghost btn-sm" title="Delete" aria-label={`Delete ${c.name}`} style={{ padding: '4px', color: '#DC2626' }} disabled={busy}
                            onClick={() => confirm(`Delete the category “${c.name}”?`) && send({ action: 'deleteCategory', id: c.id }, 'Category deleted')}>
                            <svg width="13" height="13" viewBox="0 0 20 20" fill="currentColor"><path fillRule="evenodd" d="M9 2a1 1 0 00-.894.553L7.382 4H4a1 1 0 000 2v10a2 2 0 002 2h8a2 2 0 002-2V6a1 1 0 100-2h-3.382l-.724-1.447A1 1 0 0011 2H9zM7 8a1 1 0 012 0v6a1 1 0 11-2 0V8zm5-1a1 1 0 00-1 1v6a1 1 0 102 0V8a1 1 0 00-1-1z" clipRule="evenodd" /></svg>
                        </button>
                    )}
                </div>
            ) : <span />}
        </div>
    )
}
