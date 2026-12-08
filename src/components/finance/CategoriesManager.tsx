'use client'

import React, { useState, useEffect } from 'react'
import { motion, AnimatePresence } from 'framer-motion'
import { useToast } from '@/lib/ToastContext'
import LoadingSpinner from '@/components/finance/LoadingSpinner'

interface Category {
    id: string
    name: string
    type: 'income' | 'expense'
    parent_id: string | null
    /** How many expenses / income entries use this name, and their total. */
    usage_count?: number
    usage_amount?: number
    /** Used by the system (payroll, advances, refunds, order advance…) — can't rename or delete. */
    locked?: boolean
}

const tk = (n: number) => `৳${Math.round(n).toLocaleString('en-IN')}`

const EditIcon = () => <svg width="13" height="13" viewBox="0 0 20 20" fill="currentColor" aria-hidden="true"><path d="M13.586 3.586a2 2 0 112.828 2.828l-.793.793-2.828-2.828.793-.793zM11.379 5.793L3 14.172V17h2.828l8.38-8.379-2.83-2.828z" /></svg>
const DeleteIcon = () => <svg width="13" height="13" viewBox="0 0 20 20" fill="currentColor" aria-hidden="true"><path fillRule="evenodd" d="M9 2a1 1 0 00-.894.553L7.382 4H4a1 1 0 000 2v10a2 2 0 002 2h8a2 2 0 002-2V6a1 1 0 100-2h-3.382l-.724-1.447A1 1 0 0011 2H9zM7 8a1 1 0 012 0v6a1 1 0 11-2 0V8zm5-1a1 1 0 00-1 1v6a1 1 0 102 0V8a1 1 0 00-1-1z" clipRule="evenodd" /></svg>
const LockIcon = () => <svg width="11" height="11" viewBox="0 0 20 20" fill="currentColor" aria-hidden="true"><path fillRule="evenodd" d="M5 9V7a5 5 0 0110 0v2a2 2 0 012 2v5a2 2 0 01-2 2H5a2 2 0 01-2-2v-5a2 2 0 012-2zm8-2v2H7V7a3 3 0 016 0z" clipRule="evenodd" /></svg>

interface Props {
    /** Renaming moves every entry to the new name, so it's Super Admin only (matches the API). */
    canEdit?: boolean
}

export default function CategoriesManager({ canEdit = false }: Props) {
    const toast = useToast()
    const [categories, setCategories] = useState<Category[]>([])
    const [loading, setLoading] = useState(true)
    const [showModal, setShowModal] = useState(false)
    const [editing, setEditing] = useState<Category | null>(null)
    const [form, setForm] = useState({ name: '', type: 'expense', parent_id: '' })
    const [saving, setSaving] = useState(false)
    const [search, setSearch] = useState('')

    const fetchCategories = async () => {
        const res = await fetch('/api/finance/categories')
        if (res.ok) setCategories(await res.json())
        setLoading(false)
    }

    useEffect(() => {
        fetch('/api/finance/categories')
            .then(r => (r.ok ? r.json() : []))
            .then(setCategories)
            .catch(() => { /* list stays empty */ })
            .finally(() => setLoading(false))
    }, [])

    const openAdd = () => { setEditing(null); setForm({ name: '', type: 'expense', parent_id: '' }); setShowModal(true) }
    const openEdit = (c: Category) => { setEditing(c); setForm({ name: c.name, type: c.type, parent_id: c.parent_id || '' }); setShowModal(true) }

    const handleSave = async () => {
        if (editing && form.name.trim() !== editing.name && (editing.usage_count || 0) > 0 &&
            !confirm(`Rename "${editing.name}" to "${form.name.trim()}"? Its ${editing.usage_count} ${editing.usage_count === 1 ? 'entry' : 'entries'} will move to the new name.`)) return
        setSaving(true)
        const res = await fetch('/api/finance/categories', {
            method: editing ? 'PUT' : 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
                ...(editing ? { id: editing.id } : {}),
                name: form.name.trim(),
                type: form.type,
                parent_id: form.parent_id || null,
            })
        })
        setSaving(false)
        if (res.ok) {
            toast.success(editing ? 'Category updated' : 'Category added')
            setShowModal(false)
            setEditing(null)
            setForm({ name: '', type: 'expense', parent_id: '' })
            fetchCategories()
        } else {
            toast.error((await res.json().catch(() => null))?.error || 'Could not save the category')
        }
    }

    const handleDelete = async (c: Category) => {
        if (!confirm(`Delete "${c.name}"?`)) return
        const res = await fetch(`/api/finance/categories?id=${c.id}`, { method: 'DELETE' })
        if (res.ok) { toast.success('Category deleted'); fetchCategories() }
        else toast.error((await res.json().catch(() => null))?.error || 'Could not delete the category')
    }

    const q = search.trim().toLowerCase()
    const matches = (c: Category) => !q || c.name.toLowerCase().includes(q)

    if (loading) return <LoadingSpinner label="Loading categories…" />

    const iconBtn = (color?: string): React.CSSProperties => ({ padding: '4px', color: color || 'var(--color-text-secondary)' })

    const renderColumn = (type: 'expense' | 'income', title: string, dot: string) => {
        const list = categories.filter(c => c.type === type)
        const parents = list.filter(c => !c.parent_id && (matches(c) || list.some(s => s.parent_id === c.id && matches(s))))
        return (
            <div>
                <h3 style={{ display: 'flex', alignItems: 'center', gap: '8px', fontSize: '1.125rem', marginBottom: '16px' }}>
                    <span style={{ width: '8px', height: '8px', borderRadius: '50%', background: dot }}></span>
                    {title}
                    <span style={{ fontSize: '0.8125rem', fontWeight: 600, color: 'var(--color-text-tertiary)' }}>{list.length}</span>
                </h3>
                {parents.length === 0 && <div style={{ fontSize: '0.875rem', color: 'var(--color-text-tertiary)' }}>No categories{q ? ' match your search' : ''}.</div>}
                <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(220px, 1fr))', gap: '12px' }}>
                    {parents.map(parent => {
                        const subs = list.filter(c => c.parent_id === parent.id)
                        return (
                            <div key={parent.id} style={{ background: '#fff', padding: '14px 16px', borderRadius: '14px', border: '1px solid var(--color-border-light)', boxShadow: '0 1px 3px rgba(0,0,0,0.02)' }}>
                                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: '6px' }}>
                                    <h4 style={{ margin: '0 0 4px', fontWeight: 700, fontSize: '0.9375rem' }}>{parent.name}</h4>
                                    {parent.locked ? (
                                        <span title="Used by the system — can't be renamed or deleted" style={{ display: 'inline-flex', alignItems: 'center', gap: '3px', fontSize: '0.625rem', fontWeight: 700, color: '#4338CA', background: 'rgba(67,56,202,0.08)', padding: '2px 6px', borderRadius: '999px', whiteSpace: 'nowrap' }}>
                                            <LockIcon /> System
                                        </span>
                                    ) : (
                                        <div style={{ display: 'flex', gap: '2px', flexShrink: 0 }}>
                                            {canEdit && <button className="btn btn-ghost btn-sm" onClick={() => openEdit(parent)} style={iconBtn()} title="Edit"><EditIcon /></button>}
                                            <button className="btn btn-ghost btn-sm" onClick={() => handleDelete(parent)} style={iconBtn('#DC2626')} title="Delete"><DeleteIcon /></button>
                                        </div>
                                    )}
                                </div>
                                <p style={{ fontSize: '0.8125rem', color: 'var(--color-text-tertiary)', margin: subs.length ? '0 0 10px' : 0 }}>
                                    {parent.usage_count ? `${parent.usage_count} ${parent.usage_count === 1 ? 'entry' : 'entries'} · ${tk(parent.usage_amount || 0)}` : 'Not used yet'}
                                    {subs.length > 0 && ` · ${subs.length} sub`}
                                </p>
                                {subs.length > 0 && (
                                    <div style={{ display: 'flex', flexWrap: 'wrap', gap: '6px' }}>
                                        {subs.map(sub => (
                                            <span key={sub.id} title={sub.usage_count ? `${sub.usage_count} entries · ${tk(sub.usage_amount || 0)}` : 'Not used yet'}
                                                style={{ fontSize: '0.75rem', padding: '3px 8px', background: 'var(--color-surface-hover)', borderRadius: '20px', border: '1px solid var(--color-border-light)', display: 'flex', alignItems: 'center', gap: '4px' }}>
                                                {sub.name}
                                                {!sub.locked && canEdit && <button onClick={() => openEdit(sub)} title="Edit" style={{ background: 'none', border: 'none', cursor: 'pointer', padding: 0, color: 'var(--color-text-tertiary)', display: 'flex' }}><EditIcon /></button>}
                                                {!sub.locked && <button onClick={() => handleDelete(sub)} title="Delete" style={{ background: 'none', border: 'none', cursor: 'pointer', padding: 0, color: 'var(--color-text-tertiary)' }}>&times;</button>}
                                            </span>
                                        ))}
                                    </div>
                                )}
                            </div>
                        )
                    })}
                </div>
            </div>
        )
    }

    return (
        <div style={{ padding: '24px' }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '12px', flexWrap: 'wrap', marginBottom: '24px' }}>
                <div>
                    <h1 style={{ fontSize: '1.5rem', fontWeight: 700, margin: '0 0 8px' }}>Categories</h1>
                    <p style={{ color: 'var(--color-text-secondary)', margin: 0 }}>Manage income and expense categories with subcategories</p>
                </div>
                <div style={{ display: 'flex', gap: '8px', alignItems: 'center' }}>
                    <input className="form-input" style={{ width: '220px' }} placeholder="Search categories…" value={search} onChange={e => setSearch(e.target.value)} aria-label="Search categories" />
                    <button className="btn" style={{ background: '#10B981', color: '#fff', border: 'none', whiteSpace: 'nowrap' }} onClick={openAdd}>
                        + Add Category
                    </button>
                </div>
            </div>

            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(400px, 1fr))', gap: '32px' }}>
                {renderColumn('expense', 'Expense Categories', '#DC2626')}
                {renderColumn('income', 'Income Categories', '#10B981')}
            </div>

            <AnimatePresence>
                {showModal && (
                    <motion.div className="modal-overlay" initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }} onClick={() => setShowModal(false)}>
                        <motion.div className="modal" initial={{ opacity: 0, scale: 0.95, y: 20 }} animate={{ opacity: 1, scale: 1, y: 0 }} exit={{ opacity: 0, scale: 0.95, y: 20 }}
                            onClick={e => e.stopPropagation()} style={{ maxWidth: '400px', width: '100%' }}>
                            <div className="modal-header">
                                <h2 className="modal-title">{editing ? 'Edit Category' : 'Add Category'}</h2>
                                <button className="btn btn-ghost btn-sm" onClick={() => setShowModal(false)}>&times;</button>
                            </div>
                            <div className="modal-body" style={{ display: 'flex', flexDirection: 'column', gap: '14px' }}>
                                <div className="form-group">
                                    <label className="form-label">Name</label>
                                    <input className="form-input" value={form.name} onChange={e => setForm({ ...form, name: e.target.value })} placeholder="e.g. Server, Software" />
                                    {editing && (editing.usage_count || 0) > 0 && (
                                        <div style={{ fontSize: '0.75rem', color: 'var(--color-text-tertiary)', marginTop: '4px' }}>
                                            Renaming moves its {editing.usage_count} {editing.usage_count === 1 ? 'entry' : 'entries'} to the new name.
                                        </div>
                                    )}
                                </div>
                                <div className="form-group">
                                    <label className="form-label">Type</label>
                                    <select className="form-input" value={form.type} disabled={!!editing} onChange={e => setForm({ ...form, type: e.target.value as 'income' | 'expense', parent_id: '' })}>
                                        <option value="expense">Expense</option>
                                        <option value="income">Income</option>
                                    </select>
                                </div>
                                <div className="form-group">
                                    <label className="form-label">Parent Category (Optional)</label>
                                    <select className="form-input" value={form.parent_id} onChange={e => setForm({ ...form, parent_id: e.target.value })}>
                                        <option value="">None (Top-level)</option>
                                        {categories.filter(c => c.type === form.type && !c.parent_id && c.id !== editing?.id).map(c => (
                                            <option key={c.id} value={c.id}>{c.name}</option>
                                        ))}
                                    </select>
                                </div>
                            </div>
                            <div className="modal-footer">
                                <button className="btn btn-secondary btn-sm" onClick={() => setShowModal(false)}>Cancel</button>
                                <button className="btn btn-sm" style={{ background: '#10B981', color: '#fff', border: 'none' }} onClick={handleSave} disabled={saving || !form.name.trim()}>
                                    {saving ? 'Saving...' : 'Save Category'}
                                </button>
                            </div>
                        </motion.div>
                    </motion.div>
                )}
            </AnimatePresence>
        </div>
    )
}
