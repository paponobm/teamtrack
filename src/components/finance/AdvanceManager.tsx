'use client'

import { useState, useEffect, useCallback } from 'react'
import { motion, AnimatePresence } from 'framer-motion'
import { useToast } from '@/lib/ToastContext'
import { getLocalDateString, getWeekRange, getMonthRange } from '@/lib/dateRange'
import {
    IconWallet, IconUsers, IconPlus, IconX, IconBanknote, IconCheckCircle, IconClock,
    IconSearch, IconEdit, IconTrash, IconChevronLeft, IconChevronRight, IconCalendar, IconPrinter, IconTrendingUp,
} from '@/components/icons/Icons'
import LoadingSpinner from '@/components/finance/LoadingSpinner'
import { useLiveRefresh } from '@/lib/useLiveRefresh'

interface Advance {
    id: string
    employee_id: string
    amount: number
    advance_date: string
    note: string | null
    payment_status: 'Paid' | 'Unpaid'
    created_at: string
    employee: { id: string; name: string; employee_id: string | null; avatar_url: string | null } | null
    created_by_employee: { id: string; name: string } | null
    /** Whose money the linked expense is recorded under (a fund holder → their Manager Fund). */
    paid_from_id?: string | null
}

// A manual/off-cycle salary disbursement (Finance Hub "Salary" tab) — structurally identical
// to Advance, minus payment_status: this money is never repaid by the employee, so there's
// nothing to track beyond who/how much/when (see src/lib/salaryPayments.ts).
interface SalaryPayment {
    id: string
    employee_id: string
    amount: number
    payment_date: string
    note: string | null
    created_at: string
    employee: { id: string; name: string; employee_id: string | null; avatar_url: string | null } | null
    created_by_employee: { id: string; name: string } | null
}

interface Emi {
    id: string
    employee_id: string
    amount: number
    term_months: number
    start_date: string
    interest_rate: number
    monthly_installment: number
    created_at: string
    employee: { id: string; name: string; employee_id: string | null; avatar_url: string | null } | null
    created_by_employee: { id: string; name: string } | null
    total_payable: number
    paid: number
    due: number
    paid_installments: number
    total_installments: number
    remaining_installments: number
    interest_paid: number
}

interface EmployeeOption {
    id: string
    name: string
    employee_id: string | null
    avatar_url: string | null
}

// Advance, EMI, and Salary are three distinct tables (see src/lib/emis.ts / src/lib/
// salaryPayments.ts) merged client-side into one "Advance/EMI/Salary" list, matching how the
// Salary Sheet already keeps Advance/Loan as separate columns while showing them together here
// for admin convenience.
interface CombinedRow {
    id: string
    record_type: 'Advance' | 'EMI' | 'Salary'
    employee_id: string
    employee: EmployeeOption | null
    date: string
    amount: number
    // Advance has no installments — Paid/Due here is simply the full amount, gated by its own
    // payment_status. EMI is installment-based (see getEmiPaidSummaries in src/lib/emis.ts),
    // same Paid/Due semantics as Provident Fund. Salary has no repayment concept at all — it's
    // always fully "paid" (paid = amount, due = 0) the moment the record exists.
    paid: number
    due: number
    advance?: Advance
    emi?: Emi
    salary?: SalaryPayment
}

type DateRangeMode = 'all' | 'today' | 'week' | 'month' | 'custom'
const TERM_OPTIONS = [3, 6, 12, 24] as const

const item = { hidden: { opacity: 0, y: 10 }, show: { opacity: 1, y: 0, transition: { duration: 0.3 } } }

function getAvatarColor(name: string) {
    const colors = ['#2563EB', '#1D4ED8', '#1E40AF', '#3B82F6', '#60A5FA', '#1E3A5F', '#172554', '#93C5FD']
    return colors[(name || 'U').charCodeAt(0) % colors.length]
}

function formatDate(d: string) {
    return new Date(d).toLocaleDateString('en-US', { day: '2-digit', month: 'short', year: 'numeric' })
}

// Advance & EMI Management, embedded as a Finance Hub tab. Every advance is mirrored into
// the `expenses` table (category "Salary Advance", see src/lib/advances.ts) at creation/
// edit/delete time, so it's automatically included in the Overview tab's Total Expenses/Net
// Balance — always 'paid' immediately (the company disbursement is complete the moment the
// record exists), independent of employee repayment. EMI is a separate installment-loan module
// (src/lib/emis.ts) that also feeds the Salary Sheet's Loan column directly, and is mirrored
// into `expenses` the same way (category "Employee Loan", principal amount only, also always
// 'paid' immediately). Employee repayment for both is tracked entirely separately — this page's
// own Status column here, and "Receiving Status" on the Finance Hub Expenses table.
export default function AdvanceManager() {
    const { success: toastSuccess, error: toastError } = useToast()

    const [advances, setAdvances] = useState<Advance[]>([])
    const [emis, setEmis] = useState<Emi[]>([])
    const [salaryPayments, setSalaryPayments] = useState<SalaryPayment[]>([])
    const [employees, setEmployees] = useState<EmployeeOption[]>([])
    const [loading, setLoading] = useState(true)
    const [search, setSearch] = useState('')
    const [employeeFilter, setEmployeeFilter] = useState('')
    const [dateRangeMode, setDateRangeMode] = useState<DateRangeMode>('today')
    const [refDate, setRefDate] = useState(() => getLocalDateString())
    const [customStart, setCustomStart] = useState('')
    const [customEnd, setCustomEnd] = useState('')
    const [showModal, setShowModal] = useState(false)
    const [addType, setAddType] = useState<'Advance' | 'EMI' | 'Salary'>('Advance')
    const [editing, setEditing] = useState<CombinedRow | null>(null)
    const [payslipRow, setPayslipRow] = useState<CombinedRow | null>(null)
    // Set by clicking a summary card above the table — narrows the table to just that card's
    // records (e.g. Total Advance → Advance rows only, Total EMI Due → EMI rows still owing
    // money). Clicking the same card again (or Total Employees) clears back to 'all'.
    const [cardFilter, setCardFilter] = useState<'all' | 'advance' | 'emi' | 'salary' | 'advancePaid' | 'advanceDue' | 'emiPaid' | 'emiDue'>('all')

    const fetchData = useCallback(async (silent = false) => {
        if (silent !== true) setLoading(true)
        try {
            const params = new URLSearchParams()
            if (dateRangeMode === 'today') {
                params.set('start_date', refDate); params.set('end_date', refDate)
            } else if (dateRangeMode === 'week') {
                const r = getWeekRange(new Date(refDate)); params.set('start_date', r.start); params.set('end_date', r.end)
            } else if (dateRangeMode === 'month') {
                const r = getMonthRange(new Date(refDate)); params.set('start_date', r.start); params.set('end_date', r.end)
            } else if (dateRangeMode === 'custom' && customStart && customEnd) {
                params.set('start_date', customStart); params.set('end_date', customEnd)
            }
            const [advRes, emiRes, salaryRes] = await Promise.all([
                fetch(`/api/advances?${params}`),
                fetch(`/api/emis?${params}`),
                fetch(`/api/salary-payments?${params}`),
            ])
            if (advRes.ok) {
                const json = await advRes.json()
                setAdvances(json.advances || [])
            }
            if (salaryRes.ok) {
                const json = await salaryRes.json()
                setSalaryPayments(json.salaryPayments || [])
            }
            if (emiRes.ok) {
                const json = await emiRes.json()
                setEmis(json.emis || [])
            }
        } finally {
            setLoading(false)
        }
    }, [dateRangeMode, refDate, customStart, customEnd])

    useEffect(() => { fetchData() }, [fetchData])
    // Live: re-read quietly every 15s (and on returning to the tab).
    useLiveRefresh(() => fetchData(true))

    useEffect(() => {
        fetch('/api/members?status=active').then(r => r.json()).then(d => { if (Array.isArray(d)) setEmployees(d) })
    }, [])

    const combined: CombinedRow[] = [
        ...advances.map(a => ({
            id: a.id, record_type: 'Advance' as const, employee_id: a.employee_id, employee: a.employee, date: a.advance_date, amount: a.amount,
            paid: a.payment_status === 'Paid' ? a.amount : 0, due: a.payment_status === 'Paid' ? 0 : a.amount,
            advance: a,
        })),
        ...emis.map(e => ({
            id: e.id, record_type: 'EMI' as const, employee_id: e.employee_id, employee: e.employee, date: e.start_date, amount: e.amount,
            paid: e.paid, due: e.due,
            emi: e,
        })),
        ...salaryPayments.map(s => ({
            id: s.id, record_type: 'Salary' as const, employee_id: s.employee_id, employee: s.employee, date: s.payment_date, amount: s.amount,
            paid: s.amount, due: 0,
            salary: s,
        })),
    ].sort((a, b) => b.date.localeCompare(a.date))

    const filtered = combined.filter(row => {
        if (employeeFilter && row.employee_id !== employeeFilter) return false
        if (cardFilter === 'advance' && row.record_type !== 'Advance') return false
        if (cardFilter === 'emi' && row.record_type !== 'EMI') return false
        if (cardFilter === 'salary' && row.record_type !== 'Salary') return false
        if (cardFilter === 'advancePaid' && !(row.record_type === 'Advance' && row.due <= 0)) return false
        if (cardFilter === 'advanceDue' && !(row.record_type === 'Advance' && row.due > 0)) return false
        if (cardFilter === 'emiPaid' && !(row.record_type === 'EMI' && row.due <= 0)) return false
        if (cardFilter === 'emiDue' && !(row.record_type === 'EMI' && row.due > 0)) return false
        if (!search) return true
        const q = search.toLowerCase()
        return (row.employee?.name || '').toLowerCase().includes(q) || (row.employee?.employee_id || '').toLowerCase().includes(q)
    })

    // Total Advance/Total EMI/Total Salary each stay scoped to their own record type
    // (principal amount, matching the Amount column); Paid/Due are kept separate per record
    // type too (Advance's own payment_status vs. EMI's installment-based Paid/Due, see
    // CombinedRow above), rather than summed together, so each card reads as a single,
    // unambiguous figure. Total Employees reflects everyone with any of the three in view.
    const summary = filtered.reduce((acc, row) => {
        if (row.record_type === 'Advance') {
            acc.totalAdvance += row.amount
            acc.totalAdvancePaid += row.paid
            acc.totalAdvanceDue += row.due
        } else if (row.record_type === 'EMI') {
            acc.totalEmi += row.amount
            acc.totalEmiPaid += row.paid
            acc.totalEmiDue += row.due
            // EMI Interest Income — the interest portion actually recovered so far (see
            // interest_paid in src/lib/emis.ts, computed off the reducing-balance amortization
            // schedule), distinct from totalEmiPaid above which also includes the principal
            // being paid back. Collects every distinct rate in view too, shown under the card.
            if (row.emi) {
                acc.totalEmiInterestPaid += row.emi.interest_paid
                if (row.emi.amount > 0) acc.emiInterestRates.add(row.emi.interest_rate)
            }
        } else {
            // Salary is always fully settled the moment it's recorded — no Paid/Due split to
            // track, just the one running total.
            acc.totalSalary += row.amount
        }
        acc.employeeIds.add(row.employee_id)
        return acc
    }, { totalAdvance: 0, totalEmi: 0, totalSalary: 0, totalAdvancePaid: 0, totalAdvanceDue: 0, totalEmiPaid: 0, totalEmiDue: 0, totalEmiInterestPaid: 0, emiInterestRates: new Set<number>(), employeeIds: new Set<string>() })

    const emiInterestRateLabel = summary.emiInterestRates.size > 0
        ? [...summary.emiInterestRates].sort((a, b) => a - b).map(r => `${r}%`).join(', ')
        : 'No EMI loans in view'

    const handleDelete = async (row: CombinedRow) => {
        const label = row.record_type === 'Advance' ? 'advance' : row.record_type === 'EMI' ? 'EMI' : 'salary'
        const extra = ' This also removes its linked Finance Hub expense entry.'
        if (!confirm(`Delete this ${label} record for ${row.employee?.name || 'this employee'}?${extra}`)) return
        const url = row.record_type === 'Advance' ? `/api/advances/${row.id}` : row.record_type === 'EMI' ? `/api/emis/${row.id}` : `/api/salary-payments/${row.id}`
        const res = await fetch(url, { method: 'DELETE' })
        if (res.ok) {
            if (row.record_type === 'Advance') setAdvances(prev => prev.filter(a => a.id !== row.id))
            else if (row.record_type === 'EMI') setEmis(prev => prev.filter(e => e.id !== row.id))
            else setSalaryPayments(prev => prev.filter(s => s.id !== row.id))
            toastSuccess(`${row.record_type} record deleted`)
        } else {
            const err = await res.json()
            toastError(err.error || 'Failed to delete')
        }
    }

    return (
        <motion.div initial={{ opacity: 0, y: 10 }} animate={{ opacity: 1, y: 0 }} transition={{ duration: 0.3 }}>
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: '24px' }}>
                <div>
                    <h2 style={{ fontSize: '1.25rem', fontWeight: 700, margin: 0 }}>Salary , Advance & EMI</h2>
                    <p style={{ fontSize: '0.875rem', color: 'var(--color-text-tertiary)', margin: '4px 0 0' }}>Manage employee advances, EMI loans and payment records</p>
                </div>
                <button className="btn btn-primary" onClick={() => { setEditing(null); setAddType('Advance'); setShowModal(true) }}>
                    <IconPlus size={16} /> Add Advance / EMI / Salary
                </button>
            </div>

            <motion.div variants={item} initial="hidden" animate="show" style={{ display: 'grid', gridTemplateColumns: 'repeat(9, 1fr)', gap: '14px', marginBottom: '20px' }}>
                <div className="stat-card" style={{ cursor: 'pointer', ...(cardFilter === 'advance' ? { boxShadow: '0 0 0 2px #2563EB' } : {}) }}
                    onClick={() => setCardFilter(f => f === 'advance' ? 'all' : 'advance')} title="Show only Advance records">
                    <span className="stat-label" style={{ display: 'flex', alignItems: 'center', gap: '6px' }}><IconWallet size={14} color="var(--color-text-tertiary)" /> Total Advance</span>
                    <span className="stat-value" style={{ fontSize: '1.5rem', color: '#2563EB' }}>৳{summary.totalAdvance.toLocaleString()}</span>
                </div>
                <div className="stat-card" style={{ cursor: 'pointer', ...(cardFilter === 'emi' ? { boxShadow: '0 0 0 2px #D97706' } : {}) }}
                    onClick={() => setCardFilter(f => f === 'emi' ? 'all' : 'emi')} title="Show only EMI records">
                    <span className="stat-label" style={{ display: 'flex', alignItems: 'center', gap: '6px' }}><IconBanknote size={14} color="var(--color-text-tertiary)" /> Total EMI</span>
                    <span className="stat-value" style={{ fontSize: '1.5rem', color: '#D97706' }}>৳{summary.totalEmi.toLocaleString()}</span>
                </div>
                <div className="stat-card" style={{ cursor: 'pointer', ...(cardFilter === 'salary' ? { boxShadow: '0 0 0 2px #16A34A' } : {}) }}
                    onClick={() => setCardFilter(f => f === 'salary' ? 'all' : 'salary')} title="Show only Salary records">
                    <span className="stat-label" style={{ display: 'flex', alignItems: 'center', gap: '6px' }}><IconBanknote size={14} color="var(--color-text-tertiary)" /> Total Salary</span>
                    <span className="stat-value" style={{ fontSize: '1.5rem', color: '#16A34A' }}>৳{summary.totalSalary.toLocaleString()}</span>
                </div>
                <div className="stat-card" style={{ cursor: 'pointer' }} onClick={() => setCardFilter('all')} title="Show all records">
                    <span className="stat-label" style={{ display: 'flex', alignItems: 'center', gap: '6px' }}><IconUsers size={14} color="var(--color-text-tertiary)" /> Total Employees</span>
                    <span className="stat-value" style={{ fontSize: '1.5rem', color: '#2563EB' }}>{summary.employeeIds.size}</span>
                </div>
                <div className="stat-card" style={{ cursor: 'pointer', ...(cardFilter === 'advancePaid' ? { boxShadow: '0 0 0 2px #16A34A' } : {}) }}
                    onClick={() => setCardFilter(f => f === 'advancePaid' ? 'all' : 'advancePaid')} title="Show only Paid Advance records">
                    <span className="stat-label" style={{ display: 'flex', alignItems: 'center', gap: '6px' }}><IconCheckCircle size={14} color="var(--color-text-tertiary)" /> Total Advance Paid</span>
                    <span className="stat-value" style={{ fontSize: '1.5rem', color: '#16A34A' }}>৳{summary.totalAdvancePaid.toLocaleString()}</span>
                </div>
                <div className="stat-card" style={{ cursor: 'pointer', ...(cardFilter === 'advanceDue' ? { boxShadow: '0 0 0 2px #DC2626' } : {}) }}
                    onClick={() => setCardFilter(f => f === 'advanceDue' ? 'all' : 'advanceDue')} title="Show only Advance records still due">
                    <span className="stat-label" style={{ display: 'flex', alignItems: 'center', gap: '6px' }}><IconClock size={14} color="var(--color-text-tertiary)" /> Total Advance Due</span>
                    <span className="stat-value" style={{ fontSize: '1.5rem', color: '#DC2626' }}>৳{summary.totalAdvanceDue.toLocaleString()}</span>
                </div>
                <div className="stat-card" style={{ cursor: 'pointer', ...(cardFilter === 'emiPaid' ? { boxShadow: '0 0 0 2px #16A34A' } : {}) }}
                    onClick={() => setCardFilter(f => f === 'emiPaid' ? 'all' : 'emiPaid')} title="Show only fully paid EMI records">
                    <span className="stat-label" style={{ display: 'flex', alignItems: 'center', gap: '6px' }}><IconCheckCircle size={14} color="var(--color-text-tertiary)" /> Total EMI Paid</span>
                    <span className="stat-value" style={{ fontSize: '1.5rem', color: '#16A34A' }}>৳{summary.totalEmiPaid.toLocaleString()}</span>
                </div>
                <div className="stat-card" style={{ cursor: 'pointer', ...(cardFilter === 'emiDue' ? { boxShadow: '0 0 0 2px #DC2626' } : {}) }}
                    onClick={() => setCardFilter(f => f === 'emiDue' ? 'all' : 'emiDue')} title="Show only EMI records still due">
                    <span className="stat-label" style={{ display: 'flex', alignItems: 'center', gap: '6px' }}><IconClock size={14} color="var(--color-text-tertiary)" /> Total EMI Due</span>
                    <span className="stat-value" style={{ fontSize: '1.5rem', color: '#DC2626' }}>৳{summary.totalEmiDue.toLocaleString()}</span>
                </div>
                <div className="stat-card" title="Interest actually recovered from paid EMI installments so far">
                    <span className="stat-label" style={{ display: 'flex', alignItems: 'center', gap: '6px' }}><IconTrendingUp size={14} color="var(--color-text-tertiary)" /> EMI Interest Income</span>
                    <span className="stat-value" style={{ fontSize: '1.5rem', color: '#7C3AED' }}>৳{summary.totalEmiInterestPaid.toLocaleString(undefined, { maximumFractionDigits: 2 })}</span>
                    <div style={{ fontSize: '0.6875rem', color: 'var(--color-text-tertiary)', marginTop: '2px' }}>{emiInterestRateLabel}</div>
                </div>
            </motion.div>

            {cardFilter !== 'all' && (
                <div style={{ display: 'flex', alignItems: 'center', gap: '8px', marginBottom: '16px', fontSize: '0.8125rem', color: 'var(--color-text-tertiary)' }}>
                    Filtered by card —
                    <button className="btn btn-ghost btn-sm" style={{ padding: '2px 10px', color: 'var(--color-primary, #2563EB)' }} onClick={() => setCardFilter('all')}>
                        Clear filter
                    </button>
                </div>
            )}

            <motion.div variants={item} initial="hidden" animate="show" style={{ display: 'flex', alignItems: 'center', gap: '10px', marginBottom: '16px', flexWrap: 'wrap' }}>
                <div style={{ position: 'relative', width: '220px' }}>
                    <span style={{ position: 'absolute', left: '11px', top: '50%', transform: 'translateY(-50%)', display: 'flex' }}><IconSearch size={15} color="var(--color-text-tertiary)" /></span>
                    <input className="form-input" type="text" placeholder="Search by employee ID or name..." value={search} onChange={e => setSearch(e.target.value)}
                        style={{ paddingLeft: '34px', height: '34px', fontSize: '0.8125rem', width: '100%' }} />
                </div>
                <select className="form-input" value={employeeFilter} onChange={e => setEmployeeFilter(e.target.value)}
                    style={{ height: '34px', fontSize: '0.8125rem', width: 'auto' }}>
                    <option value="">All Employees</option>
                    {employees.map(emp => (
                        <option key={emp.id} value={emp.id}>{emp.name}{emp.employee_id ? ` (${emp.employee_id})` : ''}</option>
                    ))}
                </select>
                <div style={{ display: 'flex', position: 'relative', background: 'rgba(118,118,128,0.08)', borderRadius: '10px', padding: '2px' }}>
                    {([{ key: 'today', label: 'Today' }, { key: 'week', label: 'This Week' }, { key: 'month', label: 'This Month' }, { key: 'custom', label: 'Custom' }, { key: 'all', label: 'All' }] as const).map(opt => (
                        <button key={opt.key} onClick={() => setDateRangeMode(opt.key)}
                            style={{ position: 'relative', padding: '6px 12px', borderRadius: '8px', border: 'none', fontSize: '0.8125rem', fontWeight: 500, background: 'transparent', color: dateRangeMode === opt.key ? 'var(--color-text-primary)' : 'var(--color-text-tertiary)', cursor: 'pointer', zIndex: 1 }}>
                            {dateRangeMode === opt.key && (
                                <motion.div layoutId="advanceDateTab" style={{ position: 'absolute', inset: 0, background: 'var(--color-bg-primary)', borderRadius: '8px', boxShadow: '0 1px 3px rgba(0,0,0,0.08)' }} transition={{ type: 'spring', stiffness: 400, damping: 30 }} />
                            )}
                            <span style={{ position: 'relative', zIndex: 1 }}>{opt.label}</span>
                        </button>
                    ))}
                </div>
                {(dateRangeMode === 'today' || dateRangeMode === 'week' || dateRangeMode === 'month') && (
                    <div style={{ display: 'flex', alignItems: 'center', gap: '4px', background: 'var(--color-surface)', border: '1px solid var(--color-border-light)', borderRadius: '10px', padding: '4px' }}>
                        <button className="btn btn-ghost btn-icon" onClick={() => {
                            const d = new Date(refDate); d.setDate(d.getDate() - (dateRangeMode === 'week' ? 7 : dateRangeMode === 'month' ? 30 : 1)); setRefDate(getLocalDateString(d))
                        }} style={{ borderRadius: '8px' }}>
                            <IconChevronLeft size={16} />
                        </button>
                        <div style={{ display: 'flex', alignItems: 'center', gap: '6px', padding: '0 4px', fontSize: '0.8125rem' }}>
                            <IconCalendar size={14} color="var(--color-text-tertiary)" />
                            <input type="date" value={refDate} onChange={e => setRefDate(e.target.value)} className="input" style={{ border: 'none', background: 'transparent', padding: '0', fontSize: '0.8125rem', width: '130px' }} />
                        </div>
                        <button className="btn btn-ghost btn-icon" onClick={() => {
                            const d = new Date(refDate); d.setDate(d.getDate() + (dateRangeMode === 'week' ? 7 : dateRangeMode === 'month' ? 30 : 1)); setRefDate(getLocalDateString(d))
                        }} style={{ borderRadius: '8px' }}>
                            <IconChevronRight size={16} />
                        </button>
                    </div>
                )}
                {dateRangeMode === 'custom' && (
                    <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
                        <input type="date" value={customStart} onChange={e => setCustomStart(e.target.value)} className="input" style={{ padding: '6px 8px', fontSize: '0.8125rem', width: '150px', border: '1px solid var(--color-border-light)', borderRadius: '8px' }} />
                        <span style={{ color: 'var(--color-text-tertiary)', fontSize: '0.8125rem' }}>to</span>
                        <input type="date" value={customEnd} onChange={e => setCustomEnd(e.target.value)} className="input" style={{ padding: '6px 8px', fontSize: '0.8125rem', width: '150px', border: '1px solid var(--color-border-light)', borderRadius: '8px' }} />
                    </div>
                )}
            </motion.div>

            <motion.div variants={item} initial="hidden" animate="show" className="card" style={{ overflowX: 'auto', padding: 0 }}>
                <table className="table">
                    <thead>
                        <tr>
                            <th>SL</th>
                            <th>Employee</th>
                            <th>Type</th>
                            <th>Date</th>
                            <th>Amount</th>
                            <th>Paid</th>
                            <th>Due</th>
                            <th>Total Amount</th>
                            <th>Status</th>
                            <th>Actions</th>
                        </tr>
                    </thead>
                    <tbody>
                        {!loading && filtered.map((row, i) => (
                            <tr key={`${row.record_type}-${row.id}`}>
                                <td>{i + 1}</td>
                                <td>
                                    <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
                                        <div className="avatar avatar-sm" style={{ background: getAvatarColor(row.employee?.name || 'U'), overflow: 'hidden', flexShrink: 0, width: 28, height: 28, fontSize: '0.75rem' }}>
                                            {row.employee?.avatar_url ? (
                                                <img src={row.employee.avatar_url} alt="" style={{ width: '100%', height: '100%', objectFit: 'cover' }} />
                                            ) : (row.employee?.name || 'U')[0].toUpperCase()}
                                        </div>
                                        <div>
                                            <div style={{ fontWeight: 600 }}>{row.employee?.name || '—'}</div>
                                            <div style={{ fontSize: '0.75rem', color: 'var(--color-text-tertiary)' }}>{row.employee?.employee_id || '—'}</div>
                                        </div>
                                    </div>
                                </td>
                                <td>
                                    <span
                                        title={row.record_type === 'EMI' && row.emi ? `${row.emi.term_months} months, ${row.emi.interest_rate}% interest, ৳${row.emi.monthly_installment.toLocaleString()}/mo` : undefined}
                                        style={{
                                            display: 'inline-block', padding: '3px 10px', borderRadius: '999px', fontSize: '0.75rem', fontWeight: 600,
                                            background: row.record_type === 'Advance' ? 'rgba(37,99,235,0.1)' : row.record_type === 'EMI' ? 'rgba(217,119,6,0.1)' : 'rgba(22,163,74,0.1)',
                                            color: row.record_type === 'Advance' ? '#2563EB' : row.record_type === 'EMI' ? '#D97706' : '#16A34A',
                                        }}>
                                        {row.record_type}
                                    </span>
                                </td>
                                <td>{formatDate(row.date)}</td>
                                <td style={{ fontWeight: 700 }}>
                                    ৳{row.amount.toLocaleString()}
                                    {row.record_type === 'EMI' && row.emi && (
                                        <div style={{ fontSize: '0.75rem', fontWeight: 500, color: 'var(--color-text-tertiary)' }}>৳{row.emi.monthly_installment.toLocaleString()}/mo × {row.emi.term_months}</div>
                                    )}
                                </td>
                                <td style={{ color: '#16A34A' }}>
                                    ৳{row.paid.toLocaleString()}
                                    {row.record_type === 'EMI' && row.emi && row.emi.paid_installments > 0 && (
                                        <div style={{ fontSize: '0.75rem', fontWeight: 500, color: 'var(--color-text-tertiary)' }}>৳{row.emi.monthly_installment.toLocaleString()} × {row.emi.paid_installments}</div>
                                    )}
                                </td>
                                <td style={{ color: row.due > 0 ? '#DC2626' : undefined }}>
                                    ৳{row.due.toLocaleString()}
                                    {row.record_type === 'EMI' && row.emi && row.emi.remaining_installments > 0 && (
                                        <div style={{ fontSize: '0.75rem', fontWeight: 500, color: 'var(--color-text-tertiary)' }}>৳{row.emi.monthly_installment.toLocaleString()} × {row.emi.remaining_installments}</div>
                                    )}
                                </td>
                                <td style={{ fontWeight: 700 }}>
                                    ৳{(row.record_type === 'EMI' && row.emi ? row.emi.total_payable : row.amount).toLocaleString(undefined, { maximumFractionDigits: 2 })}
                                    {row.record_type === 'EMI' && row.emi && row.emi.interest_rate > 0 && (
                                        <span style={{ fontSize: '0.6875rem', fontWeight: 500, color: 'var(--color-text-tertiary)', marginLeft: '4px' }}>({row.emi.interest_rate}%)</span>
                                    )}
                                </td>
                                <td>
                                    {/* Employee repayment status — Advance is a single lump sum
                                        (Paid once the whole amount is recovered), EMI is
                                        installment-based so it shows progress as a fraction
                                        (paid_installments/total_installments) instead of a
                                        plain binary, per row.emi's own live-computed summary.
                                        Salary has no repayment cycle at all — it's always
                                        settled the moment the record exists. */}
                                    {row.record_type === 'Advance' ? (
                                        <span style={{ padding: '2px 10px', borderRadius: '6px', fontSize: '0.6875rem', fontWeight: 600, color: row.due <= 0 ? '#16A34A' : '#DC2626', background: row.due <= 0 ? 'rgba(22,163,74,0.1)' : 'rgba(220,38,38,0.1)' }}>
                                            {row.due <= 0 ? 'Paid' : 'Pending'}
                                        </span>
                                    ) : row.record_type === 'EMI' ? row.emi && (
                                        <span style={{ padding: '2px 10px', borderRadius: '6px', fontSize: '0.6875rem', fontWeight: 600, color: row.emi.remaining_installments <= 0 ? '#16A34A' : '#DC2626', background: row.emi.remaining_installments <= 0 ? 'rgba(22,163,74,0.1)' : 'rgba(220,38,38,0.1)' }}>
                                            {row.emi.remaining_installments <= 0
                                                ? `Paid ${row.emi.total_installments}/${row.emi.total_installments}`
                                                : `Pending ${row.emi.paid_installments}/${row.emi.total_installments}`}
                                        </span>
                                    ) : (
                                        <span style={{ padding: '2px 10px', borderRadius: '6px', fontSize: '0.6875rem', fontWeight: 600, color: '#16A34A', background: 'rgba(22,163,74,0.1)' }}>
                                            Paid
                                        </span>
                                    )}
                                </td>
                                <td>
                                    <div style={{ display: 'flex', gap: '4px' }}>
                                        <button className="btn btn-ghost btn-icon" onClick={() => { setEditing(row); setAddType(row.record_type); setShowModal(true) }} title="Edit"><IconEdit size={15} /></button>
                                        <button className="btn btn-ghost btn-icon" onClick={() => handleDelete(row)} title="Delete" style={{ color: '#DC2626' }}><IconTrash size={15} /></button>
                                        {/* Pay Slip only makes sense for EMI — an Advance is a
                                            single lump-sum disbursement with no installment
                                            schedule to summarize, so there's nothing here for it
                                            to print. */}
                                        {row.record_type === 'EMI' && row.emi && (
                                            <button className="btn btn-ghost btn-sm" onClick={() => setPayslipRow(row)} title="Pay Slip" style={{ color: '#2563EB', display: 'flex', alignItems: 'center', gap: '4px' }}><IconPrinter size={15} /> Pay Slip</button>
                                        )}
                                    </div>
                                </td>
                            </tr>
                        ))}
                        {!loading && filtered.length === 0 && (
                            <tr><td colSpan={10} style={{ textAlign: 'center', color: 'var(--color-text-tertiary)', padding: '24px' }}>No advance, EMI, or salary records found.</td></tr>
                        )}
                        {loading && (
                            <tr><td colSpan={10}><LoadingSpinner padding="32px 0" /></td></tr>
                        )}
                    </tbody>
                </table>
            </motion.div>

            <AnimatePresence>
                {showModal && (
                    <AddEditModal
                        editing={editing}
                        addType={addType}
                        setAddType={setAddType}
                        employees={employees}
                        onClose={() => setShowModal(false)}
                        onSavedAdvance={(saved, isNew) => {
                            setAdvances(prev => isNew ? [saved, ...prev] : prev.map(a => a.id === saved.id ? saved : a))
                            setShowModal(false)
                        }}
                        onSavedEmi={(saved, isNew) => {
                            setEmis(prev => isNew ? [saved, ...prev] : prev.map(e => e.id === saved.id ? saved : e))
                            setShowModal(false)
                        }}
                        onSavedSalary={(saved, isNew) => {
                            setSalaryPayments(prev => isNew ? [saved, ...prev] : prev.map(s => s.id === saved.id ? saved : s))
                            setShowModal(false)
                        }}
                    />
                )}
            </AnimatePresence>

            <AnimatePresence>
                {payslipRow && payslipRow.emi && (
                    <EmiPaySlipModal row={payslipRow} emi={payslipRow.emi} onClose={() => setPayslipRow(null)} />
                )}
            </AnimatePresence>
        </motion.div>
    )
}

function AddEditModal({ editing, addType, setAddType, employees, onClose, onSavedAdvance, onSavedEmi, onSavedSalary }: {
    editing: CombinedRow | null
    addType: 'Advance' | 'EMI' | 'Salary'
    setAddType: (t: 'Advance' | 'EMI' | 'Salary') => void
    employees: EmployeeOption[]
    onClose: () => void
    onSavedAdvance: (advance: Advance, isNew: boolean) => void
    onSavedEmi: (emi: Emi, isNew: boolean) => void
    onSavedSalary: (salary: SalaryPayment, isNew: boolean) => void
}) {
    const isEdit = !!editing
    // Editing locks the type to whatever record is being edited — you can't turn an Advance
    // into an EMI/Salary mid-edit. Adding shows a picker so the same "Add Record" button
    // covers all three.
    const recordType = isEdit ? editing!.record_type : addType

    return (
        <div className="modal-overlay" onClick={onClose}>
            <motion.div initial={{ opacity: 0, scale: 0.96, y: 10 }} animate={{ opacity: 1, scale: 1, y: 0 }} exit={{ opacity: 0, scale: 0.96, y: 10 }}
                className="modal" style={{ maxWidth: '480px' }} onClick={e => e.stopPropagation()}>
                <div className="modal-header">
                    <div className="modal-title">{isEdit ? `Edit ${recordType}` : 'Add Advance / EMI / Salary'}</div>
                    <button onClick={onClose} style={{ background: 'none', border: 'none', cursor: 'pointer', display: 'flex', color: 'var(--color-text-tertiary)' }}><IconX size={18} /></button>
                </div>

                {!isEdit && (
                    <div style={{ display: 'flex', gap: '2px', margin: '16px 20px 0', background: 'rgba(118,118,128,0.08)', borderRadius: '10px', padding: '2px' }}>
                        {(['Advance', 'EMI', 'Salary'] as const).map(t => (
                            <button key={t} onClick={() => setAddType(t)} type="button"
                                style={{ flex: 1, padding: '8px 12px', borderRadius: '8px', border: 'none', fontSize: '0.8125rem', fontWeight: 600, cursor: 'pointer', background: addType === t ? 'var(--color-bg-primary)' : 'transparent', color: addType === t ? 'var(--color-text-primary)' : 'var(--color-text-tertiary)', boxShadow: addType === t ? '0 1px 3px rgba(0,0,0,0.08)' : 'none' }}>
                                {t}
                            </button>
                        ))}
                    </div>
                )}

                {recordType === 'Advance' ? (
                    <AdvanceForm advance={editing?.advance || null} employees={employees} onClose={onClose} onSaved={onSavedAdvance} />
                ) : recordType === 'EMI' ? (
                    <EmiForm emi={editing?.emi || null} employees={employees} onClose={onClose} onSaved={onSavedEmi} />
                ) : (
                    <SalaryForm salary={editing?.salary || null} employees={employees} onClose={onClose} onSaved={onSavedSalary} />
                )}
            </motion.div>
        </div>
    )
}

function AdvanceForm({ advance, employees, onClose, onSaved }: {
    advance: Advance | null
    employees: EmployeeOption[]
    onClose: () => void
    onSaved: (advance: Advance, isNew: boolean) => void
}) {
    const { success: toastSuccess, error: toastError } = useToast()
    const [employeeId, setEmployeeId] = useState(advance?.employee_id || '')
    const [amount, setAmount] = useState(advance?.amount ?? 0)
    const [advanceDate, setAdvanceDate] = useState(advance?.advance_date || getLocalDateString())
    const [note, setNote] = useState(advance?.note || '')
    // No status picker in this UI (see table above) — new advances default Unpaid, and
    // editing preserves whatever status the record already has (e.g. set by the Payroll
    // "mark salary Paid" cascade) rather than silently resetting it.
    const paymentStatus: 'Paid' | 'Unpaid' = advance?.payment_status || 'Unpaid'
    const [saving, setSaving] = useState(false)
    // "Paid from" — Super Admin only: company / payroll, or a fund holder's Manager Fund.
    const [fundInfo, setFundInfo] = useState<{ isSuper: boolean; holders: { id: string; name: string }[] }>({ isSuper: false, holders: [] })
    const [paidFrom, setPaidFrom] = useState('')
    useEffect(() => {
        fetch('/api/funds').then(r => (r.ok ? r.json() : null)).then((d: { isSuperAdmin?: boolean; summary?: { employee_id: string; name: string }[] } | null) => {
            if (!d) return
            const holders = (d.summary || []).map(h => ({ id: h.employee_id, name: h.name }))
            setFundInfo({ isSuper: !!d.isSuperAdmin, holders })
            if (advance?.paid_from_id && holders.some(h => h.id === advance.paid_from_id)) setPaidFrom(advance.paid_from_id)
        }).catch(() => { /* field stays hidden */ })
    }, [advance?.paid_from_id])
    const paidFromBody = fundInfo.isSuper ? { paid_from: paidFrom } : {}

    const isEdit = !!advance

    const handleSave = async () => {
        if (!employeeId) { toastError('Please select an employee'); return }
        if (!Number.isFinite(amount) || amount <= 0) { toastError('Amount must be greater than 0'); return }

        setSaving(true)
        try {
            if (isEdit) {
                const res = await fetch(`/api/advances/${advance.id}`, {
                    method: 'PUT',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({ employee_id: employeeId, amount, advance_date: advanceDate, note, payment_status: paymentStatus, ...paidFromBody }),
                })
                if (res.ok) {
                    const selectedEmployee = employees.find(e => e.id === employeeId)
                    onSaved({
                        ...advance, employee_id: employeeId, amount, advance_date: advanceDate, note, payment_status: paymentStatus,
                        ...(fundInfo.isSuper ? { paid_from_id: paidFrom || null } : {}),
                        employee: selectedEmployee ? { id: selectedEmployee.id, name: selectedEmployee.name, employee_id: selectedEmployee.employee_id, avatar_url: selectedEmployee.avatar_url } : advance.employee,
                    }, false)
                    toastSuccess('Advance updated')
                } else {
                    const err = await res.json()
                    toastError(err.error || 'Failed to update')
                }
            } else {
                const res = await fetch('/api/advances', {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({ employee_id: employeeId, amount, advance_date: advanceDate, note, payment_status: paymentStatus, ...paidFromBody }),
                })
                if (res.ok) {
                    const json = await res.json()
                    onSaved(json.advance, true)
                    toastSuccess('Advance added')
                } else {
                    const err = await res.json()
                    toastError(err.error || 'Failed to add advance')
                }
            }
        } finally {
            setSaving(false)
        }
    }

    return (
        <>
            <div className="modal-body" style={{ display: 'flex', flexDirection: 'column', gap: '14px' }}>
                <div>
                    <label className="form-label">Employee *</label>
                    <select className="form-input" value={employeeId} onChange={e => setEmployeeId(e.target.value)}>
                        <option value="">Select employee...</option>
                        {employees.map(emp => (
                            <option key={emp.id} value={emp.id}>{emp.name}{emp.employee_id ? ` (${emp.employee_id})` : ''}</option>
                        ))}
                    </select>
                </div>

                <div>
                    <label className="form-label">Amount (৳) *</label>
                    <input className="form-input" type="number" min={1} value={amount}
                        onFocus={e => e.target.select()}
                        onChange={e => setAmount(Math.max(0, Number(e.target.value) || 0))} />
                </div>

                <div>
                    <label className="form-label">Date *</label>
                    <input className="form-input" type="date" value={advanceDate} onChange={e => setAdvanceDate(e.target.value)} />
                </div>

                {fundInfo.isSuper && (
                    <div>
                        <label className="form-label">Paid from</label>
                        <select className="form-input" value={paidFrom} onChange={e => setPaidFrom(e.target.value)}>
                            <option value="">Company / Payroll</option>
                            {fundInfo.holders.map(h => <option key={h.id} value={h.id}>{h.name}&apos;s Manager Fund</option>)}
                        </select>
                        <div style={{ fontSize: '0.75rem', color: 'var(--color-text-tertiary)', marginTop: '4px' }}>
                            A Manager Fund choice takes the amount out of that person&apos;s fund.
                        </div>
                    </div>
                )}

                <div>
                    <label className="form-label">Note</label>
                    <textarea className="form-input" rows={3} placeholder="Advance for personal emergency" value={note} onChange={e => setNote(e.target.value)} />
                </div>
            </div>

            <div className="modal-footer">
                <button className="btn btn-secondary" onClick={onClose}>Cancel</button>
                <button className="btn btn-primary" disabled={saving} onClick={handleSave}>{saving ? 'Saving...' : 'Save'}</button>
            </div>
        </>
    )
}

// Structurally identical to AdvanceForm above, minus the Paid/Unpaid picker — a salary payment
// has no repayment cycle, so there's nothing to track beyond who/how much/when/why.
function SalaryForm({ salary, employees, onClose, onSaved }: {
    salary: SalaryPayment | null
    employees: EmployeeOption[]
    onClose: () => void
    onSaved: (salary: SalaryPayment, isNew: boolean) => void
}) {
    const { success: toastSuccess, error: toastError } = useToast()
    const [employeeId, setEmployeeId] = useState(salary?.employee_id || '')
    const [amount, setAmount] = useState(salary?.amount ?? 0)
    const [paymentDate, setPaymentDate] = useState(salary?.payment_date || getLocalDateString())
    const [note, setNote] = useState(salary?.note || '')
    const [saving, setSaving] = useState(false)

    const isEdit = !!salary

    const handleSave = async () => {
        if (!employeeId) { toastError('Please select an employee'); return }
        if (!Number.isFinite(amount) || amount <= 0) { toastError('Amount must be greater than 0'); return }

        setSaving(true)
        try {
            if (isEdit) {
                const res = await fetch(`/api/salary-payments/${salary.id}`, {
                    method: 'PUT',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({ employee_id: employeeId, amount, payment_date: paymentDate, note }),
                })
                if (res.ok) {
                    const selectedEmployee = employees.find(e => e.id === employeeId)
                    onSaved({
                        ...salary, employee_id: employeeId, amount, payment_date: paymentDate, note,
                        employee: selectedEmployee ? { id: selectedEmployee.id, name: selectedEmployee.name, employee_id: selectedEmployee.employee_id, avatar_url: selectedEmployee.avatar_url } : salary.employee,
                    }, false)
                    toastSuccess('Salary payment updated')
                } else {
                    const err = await res.json()
                    toastError(err.error || 'Failed to update')
                }
            } else {
                const res = await fetch('/api/salary-payments', {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({ employee_id: employeeId, amount, payment_date: paymentDate, note }),
                })
                if (res.ok) {
                    const json = await res.json()
                    onSaved(json.salaryPayment, true)
                    toastSuccess('Salary payment added')
                } else {
                    const err = await res.json()
                    toastError(err.error || 'Failed to add salary payment')
                }
            }
        } finally {
            setSaving(false)
        }
    }

    return (
        <>
            <div className="modal-body" style={{ display: 'flex', flexDirection: 'column', gap: '14px' }}>
                <div>
                    <label className="form-label">Employee *</label>
                    <select className="form-input" value={employeeId} onChange={e => setEmployeeId(e.target.value)}>
                        <option value="">Select employee...</option>
                        {employees.map(emp => (
                            <option key={emp.id} value={emp.id}>{emp.name}{emp.employee_id ? ` (${emp.employee_id})` : ''}</option>
                        ))}
                    </select>
                </div>

                <div>
                    <label className="form-label">Amount (৳) *</label>
                    <input className="form-input" type="number" min={1} value={amount}
                        onFocus={e => e.target.select()}
                        onChange={e => setAmount(Math.max(0, Number(e.target.value) || 0))} />
                </div>

                <div>
                    <label className="form-label">Date *</label>
                    <input className="form-input" type="date" value={paymentDate} onChange={e => setPaymentDate(e.target.value)} />
                </div>

                <div>
                    <label className="form-label">Note</label>
                    <textarea className="form-input" rows={3} placeholder="Off-cycle salary payment" value={note} onChange={e => setNote(e.target.value)} />
                </div>
            </div>

            <div className="modal-footer">
                <button className="btn btn-secondary" onClick={onClose}>Cancel</button>
                <button className="btn btn-primary" disabled={saving} onClick={handleSave}>{saving ? 'Saving...' : 'Save'}</button>
            </div>
        </>
    )
}

function EmiForm({ emi, employees, onClose, onSaved }: {
    emi: Emi | null
    employees: EmployeeOption[]
    onClose: () => void
    onSaved: (emi: Emi, isNew: boolean) => void
}) {
    const { success: toastSuccess, error: toastError } = useToast()
    const [employeeId, setEmployeeId] = useState(emi?.employee_id || '')
    const [termMonths, setTermMonths] = useState<number>(emi?.term_months || 3)
    const [amount, setAmount] = useState(emi?.amount ?? 0)
    const [startDate, setStartDate] = useState(emi?.start_date || getLocalDateString())
    const [interestRate, setInterestRate] = useState(emi?.interest_rate ?? 0)
    const [saving, setSaving] = useState(false)

    const isEdit = !!emi

    // Reducing-balance EMI — mirrors src/lib/emis.ts computeMonthlyInstallment/
    // computeTotalPayable exactly (duplicated here rather than imported since that module
    // pulls in the server-only admin Supabase client) — shown live so the admin sees what will
    // land in the Salary Sheet's Loan column before saving. Interest each month accrues only on
    // the balance still outstanding, not the original principal, so this is a constant monthly
    // installment even though the interest/principal split within it changes month to month.
    const monthlyRate = (interestRate || 0) / 12 / 100
    const previewInstallment = amount > 0 && termMonths > 0
        ? (monthlyRate === 0
            ? amount / termMonths
            : (amount * monthlyRate * Math.pow(1 + monthlyRate, termMonths)) / (Math.pow(1 + monthlyRate, termMonths) - 1))
        : 0
    const previewTotalPayable = previewInstallment * termMonths

    const handleSave = async () => {
        if (!employeeId) { toastError('Please select an employee'); return }
        if (!Number.isFinite(amount) || amount <= 0) { toastError('Amount must be greater than 0'); return }
        if (!Number.isFinite(interestRate) || interestRate < 0) { toastError('Interest rate must be 0 or greater'); return }

        setSaving(true)
        try {
            if (isEdit) {
                const res = await fetch(`/api/emis/${emi.id}`, {
                    method: 'PUT',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({ employee_id: employeeId, amount, term_months: termMonths, start_date: startDate, interest_rate: interestRate }),
                })
                if (res.ok) {
                    const selectedEmployee = employees.find(e => e.id === employeeId)
                    onSaved({
                        ...emi, employee_id: employeeId, amount, term_months: termMonths, start_date: startDate, interest_rate: interestRate, monthly_installment: previewInstallment,
                        total_payable: previewTotalPayable, due: Math.max(0, previewTotalPayable - emi.paid),
                        employee: selectedEmployee ? { id: selectedEmployee.id, name: selectedEmployee.name, employee_id: selectedEmployee.employee_id, avatar_url: selectedEmployee.avatar_url } : emi.employee,
                    }, false)
                    toastSuccess('EMI updated')
                } else {
                    const err = await res.json()
                    toastError(err.error || 'Failed to update')
                }
            } else {
                const res = await fetch('/api/emis', {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({ employee_id: employeeId, amount, term_months: termMonths, start_date: startDate, interest_rate: interestRate }),
                })
                if (res.ok) {
                    const json = await res.json()
                    onSaved(json.emi, true)
                    toastSuccess('EMI added')
                } else {
                    const err = await res.json()
                    toastError(err.error || 'Failed to add EMI')
                }
            }
        } finally {
            setSaving(false)
        }
    }

    return (
        <>
            <div className="modal-body" style={{ display: 'flex', flexDirection: 'column', gap: '14px' }}>
                <div>
                    <label className="form-label">Employee Name *</label>
                    <select className="form-input" value={employeeId} onChange={e => setEmployeeId(e.target.value)}>
                        <option value="">Select employee...</option>
                        {employees.map(emp => (
                            <option key={emp.id} value={emp.id}>{emp.name}{emp.employee_id ? ` (${emp.employee_id})` : ''}</option>
                        ))}
                    </select>
                </div>

                <div>
                    <label className="form-label">Type *</label>
                    <select className="form-input" value={termMonths} onChange={e => setTermMonths(Number(e.target.value))}>
                        {TERM_OPTIONS.map(t => <option key={t} value={t}>{t} Month</option>)}
                    </select>
                </div>

                <div>
                    <label className="form-label">Amount (৳) *</label>
                    <input className="form-input" type="number" min={1} value={amount}
                        onFocus={e => e.target.select()}
                        onChange={e => setAmount(Math.max(0, Number(e.target.value) || 0))} />
                </div>

                <div>
                    <label className="form-label">Start Date *</label>
                    <input className="form-input" type="date" value={startDate} onChange={e => setStartDate(e.target.value)} />
                </div>

                <div>
                    <label className="form-label">Interest Rate (%) *</label>
                    <input className="form-input" type="number" min={0} step={0.01} value={interestRate}
                        onFocus={e => e.target.select()}
                        onChange={e => setInterestRate(Math.max(0, Number(e.target.value) || 0))} />
                </div>

                {amount > 0 && (
                    <div style={{ fontSize: '0.8125rem', color: 'var(--color-text-tertiary)', background: 'rgba(217,119,6,0.08)', borderRadius: '8px', padding: '10px 12px', display: 'flex', flexDirection: 'column', gap: '4px' }}>
                        <div>Principal Amount: <strong style={{ color: 'var(--color-text-primary)' }}>৳{amount.toLocaleString()}</strong></div>
                        <div>Interest Rate: <strong style={{ color: 'var(--color-text-primary)' }}>{interestRate}%</strong></div>
                        <div>Monthly Installment: <strong style={{ color: '#D97706' }}>৳{previewInstallment.toLocaleString(undefined, { maximumFractionDigits: 2 })}</strong> × {termMonths} months</div>
                        <div>Interest Amount: <strong style={{ color: '#DC2626' }}>৳{(previewTotalPayable - amount).toLocaleString(undefined, { maximumFractionDigits: 2 })}</strong></div>
                        <div>Total Amount (principal + interest): <strong style={{ color: '#16A34A' }}>৳{previewTotalPayable.toLocaleString(undefined, { maximumFractionDigits: 2 })}</strong></div>
                    </div>
                )}
            </div>

            <div className="modal-footer">
                <button className="btn btn-secondary" onClick={onClose}>Cancel</button>
                <button className="btn btn-primary" disabled={saving} onClick={handleSave}>{saving ? 'Saving...' : 'Save'}</button>
            </div>
        </>
    )
}

// EMI-only pay slip — an Advance is a single lump-sum disbursement with no installment
// schedule, so there's nothing here for it to summarize; the Pay Slip button in the table only
// appears for EMI rows. Reuses the same print-isolation classes (.payslip-printable/
// .payslip-no-print, see globals.css) and document layout as the Payroll Salary Sheet's own
// PaySlipModal (src/components/payroll/PaySlipModal.tsx) for a consistent look, tailored to
// what an EMI record actually has: loan terms, interest, and installment progress rather than
// salary earnings/deductions.
function EmiPaySlipModal({ row, emi, onClose }: { row: CombinedRow; emi: Emi; onClose: () => void }) {
    const totalInterest = emi.total_payable - emi.amount
    const isFullyPaid = emi.remaining_installments <= 0

    return (
        <div className="modal-overlay" onClick={onClose}>
            <motion.div initial={{ opacity: 0, scale: 0.96, y: 10 }} animate={{ opacity: 1, scale: 1, y: 0 }} exit={{ opacity: 0, scale: 0.96, y: 10 }}
                className="modal payslip-printable" style={{ maxWidth: '640px', padding: 0, overflow: 'hidden' }} onClick={e => e.stopPropagation()}>

                <div className="payslip-no-print" style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', padding: '16px 24px', borderBottom: '1px solid var(--color-border-light)' }}>
                    <div style={{ fontWeight: 700, fontSize: '1rem' }}>EMI Pay Slip Preview</div>
                    <div style={{ display: 'flex', gap: '8px' }}>
                        <button className="btn btn-primary btn-sm" onClick={() => window.print()}>
                            <IconPrinter size={15} /> Print
                        </button>
                        <button onClick={onClose} style={{ background: 'none', border: 'none', cursor: 'pointer', display: 'flex', color: 'var(--color-text-tertiary)' }}><IconX size={18} /></button>
                    </div>
                </div>

                {/* Printable document — hardcoded to a light paper look regardless of app theme,
                    since this is a physical/downloadable document, not a themed UI panel. */}
                <div style={{ background: '#ffffff', color: '#111827', padding: '32px' }}>
                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', borderBottom: '2px solid #E5E7EB', paddingBottom: '16px', marginBottom: '20px' }}>
                        <div style={{ display: 'flex', alignItems: 'center', gap: '10px' }}>
                            <svg width="32" height="32" viewBox="0 0 48 48" fill="none">
                                <rect width="48" height="48" rx="12" fill="url(#emi-payslip-logo-gradient)" />
                                <path d="M14 20h20M14 28h12" stroke="white" strokeWidth="2.5" strokeLinecap="round" />
                                <circle cx="33" cy="28" r="3" fill="white" />
                                <defs><linearGradient id="emi-payslip-logo-gradient" x1="0" y1="0" x2="48" y2="48"><stop stopColor="#1E40AF" /><stop offset="1" stopColor="#2563EB" /></linearGradient></defs>
                            </svg>
                            <div style={{ fontWeight: 700, fontSize: '1.0625rem', color: '#111827' }}>Online Burmese Market</div>
                        </div>
                        <div style={{ textAlign: 'right' }}>
                            <div style={{ fontWeight: 700, fontSize: '1.0625rem', color: '#111827' }}>EMI Pay Slip</div>
                            <div style={{ fontSize: '0.8125rem', color: '#6B7280' }}>{formatDate(emi.start_date)}</div>
                        </div>
                    </div>

                    <div style={{ display: 'grid', gridTemplateColumns: 'repeat(2, 1fr)', gap: '8px 24px', marginBottom: '20px', fontSize: '0.8125rem' }}>
                        <EmiPayslipRow label="Employee ID" value={row.employee?.employee_id || '—'} />
                        <EmiPayslipRow label="Term" value={`${emi.term_months} months`} />
                        <EmiPayslipRow label="Employee Name" value={row.employee?.name || '—'} />
                        <EmiPayslipRow label="Interest Rate" value={`${emi.interest_rate}%`} />
                        <EmiPayslipRow label="Start Date" value={formatDate(emi.start_date)} />
                        <EmiPayslipRow label="Monthly Installment" value={`৳${emi.monthly_installment.toLocaleString(undefined, { maximumFractionDigits: 2 })}`} />
                    </div>

                    <div style={{ border: '1px solid #E5E7EB', borderRadius: '10px', padding: '14px 16px', marginBottom: '20px' }}>
                        <div style={{ fontWeight: 700, fontSize: '0.8125rem', color: '#111827', marginBottom: '10px' }}>Loan Summary</div>
                        <EmiPayslipLine label="Principal Amount" value={emi.amount} />
                        <EmiPayslipLine label="Interest Amount" value={totalInterest} />
                        <div style={{ display: 'flex', justifyContent: 'space-between', margin: '10px 0', paddingTop: '10px', borderTop: '1px solid #E5E7EB', fontWeight: 700, fontSize: '0.8125rem' }}>
                            <span>Total Payable</span>
                            <span>৳{emi.total_payable.toLocaleString(undefined, { maximumFractionDigits: 2 })}</span>
                        </div>
                        <EmiPayslipLine label="Paid" value={emi.paid} color="#16A34A" />
                        <EmiPayslipLine label="Due" value={emi.due} color={emi.due > 0 ? '#DC2626' : '#16A34A'} />
                        <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: '0.8125rem', padding: '3px 0', marginTop: '6px' }}>
                            <span style={{ color: '#6B7280' }}>Installments</span>
                            <span style={{ fontWeight: 600 }}>{emi.paid_installments} / {emi.total_installments} paid</span>
                        </div>
                    </div>

                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', padding: '16px 20px', borderRadius: '10px', background: isFullyPaid ? 'rgba(22,163,74,0.08)' : 'rgba(220,38,38,0.08)' }}>
                        <span style={{ fontWeight: 700, fontSize: '0.9375rem', color: '#111827' }}>{isFullyPaid ? 'Fully Paid' : 'Due Amount'}</span>
                        <span style={{ fontWeight: 700, fontSize: '1.5rem', color: isFullyPaid ? '#16A34A' : '#DC2626' }}>৳{emi.due.toLocaleString(undefined, { maximumFractionDigits: 2 })}</span>
                    </div>
                </div>
            </motion.div>
        </div>
    )
}

function EmiPayslipRow({ label, value }: { label: string; value: string }) {
    return (
        <div style={{ display: 'flex', justifyContent: 'space-between' }}>
            <span style={{ color: '#6B7280' }}>{label}</span>
            <span style={{ fontWeight: 600, color: '#111827' }}>{value}</span>
        </div>
    )
}

function EmiPayslipLine({ label, value, color }: { label: string; value: number; color?: string }) {
    return (
        <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: '0.8125rem', padding: '3px 0' }}>
            <span style={{ color: '#6B7280' }}>{label}</span>
            <span style={{ fontWeight: 600, color: color || '#111827' }}>৳{value.toLocaleString(undefined, { maximumFractionDigits: 2 })}</span>
        </div>
    )
}
