'use client'

import { useState, useEffect, useCallback, useRef } from 'react'
import { motion, AnimatePresence } from 'framer-motion'
import { useToast } from '@/lib/ToastContext'
import { getLocalDateString } from '@/lib/dateRange'
import { IconFileText, IconX, IconPrinter, IconCheckCircle, IconEdit, IconTrash, IconClock } from '@/components/icons/Icons'
import PaySlipModal from './PaySlipModal'
import OutBadge from '@/components/common/OutBadge'

export interface SalaryEntry {
    id: string
    employee_id: string
    employee: { id: string; name: string; employee_id: string | null; avatar_url: string | null; joining_date: string | null; department: string | null; is_active: boolean; payroll_extra_duty: number }
    basic_salary: number
    extra_duty: number
    // How many Extra Duty days extra_duty above was calculated from (0 = a flat manually-typed
    // amount, same as before this existed) — see EditEntryModal, which multiplies this by the
    // employee's own payroll_extra_duty rate client-side; never recomputed server-side.
    extra_duty_days: number
    // Credited for taking fewer Leave days than monthly_leave_allowance (see
    // computeLeaveSurplusBonus in src/lib/payroll.ts) — shown as an addition on top of
    // extra_duty above, kept separate so re-editing/saving Extra Duty never bakes this
    // live-computed bonus into the manually-typed value.
    leave_surplus_bonus: number
    transportation_bill: number
    snacks_bill: number
    performance_bonus: number
    festival_bonus: number
    festival_bonus_percentage: number
    advance: number
    advance_records: { date: string; amount: number }[]
    product_buy: number
    product_buy_records: { date: string; amount: number }[]
    loan: number
    loan_records: { id: string; monthly_installment: number; month_number: number; term_months: number }[]
    provident_fund: number
    provident_fund_records: { id: string; monthly_installment: number; month_number: number; duration_months: number }[]
    other_deduction: number
    payment_status: 'Paid' | 'Unpaid'
    // How much of net_payable has actually been handed over so far this month — independent of
    // payment_status, which still only ever flips to 'Paid' once (via Mark as Paid, triggering
    // settlement side effects). "Partial Paid" is a display-only state derived by comparing this
    // against net_payable (see paymentStatusLabel below), not a third payment_status value.
    paid_amount: number
    payment_method: string | null
    payment_date: string | null
    attendance: { present: number; late: number; absent: number; leave: number }
    attendance_present_override?: number | null
    attendance_leave_override?: number | null
    fine: number
    // This employee's own configured free Leave days per month (Members → Edit Member → Duty
    // Schedule → Monthly Leave Allowance), used as the quota leave_deduction below was computed
    // against — shown in the caption next to the deduction amount.
    monthly_leave_allowance: number
    // Whether this sheet's month falls on/after LEAVE_LOGIC_V2_CUTOVER_MONTH (src/lib/payroll.ts)
    // — the new Present-days-vs-required-days system only applies from that month onward, so an
    // earlier month's leave_deduction was computed with the original flat Leave-count rule
    // instead (and never has a leave_surplus_bonus, which didn't exist before that month). Used
    // purely to pick which caption wording actually describes the amount shown.
    uses_present_day_leave_calc: boolean
    // Leave days beyond monthly_leave_allowance, docked at Basic Salary / days-in-month per
    // excess day (see computeLeaveDeduction in src/lib/payroll.ts). Live-computed from
    // attendance.leave, never stored/typed in directly.
    leave_deduction: number
    net_payable: number
}

// Advance/Product Buy/Loan are intentionally not here — read-only, computed live from their
// own modules (Loan from EMI records, see src/lib/emis.ts), same as Fine. Basic Salary/
// Transportation Bill/Snacks Bill/Festival Bonus are also not here as of this month's sheet:
// they're frozen at sheet-creation time from the employee's saved payroll defaults (Members →
// Edit Member → Payroll / Festival Bonus tabs, Super Admin only) rather than being typed in
// per month here.
const EDITABLE_AMOUNT_FIELDS = [
    { key: 'extra_duty', label: 'Extra Duty' },
    { key: 'performance_bonus', label: 'Performance Bonus' },
] as const

// Same set/colors used for PR Management's payment gateway breakdown — reused here so a
// given method reads the same way everywhere in the app.
const PAYMENT_METHODS = ['bKash', 'Rocket', 'Nagad', 'Bank', 'Cash'] as const
const PAYMENT_METHOD_COLORS: Record<string, string> = {
    'bKash': '#E2136E', 'Rocket': '#8C3494', 'Nagad': '#F7941D', 'Bank': '#2563EB', 'Cash': '#10B981',
}

function currentMonth() {
    const d = new Date()
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`
}

function getAvatarColor(name: string) {
    const colors = ['#2563EB', '#1D4ED8', '#1E40AF', '#3B82F6', '#60A5FA', '#1E3A5F', '#172554', '#93C5FD']
    return colors[(name || 'U').charCodeAt(0) % colors.length]
}

function daysInMonth(month: string) {
    const [y, m] = month.split('-').map(Number)
    return new Date(y, m, 0).getDate()
}

// Describes whichever formula actually produced this entry's leave_deduction — the new
// Present-days-vs-required-days system (LEAVE_LOGIC_V2_CUTOVER_MONTH onward) or the original
// flat Leave-count rule from before it (see computeLeaveDeduction in src/lib/payroll.ts) — so a
// historical month's sheet never gets a caption describing math that isn't what actually ran.
// "required" is always against a fixed 30-day standard month (STANDARD_MONTH_DAYS in
// src/lib/payroll.ts), never the sheet's own actual calendar day count — matching the backend
// exactly, so the same employee with the same allowance reads the same "X worked of Y required"
// in a 31-day month as in a 30-day one, instead of a longer month silently demanding one extra
// day for no reason.
function leaveDeductionCaption(e: Pick<SalaryEntry, 'attendance' | 'monthly_leave_allowance' | 'uses_present_day_leave_calc'>) {
    if (e.uses_present_day_leave_calc) {
        return `${e.attendance.present} worked of ${30 - e.monthly_leave_allowance} required`
    }
    return `${e.attendance.leave} Leave, 4 free`
}

// Splits the combined Leave figure (attendance.leave already folds Absent in for a
// uses_present_day_leave_calc month — see effectiveLeaveDays in src/lib/payroll.ts) back apart
// for display only: up to the employee's own Monthly Leave Allowance counts as "Leave", anything
// BEYOND that is shown as "Abs" (e.g. 7 combined Leave+Absence days against a 4-day allowance
// displays as Leave: 4, Abs: 3), and anything UNDER the allowance is shown as "Ext" instead — e.g.
// spending only 3 of a 4-day allowance leaves 1 day unused, displayed as Leave: 3, Ext: 1, the
// same "surplus" days computeLeaveSurplusBonus already pays a bonus for (so this is never both at
// once: an entry is either short of its allowance, over it, or exactly on it). Purely a display
// split; attendance.leave itself (and every amount computed from it — leave_deduction,
// leave_surplus_bonus) is untouched.
function leaveAbsenceSplit(e: Pick<SalaryEntry, 'attendance' | 'monthly_leave_allowance'>) {
    const leave = Math.min(e.attendance.leave, e.monthly_leave_allowance)
    const abs = Math.max(e.attendance.leave - e.monthly_leave_allowance, 0)
    const ext = Math.max(e.monthly_leave_allowance - e.attendance.leave, 0)
    return { leave, abs, ext }
}

// Paid/Unpaid comes straight from payment_status (the field that actually triggers settlement
// side effects — see PUT /api/payroll/salary-entries), but "Partial Paid" is purely a display
// state: payment_status is still 'Unpaid' (nothing has been formally settled yet) while some
// non-zero Paid Amount has already been recorded against it.
function paymentStatusInfo(e: Pick<SalaryEntry, 'payment_status' | 'paid_amount'>): { label: string; color: string; bg: string } {
    if (e.payment_status === 'Paid') return { label: 'Paid', color: '#16A34A', bg: 'rgba(22,163,74,0.1)' }
    if (e.paid_amount > 0) return { label: 'Partial Paid', color: '#DC2626', bg: 'rgba(220,38,38,0.1)' }
    return { label: 'Non-Paid', color: '#6B7280', bg: 'rgba(107,114,128,0.12)' }
}

// Present days vs. the calendar month's day count — green/amber/red so a thin sheet reads
// at a glance without opening every row.
function attendanceColor(present: number, totalDays: number) {
    if (totalDays <= 0) return '#6B7280'
    const ratio = present / totalDays
    if (ratio >= 0.9) return '#16A34A'
    if (ratio >= 0.7) return '#D97706'
    return '#DC2626'
}

function formatDate(d: string | null) {
    if (!d) return '—'
    return new Date(d).toLocaleDateString('en-US', { day: '2-digit', month: 'short', year: 'numeric' })
}

// Same relative-time formatting the Daily Attendance edit modal's own Change History uses (see
// src/app/(dashboard)/attendance/page.tsx) — kept consistent so a log entry reads the same way
// anywhere in the app it's shown.
function timeAgo(dateStr: string) {
    const diff = Date.now() - new Date(dateStr).getTime()
    const mins = Math.floor(diff / 60000)
    if (mins < 1) return 'just now'
    if (mins < 60) return `${mins}m ago`
    const hrs = Math.floor(mins / 60)
    if (hrs < 24) return `${hrs}h ago`
    return new Date(dateStr).toLocaleDateString('en-US', { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' })
}

// Full date + time for the Activity Log, e.g. "Sep 16, 2026, 04:22 PM" — unlike timeAgo above,
// this never goes stale/relative, so a log entry from any point still reads exactly when it
// happened without needing to do that math in your head.
function formatLogDateTime(dateStr: string) {
    return new Date(dateStr).toLocaleString('en-US', { year: 'numeric', month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' })
}

function formatMonthLabel(month: string) {
    const [y, m] = month.split('-').map(Number)
    return new Date(y, m - 1, 1).toLocaleDateString('en-US', { month: 'long', year: 'numeric' })
}

// month/search are controlled by the parent Payroll Management page — a single shared filter
// bar above this table drives both this sheet and the Salary Dashboard cards above it.
// onPaymentUpdate is called after any successful entry save (Mark as Paid, or an edit to an
// already-Paid entry) — the parent page uses it to re-fetch the Salary Dashboard cards above,
// so a payout is reflected there immediately instead of needing a browser refresh.
export default function SalarySheet({ month = currentMonth(), search = '', onPaymentUpdate }: { month?: string; search?: string; onPaymentUpdate?: () => void }) {
    const { success: toastSuccess, error: toastError } = useToast()
    const [sheetExists, setSheetExists] = useState<boolean | null>(null)
    const [entries, setEntries] = useState<SalaryEntry[]>([])
    const [loading, setLoading] = useState(true)
    const [creating, setCreating] = useState(false)
    const [editing, setEditing] = useState<SalaryEntry | null>(null)
    const [editingAttendance, setEditingAttendance] = useState<SalaryEntry | null>(null)
    const [payslipEntry, setPayslipEntry] = useState<SalaryEntry | null>(null)
    const [markPaidEntry, setMarkPaidEntry] = useState<SalaryEntry | null>(null)
    const [activityLogEntry, setActivityLogEntry] = useState<SalaryEntry | null>(null)

    // Table is wider than the viewport, so its horizontal scrollbar normally sits below every
    // row — reaching it means scrolling all the way down first. This tracks the real table's
    // scroll range so a second, sticky-to-viewport-bottom scrollbar (rendered below) can mirror
    // it and stay reachable no matter which row is currently in view.
    const tableScrollRef = useRef<HTMLDivElement>(null)
    const fixedScrollRef = useRef<HTMLDivElement>(null)
    const syncingRef = useRef<'table' | 'fixed' | null>(null)
    const [scrollMeta, setScrollMeta] = useState({ scrollWidth: 0, clientWidth: 0 })

    const handleTableScroll = () => {
        if (syncingRef.current === 'fixed') { syncingRef.current = null; return }
        if (fixedScrollRef.current && tableScrollRef.current) {
            syncingRef.current = 'table'
            fixedScrollRef.current.scrollLeft = tableScrollRef.current.scrollLeft
        }
    }
    const handleFixedScroll = () => {
        if (syncingRef.current === 'table') { syncingRef.current = null; return }
        if (tableScrollRef.current && fixedScrollRef.current) {
            syncingRef.current = 'fixed'
            tableScrollRef.current.scrollLeft = fixedScrollRef.current.scrollLeft
        }
    }

    const load = useCallback(async (m: string) => {
        setLoading(true)
        try {
            const res = await fetch(`/api/payroll/salary-sheets?month=${m}`)
            if (res.ok) {
                const json = await res.json()
                setSheetExists(!!json.sheet)
                setEntries(json.entries || [])
            }
        } finally {
            setLoading(false)
        }
    }, [])

    useEffect(() => { load(month) }, [month, load])

    // Keeps the fixed scrollbar's own scroll range in sync with the real table's — recomputed
    // whenever the table's size changes (new rows loaded, window resized, sidebar collapsed/
    // expanded all change the available width without necessarily firing a load()).
    useEffect(() => {
        const el = tableScrollRef.current
        if (!el) return
        const update = () => setScrollMeta({ scrollWidth: el.scrollWidth, clientWidth: el.clientWidth })
        update()
        const ro = new ResizeObserver(update)
        ro.observe(el)
        return () => ro.disconnect()
    }, [entries, sheetExists])

    const handleCreate = async () => {
        setCreating(true)
        try {
            const res = await fetch('/api/payroll/salary-sheets', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ month }),
            })
            if (res.ok) {
                const json = await res.json()
                setSheetExists(true)
                setEntries(json.entries || [])
                toastSuccess('Salary sheet created')
            } else {
                const err = await res.json()
                toastError(err.error || 'Failed to create salary sheet')
            }
        } finally {
            setCreating(false)
        }
    }

    const totalDays = daysInMonth(month)
    // Paid Amount/Due Amount/Partial Paid only mean anything from PAID_AMOUNT_FEATURE_CUTOVER_MONTH
    // onward (see that constant in src/lib/payroll.ts) — an older sheet's paid_amount is just the
    // migration's default 0 for every row, never actually tracked, so those columns and the
    // Partial Payment tab stay hidden for it and it falls back to the original simple Paid/
    // Non-Paid badge + single-shot Mark as Paid instead.
    const showPaidAmountFeature = month >= '2026-09'
    const q = search.trim().toLowerCase()
    const filteredEntries = (q
        ? entries.filter(e => e.employee.name.toLowerCase().includes(q) || (e.employee.employee_id || '').toLowerCase().includes(q))
        : entries
    )
        // Deactivated (OUT) employees sink to the bottom of the sheet instead of sitting wherever
        // their sort_order happens to place them — a stable sort, so everyone's relative order
        // within "still active" and within "OUT" is otherwise untouched.
        .slice()
        .sort((a, b) => Number(!a.employee.is_active) - Number(!b.employee.is_active))

    // Columns with no non-zero value anywhere on this sheet are hidden entirely (header + every
    // row's cell) — decided against the full sheet (`entries`), not the search-filtered list, so
    // a column never flickers in/out purely from typing a search query. Basic Salary and the
    // Total Earning/Total Deductions/Payable Salary summary columns are deliberately excluded —
    // those always show regardless of whether they happen to be zero this month.
    const showTransportBill = entries.some(e => e.transportation_bill > 0)
    const showSnacksBill = entries.some(e => e.snacks_bill > 0)
    const showFestivalBonus = entries.some(e => e.festival_bonus > 0)
    const showExtraDuty = entries.some(e => (e.extra_duty + e.leave_surplus_bonus) > 0)
    const showPerformanceBonus = entries.some(e => e.performance_bonus > 0)
    const showLeaveDeduction = entries.some(e => e.leave_deduction > 0)
    const showAdvance = entries.some(e => e.advance > 0)
    const showLoan = entries.some(e => e.loan > 0)
    const showProvidentFund = entries.some(e => e.provident_fund > 0)
    const showProductBuy = entries.some(e => e.product_buy > 0)
    const showFine = entries.some(e => e.fine > 0)

    return (
        <div>
            <motion.div initial={{ opacity: 0, y: 8 }} animate={{ opacity: 1, y: 0 }} transition={{ duration: 0.3 }}
                style={{ marginBottom: '36px', textAlign: 'center' }}>
                <h2 style={{ fontSize: '1.25rem', fontWeight: 700, letterSpacing: '-0.02em' }}>{formatMonthLabel(month)} Employee Salary Sheet</h2>
            </motion.div>

            {loading && (
                <div className="card" style={{ padding: '40px', textAlign: 'center' }}>
                    <span className="spinner" style={{ margin: '0 auto', display: 'block', width: '32px', height: '32px' }} />
                </div>
            )}

            {!loading && sheetExists === false && (
                <div className="card" style={{ padding: '32px', display: 'flex', flexDirection: 'column', alignItems: 'center', gap: '12px', textAlign: 'center' }}>
                    <IconFileText size={28} color="var(--color-text-tertiary)" />
                    <div style={{ fontSize: '0.9375rem', fontWeight: 600 }}>No salary sheet for this month yet</div>
                    <div style={{ fontSize: '0.8125rem', color: 'var(--color-text-tertiary)' }}>Create one to auto-load active employees and start entering salary amounts.</div>
                    <button className="btn btn-primary" disabled={creating} onClick={handleCreate} style={{ marginTop: '8px' }}>
                        {creating ? (
                            <span style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
                                <span className="spinner" style={{ width: '16px', height: '16px', borderColor: 'rgba(255,255,255,0.3)', borderTopColor: 'white' }} />
                                Creating...
                            </span>
                        ) : 'Create Salary Sheet'}
                    </button>
                </div>
            )}

            {!loading && sheetExists && (
                <div ref={tableScrollRef} className="card payroll-table-scroll" style={{ overflowX: 'auto', padding: 0 }} onScroll={handleTableScroll}>
                    <table className="table payroll-grid-table" style={{ whiteSpace: 'nowrap' }}>
                        <thead>
                            <tr>
                                <th className="sticky-col-1">SL</th>
                                <th className="sticky-col-2">Employee</th>
                                <th>Department</th>
                                <th>Attendance (Day)</th>
                                <th className="earn-col">Basic Salary</th>
                                {showTransportBill && <th className="earn-col">Transport Bill</th>}
                                {showSnacksBill && <th className="earn-col">Snacks Bill</th>}
                                {showFestivalBonus && <th className="earn-col">Festival Bonus</th>}
                                {showExtraDuty && <th className="earn-col">Extra Duty</th>}
                                {showPerformanceBonus && <th className="earn-col">Performance Bonus</th>}
                                <th className="earning-highlight-col" style={{ fontWeight: 800,color: "#f81dd4"  }}>Total Earning</th>
                                {showLeaveDeduction && <th className="deduct-col deduct-col-first">Leave Deduction</th>}
                                {showAdvance && <th className="deduct-col">Salary Advance</th>}
                                {showLoan && <th className="deduct-col">Loan</th>}
                                {showProvidentFund && <th className="deduct-col">Security Insurance</th>}
                                {showProductBuy && <th className="deduct-col">Product Buy</th>}
                                {showFine && <th className="deduct-col">Monthly Fine</th>}
                                <th className="deduction-highlight-col" style={{ fontWeight: 800,color: "#f81dd4"  }}>Total Deductions</th>
                                <th className="payable-highlight" style={{ fontWeight: 800,color: "#f81dd4"  }}>Payable Salary</th>
                                {showPaidAmountFeature && <th>Paid Amount</th>}
                                {showPaidAmountFeature && <th>Due Amount</th>}
                                <th>Paid / Non-Paid</th>
                                <th>Payment Method</th>
                                <th>Payment Date</th>
                                <th>Pay Slip</th>
                                <th>Activity Log</th>
                            </tr>
                        </thead>
                        <tbody>
                            {filteredEntries.map((e, i) => (
                                <tr key={e.id} onClick={() => setEditing(e)} style={{ cursor: 'pointer' }}>
                                    <td className="sticky-col-1">{i + 1}</td>
                                    <td className="sticky-col-2" style={e.payment_status === 'Paid' ? { background: '#DCFCE7' } : undefined}>
                                        <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
                                            <div className="avatar avatar-sm" style={{ background: getAvatarColor(e.employee.name), overflow: 'hidden', flexShrink: 0, width: 28, height: 28, fontSize: '0.75rem' }}>
                                                {e.employee.avatar_url ? (
                                                    <img src={e.employee.avatar_url} alt="" style={{ width: '100%', height: '100%', objectFit: 'cover' }} />
                                                ) : (e.employee.name || 'U')[0].toUpperCase()}
                                            </div>
                                            <div>
                                                <div style={{ fontWeight: 600, display: 'flex', alignItems: 'center', gap: '6px' }}>
                                                    {e.employee.name}
                                                    {!e.employee.is_active && <OutBadge />}
                                                </div>
                                                <div style={{ fontSize: '0.75rem', color: 'var(--color-text-tertiary)' }}>{e.employee.employee_id || '—'}</div>
                                            </div>
                                        </div>
                                    </td>
                                    <td>{e.employee.department || '—'}</td>
                                    <td>
                                        <div style={{ display: 'flex', alignItems: 'center', gap: '4px' }}>
                                            <span style={{ fontWeight: 700, color: attendanceColor(e.attendance.present, totalDays) }}>{e.attendance.present}</span>
                                            <span style={{ color: 'var(--color-text-tertiary)' }}> / {totalDays}</span>
                                            <button className="btn btn-secondary btn-sm" title="Edit Present/Leave days"
                                                style={{ padding: '2px 5px', color: '#7C3AED', flexShrink: 0 }}
                                                onClick={(ev) => { ev.stopPropagation(); setEditingAttendance(e) }}>
                                                <IconEdit size={12} />
                                            </button>
                                        </div>
                                        <div style={{ fontSize: '0.6875rem', color: 'var(--color-text-tertiary)', marginTop: '2px' }}>
                                            {e.uses_present_day_leave_calc ? (() => {
                                                const { leave, abs, ext } = leaveAbsenceSplit(e)
                                                return <>
                                                    Leave: {leave}
                                                    {abs > 0 && <span style={{ color: '#DC2626' }}> · Abs: {abs}</span>}
                                                    {ext > 0 && <span style={{ color: '#16A34A' }}> · Ext: {ext}</span>}
                                                </>
                                            })() : <>Leave: {e.attendance.leave}</>}
                                            {(e.attendance_present_override != null || e.attendance_leave_override != null) && (
                                                <span title="Manually adjusted for this month" style={{ marginLeft: '4px', color: '#7C3AED', fontWeight: 600 }}>•adjusted</span>
                                            )}
                                        </div>
                                    </td>
                                    <td className="earn-col" style={{ color: e.basic_salary > 0 ? '#16A34A' : undefined }}>৳{e.basic_salary.toLocaleString()}</td>
                                    {showTransportBill && <td className="earn-col" style={{ color: e.transportation_bill > 0 ? '#16A34A' : undefined }}>৳{e.transportation_bill.toLocaleString()}</td>}
                                    {showSnacksBill && <td className="earn-col" style={{ color: e.snacks_bill > 0 ? '#16A34A' : undefined }}>৳{e.snacks_bill.toLocaleString()}</td>}
                                    {showFestivalBonus && (
                                        <td className="earn-col" style={{ color: e.festival_bonus > 0 ? '#16A34A' : undefined }}>
                                            ৳{e.festival_bonus.toLocaleString()}
                                            {e.festival_bonus_percentage > 0 && (
                                                <span style={{ fontSize: '0.6875rem', color: 'var(--color-text-tertiary)', marginLeft: '4px' }}>({e.festival_bonus_percentage}%)</span>
                                            )}
                                        </td>
                                    )}
                                    {showExtraDuty && (
                                        <td className="earn-col" style={{ color: (e.extra_duty + e.leave_surplus_bonus) > 0 ? '#16A34A' : undefined }}>
                                            ৳{(e.extra_duty + e.leave_surplus_bonus).toLocaleString()}
                                            {e.extra_duty_days > 0 && (
                                                <div style={{ fontSize: '0.6875rem', color: 'var(--color-text-tertiary)' }}>
                                                    ({e.extra_duty_days} day{e.extra_duty_days !== 1 ? 's' : ''} × ৳{e.employee.payroll_extra_duty.toLocaleString()})
                                                </div>
                                            )}
                                            {e.leave_surplus_bonus > 0 && (
                                                <div style={{ fontSize: '0.6875rem', color: 'var(--color-text-tertiary)' }}>
                                                    (+৳{e.leave_surplus_bonus.toLocaleString()} unused leave)
                                                </div>
                                            )}
                                        </td>
                                    )}
                                    {showPerformanceBonus && <td className="earn-col" style={{ color: e.performance_bonus > 0 ? '#16A34A' : undefined }}>৳{e.performance_bonus.toLocaleString()}</td>}
                                    <td className="earning-highlight-col" style={{ color: '#16A34A', fontWeight: 600 }}>
                                        ৳{(e.basic_salary + e.extra_duty + e.leave_surplus_bonus + e.transportation_bill + e.snacks_bill + e.performance_bonus + e.festival_bonus).toLocaleString()}
                                    </td>
                                    {showLeaveDeduction && (
                                        <td className="deduct-col deduct-col-first" style={{ color: e.leave_deduction > 0 ? '#DC2626' : undefined }}>
                                            ৳{e.leave_deduction.toLocaleString()}
                                            {e.leave_deduction > 0 && (
                                                <div style={{ fontSize: '0.6875rem', color: 'var(--color-text-tertiary)' }}>
                                                    ({leaveDeductionCaption(e)})
                                                </div>
                                            )}
                                        </td>
                                    )}
                                    {showAdvance && (
                                        <td className="deduct-col" style={{ color: e.advance > 0 ? '#DC2626' : undefined }}>
                                            ৳{e.advance.toLocaleString()}
                                        </td>
                                    )}
                                    {showLoan && (
                                        <td className="deduct-col" style={{ color: e.loan > 0 ? '#DC2626' : undefined }}>
                                            ৳{e.loan.toLocaleString()}
                                            {e.loan_records.length > 0 && (
                                                <div style={{ fontSize: '0.6875rem', color: 'var(--color-text-tertiary)' }}>
                                                    ({e.loan_records.map(r => `${r.month_number}/${r.term_months}`).join(', ')} Installment)
                                                </div>
                                            )}
                                        </td>
                                    )}
                                    {showProvidentFund && (
                                        <td className="deduct-col" style={{ color: e.provident_fund > 0 ? '#DC2626' : undefined }}>
                                            ৳{e.provident_fund.toLocaleString()}
                                            {e.provident_fund_records.length > 0 && (
                                                <div style={{ fontSize: '0.6875rem', color: 'var(--color-text-tertiary)' }}>
                                                    ({e.provident_fund_records.map(r => `${r.month_number}/${r.duration_months}`).join(', ')} Installment)
                                                </div>
                                            )}
                                        </td>
                                    )}
                                    {showProductBuy && (
                                        <td className="deduct-col" style={{ color: e.product_buy > 0 ? '#DC2626' : undefined }}>
                                            ৳{e.product_buy.toLocaleString()}
                                        </td>
                                    )}
                                    {showFine && <td className="deduct-col" style={{ color: e.fine > 0 ? '#DC2626' : undefined }}>৳{e.fine.toLocaleString()}</td>}
                                    <td className="deduction-highlight-col" style={{ color: '#DC2626', fontWeight: 600 }}>
                                        ৳{(e.fine + e.advance + e.product_buy + e.loan + e.provident_fund + e.leave_deduction + e.other_deduction).toLocaleString()}
                                    </td>
                                    <td className="payable-highlight">
                                        <span style={{ display: 'inline-block', padding: '4px 12px', borderRadius: '6px', border: '2px solid #16A34A', background: 'rgba(22, 163, 74, 0.12)', boxShadow: '0 1px 3px rgba(22, 163, 74, 0.3)', fontWeight: 800, fontSize: '0.9375rem', color: '#16A34A' }}>
                                            ৳{e.net_payable.toLocaleString()}
                                        </span>
                                    </td>
                                    {showPaidAmountFeature && (
                                        <td style={{ color: e.paid_amount > 0 ? '#16A34A' : undefined }}>৳{e.paid_amount.toLocaleString()}</td>
                                    )}
                                    {showPaidAmountFeature && (
                                        <td style={{ color: Math.max(0, e.net_payable - e.paid_amount) > 0 ? '#DC2626' : undefined }}>
                                            ৳{Math.max(0, e.net_payable - e.paid_amount).toLocaleString()}
                                        </td>
                                    )}
                                    <td>
                                        <div style={{ display: 'flex', alignItems: 'center', gap: '6px' }}>
                                            {(() => {
                                                // Pre-cutover sheets never had Paid Amount tracked, so "Partial
                                                // Paid" can't mean anything real for them — always the original
                                                // plain Paid/Non-Paid label instead of paymentStatusInfo's 3-state
                                                // version, regardless of whatever paid_amount happens to hold.
                                                const status = showPaidAmountFeature
                                                    ? paymentStatusInfo(e)
                                                    : (e.payment_status === 'Paid'
                                                        ? { label: 'Paid', color: '#16A34A', bg: 'rgba(22,163,74,0.1)' }
                                                        : { label: 'Non-Paid', color: '#6B7280', bg: 'rgba(107,114,128,0.12)' })
                                                return (
                                                    <span style={{ padding: '2px 10px', borderRadius: '6px', fontSize: '0.6875rem', fontWeight: 600, color: status.color, background: status.bg }}>
                                                        {status.label}
                                                    </span>
                                                )
                                            })()}
                                            {e.payment_status !== 'Paid' && (
                                                <button className="btn btn-secondary btn-sm" title="Mark as Paid"
                                                    style={{ padding: '2px 8px', fontSize: '0.6875rem', color: '#16A34A' }}
                                                    onClick={(ev) => { ev.stopPropagation(); setMarkPaidEntry(e) }}>
                                                    <IconCheckCircle size={13} />
                                                </button>
                                            )}
                                        </div>
                                    </td>
                                    <td>
                                        {e.payment_method ? (
                                            <span style={{ padding: '2px 8px', borderRadius: '6px', fontSize: '0.6875rem', fontWeight: 600, color: PAYMENT_METHOD_COLORS[e.payment_method] || '#6B7280', background: `${PAYMENT_METHOD_COLORS[e.payment_method] || '#6B7280'}15` }}>
                                                {e.payment_method}
                                            </span>
                                        ) : '—'}
                                    </td>
                                    <td>{formatDate(e.payment_date)}</td>
                                    <td>
                                        <button className="btn btn-secondary btn-sm" style={{ color: '#2563EB' }} onClick={(ev) => { ev.stopPropagation(); setPayslipEntry(e) }}>
                                            <IconPrinter size={14} /> Pay Slip
                                        </button>
                                    </td>
                                    <td>
                                        <button className="btn btn-secondary btn-sm" title="View change history" style={{ color: '#7C3AED' }}
                                            onClick={(ev) => { ev.stopPropagation(); setActivityLogEntry(e) }}>
                                            <IconClock size={14} /> Log
                                        </button>
                                    </td>
                                </tr>
                            ))}
                            {filteredEntries.length === 0 && (
                                <tr><td colSpan={showPaidAmountFeature ? 25 : 23} style={{ textAlign: 'center', color: 'var(--color-text-tertiary)', padding: '24px' }}>{q ? 'No employees match your search.' : 'No active employees found.'}</td></tr>
                            )}
                        </tbody>
                    </table>
                </div>
            )}

            {!loading && sheetExists && scrollMeta.scrollWidth > scrollMeta.clientWidth && (
                <div ref={fixedScrollRef} className="payroll-fixed-scrollbar" onScroll={handleFixedScroll}>
                    <div style={{ width: scrollMeta.scrollWidth, height: 1 }} />
                </div>
            )}

            <AnimatePresence>
                {editing && (
                    <EditEntryModal
                        entry={editing}
                        showPaidAmountFeature={showPaidAmountFeature}
                        onClose={() => setEditing(null)}
                        onSaved={(updated) => {
                            setEntries(prev => prev.map(e => e.id === updated.id ? updated : e))
                            setEditing(null)
                            onPaymentUpdate?.()
                        }}
                    />
                )}
            </AnimatePresence>

            <AnimatePresence>
                {editingAttendance && (
                    <EditAttendanceModal
                        entry={editingAttendance}
                        totalDays={totalDays}
                        onClose={() => setEditingAttendance(null)}
                        onSaved={(updated) => {
                            setEntries(prev => prev.map(e => e.id === updated.id ? updated : e))
                            setEditingAttendance(null)
                        }}
                    />
                )}
            </AnimatePresence>

            <AnimatePresence>
                {payslipEntry && (
                    <PaySlipModal
                        entry={payslipEntry}
                        month={month}
                        totalDays={totalDays}
                        onClose={() => setPayslipEntry(null)}
                    />
                )}
            </AnimatePresence>

            <AnimatePresence>
                {markPaidEntry && (
                    <MarkPaidModal
                        entry={markPaidEntry}
                        showPaidAmountFeature={showPaidAmountFeature}
                        onClose={() => setMarkPaidEntry(null)}
                        onSaved={(updated) => {
                            setEntries(prev => prev.map(e => e.id === updated.id ? updated : e))
                            setMarkPaidEntry(null)
                            onPaymentUpdate?.()
                        }}
                    />
                )}
            </AnimatePresence>

            <AnimatePresence>
                {activityLogEntry && (
                    <ActivityLogModal entry={activityLogEntry} onClose={() => setActivityLogEntry(null)} />
                )}
            </AnimatePresence>

            {/* Excel/Sheets-style grid borders, scoped to this table only — the shared
                .table class elsewhere in the app keeps its row-only borders. SL and Employee
                stay pinned to the left edge while the rest of the (wide) table scrolls, so
                the row's owner is always visible. */}
            <style jsx>{`
                .payroll-grid-table {
                    border-collapse: collapse;
                }
                .payroll-grid-table th,
                .payroll-grid-table td {
                    border: 1px solid var(--color-border-light);
                }
                /* Header labels wrap onto two lines (e.g. "Basic Salary" → "Basic" / "Salary")
                   instead of forcing the whole column wide enough for one line — the table's
                   own whiteSpace:nowrap (kept for the data cells, so amounts stay unbroken)
                   is overridden here just for th, so columns shrink to fit their (short)
                   amount values instead of their longer header text. */
                .payroll-grid-table th {
                    white-space: normal;
                    line-height: 1.3;
                }
                .payroll-grid-table .sticky-col-1,
                .payroll-grid-table .sticky-col-2 {
                    position: sticky;
                    background: var(--color-surface);
                    z-index: 1;
                }
                .payroll-grid-table .sticky-col-1 {
                    left: 0;
                    width: 48px;
                }
                .payroll-grid-table .sticky-col-2 {
                    left: 48px;
                }
                /* A real border-right (or a box-shadow) painted directly on a position:sticky
                   table cell doesn't reliably repaint during horizontal scroll in every browser
                   — it can lag behind instead of tracking the cell. An ::after pseudo-element is
                   a child of that sticky cell, so it's carried along with it pixel-for-pixel,
                   scrolling/sticking exactly like the SL and Employee columns themselves do. */
                .payroll-grid-table .sticky-col-2::after {
                    content: '';
                    position: absolute;
                    top: 0;
                    right: -3px;
                    width: 3px;
                    height: 100%;
                    background: #7C3AED;
                    box-shadow: 2px 0 6px -1px rgba(124, 58, 237, 0.4);
                    pointer-events: none;
                }
                .payroll-grid-table thead .sticky-col-1,
                .payroll-grid-table thead .sticky-col-2 {
                    z-index: 2;
                }
                .payroll-grid-table tbody tr:hover .sticky-col-1,
                .payroll-grid-table tbody tr:hover .sticky-col-2 {
                    background: var(--color-surface-hover);
                }
                /* Groups the earning columns (Basic Salary → Performance Bonus) and deduction
                   columns (Salary Advance → Monthly Fine) into two visually distinct sections
                   — same border color on every edge within a section so collapsed borders
                   merge cleanly with no doubling. The blue divider that used to sit right at the
                   Performance Bonus/Salary Advance boundary now lives on Total Earning's own
                   right edge instead (below), since that column sits between the two sections. */
                .payroll-grid-table .earn-col {
                    border: 1px solid rgba(22, 163, 74, 0.35);
                    background: rgba(22, 163, 74, 0.05);
                }
                .payroll-grid-table .deduct-col {
                    border: 1px solid rgba(220, 38, 38, 0.35);
                    background: rgba(220, 38, 38, 0.05);
                }
                .payroll-grid-table .deduct-col-first {
                    border-left: 3px solid var(--color-primary, #2563EB);
                }
                /* The shared .table tr:hover td rule (globals.css) paints every cell in a
                   hovered row with the same neutral hover background, which washes out the
                   green/red section colors above. These rules are conditioned on tr:hover and
                   target .earn-col/.deduct-col specifically, so they win out over that shared
                   rule for just those cells — a bit stronger than the resting rgba(...,0.05) so
                   the hover is still felt, while every other column keeps the normal hover. */
                .payroll-grid-table tbody tr:hover .earn-col {
                    background: rgba(22, 163, 74, 0.16);
                }
                .payroll-grid-table tbody tr:hover .deduct-col {
                    background: rgba(220, 38, 38, 0.16);
                }
                /* Total Earning (right after Performance Bonus), Total Deductions (right after
                   Monthly Fine), and Payable Salary are each their own standalone, fully boxed
                   column now — a solid border on all four sides in that column's own color,
                   rather than sharing one outline as a contiguous group, since they're no longer
                   adjacent to each other in the column order.
                   Total Earning's right edge (facing Salary Advance) is bold red rather than its
                   own green, and Total Deductions is bold red on every side it owns (it gives up
                   its left edge entirely — border-left: none — so nothing competes with Monthly
                   Fine's own border there; its bold red sits on the right instead, facing
                   Payable Salary, which in turn gives up its own border-left so the two don't
                   collide on that shared edge). */
                .payroll-grid-table .earning-highlight-col {
                    border-top: 3px solid #15803c6c;
                    border-bottom: 3px solid #15803c6c;
                    border-left: 3px solid #15803c6c;
                    border-right: 3px solid #B91C1C;
                    background: rgba(22, 163, 74, 0.06);
                }
                .payroll-grid-table tbody tr:hover .earning-highlight-col {
                    background: rgba(22, 163, 74, 0.16);
                }
                .payroll-grid-table .deduction-highlight-col {
                    border-top: 3px solid #b91c1c6c;
                    border-bottom: 3px solid #b91c1c6c;
                    border-left: 3px solid #b91c1c6c;
                    border-right: 3px solid #B91C1C;
                    background: rgba(220, 38, 38, 0.06);
                }
                .payroll-grid-table tbody tr:hover .deduction-highlight-col {
                    background: rgba(220, 38, 38, 0.16);
                }
                /* Payable Salary is the row's final, most important figure, so it gets the
                   strongest visual treatment: a solid yellow box border plus a richer green wash
                   (deeper than the earn-col tint) and an inset ring for extra definition —
                   stronger again on hover, same pattern as the rules above, so the hover state
                   doesn't wash it out via the shared .table tr:hover td rule. No border-left —
                   Total Deductions already owns that shared edge with its own bold red left
                   border, so this doesn't compete with it there. */
                .payroll-grid-table .payable-highlight {
                    border-top: 3px solid #c8ff0398;
                    border-right: 3px solid #c8ff0398;
                    border-bottom: 3px solid #c8ff0398;
                    background: rgba(22, 163, 74, 0.12);
                    box-shadow: inset 0 0 0 1px rgba(22, 163, 74, 0.25);
                }
                .payroll-grid-table tbody tr:hover .payable-highlight {
                    background: rgba(22, 163, 74, 0.22);
                }
                /* Second, sticky-to-viewport-bottom horizontal scrollbar mirroring the real
                   table's scroll range (kept in sync via the ref/onScroll wiring above) — stays
                   reachable while scrolling through rows instead of requiring a trip to the
                   bottom of the table to grab the native one. Sits in normal document flow (a
                   sibling of the table card, same width as the content column), so it naturally
                   stays clear of the sidebar and follows it collapsing/expanding. */
                /* The real table container is still scrollable (drag, trackpad, keyboard) —
                   only its own native scrollbar is hidden, so the sticky bar below is the one
                   visible horizontal scrollbar instead of the two stacking on top of each other. */
                .payroll-table-scroll {
                    scrollbar-width: none;
                    -ms-overflow-style: none;
                }
                .payroll-table-scroll::-webkit-scrollbar {
                    display: none;
                }
                /* Fixed header row: the table box is its own scroll area (capped at the screen
                   height), so the header row stays pinned at its top while scrolling rows.
                   (A sticky header can't follow the page itself — the horizontal-scroll box
                   around the table would hold it in place.) */
                .payroll-table-scroll {
                    max-height: calc(100vh - var(--header-height, 64px) - 40px);
                    overflow-y: auto;
                    overscroll-behavior-y: auto;
                }
                .payroll-grid-table thead th {
                    position: sticky;
                    top: 0;
                    z-index: 2;
                    box-shadow: inset 0 -1px 0 var(--color-border-light);
                }
                .payroll-grid-table thead .sticky-col-1,
                .payroll-grid-table thead .sticky-col-2 {
                    z-index: 4;
                }
                /* Header cells must be opaque so rows don't show through while pinned —
                   same tints as before, laid over the solid surface colour. */
                .payroll-grid-table thead .earn-col {
                    background: linear-gradient(rgba(22, 163, 74, 0.05), rgba(22, 163, 74, 0.05)), var(--color-surface);
                }
                .payroll-grid-table thead .deduct-col {
                    background: linear-gradient(rgba(220, 38, 38, 0.05), rgba(220, 38, 38, 0.05)), var(--color-surface);
                }
                .payroll-grid-table thead .earning-highlight-col {
                    background: linear-gradient(rgba(22, 163, 74, 0.06), rgba(22, 163, 74, 0.06)), var(--color-surface);
                }
                .payroll-grid-table thead .deduction-highlight-col {
                    background: linear-gradient(rgba(220, 38, 38, 0.06), rgba(220, 38, 38, 0.06)), var(--color-surface);
                }
                .payroll-grid-table thead .payable-highlight {
                    background: linear-gradient(rgba(22, 163, 74, 0.12), rgba(22, 163, 74, 0.12)), var(--color-surface);
                    box-shadow: inset 0 0 0 1px rgba(22, 163, 74, 0.25);
                }
                .payroll-fixed-scrollbar {
                    position: sticky;
                    bottom: 0;
                    overflow-x: auto;
                    overflow-y: hidden;
                    height: 14px;
                    margin-top: -1px;
                    background: var(--color-surface);
                    border: 1px solid var(--color-border-light);
                    border-top: none;
                    border-radius: 0 0 var(--radius-lg) var(--radius-lg);
                    z-index: 3;
                }
            `}</style>
        </div>
    )
}

function EditEntryModal({ entry, showPaidAmountFeature, onClose, onSaved }: { entry: SalaryEntry; showPaidAmountFeature: boolean; onClose: () => void; onSaved: (e: SalaryEntry) => void }) {
    const { success: toastSuccess, error: toastError } = useToast()
    // Held as raw strings while editing (same pattern as the Requisition quantity field) so
    // deleting the "0" to type a fresh number leaves the field genuinely empty instead of
    // snapping back to "0" on every keystroke.
    // Extra Duty itself is no longer hand-edited here — it's entirely auto-computed (Leave
    // Surplus Bonus, priced off the employee's Extra Duty rate — see computeLeaveSurplusBonus in
    // src/lib/payroll.ts), so `extra_duty` below is read-only context for Net Payable/the
    // caption, carried through unchanged rather than offered as an input.
    const [amounts, setAmounts] = useState({
        extra_duty: String(entry.extra_duty),
        performance_bonus: String(entry.performance_bonus),
    })
    const [saving, setSaving] = useState(false)

    const numAmounts = {
        extra_duty: Math.max(0, Number(amounts.extra_duty) || 0),
        performance_bonus: Math.max(0, Number(amounts.performance_bonus) || 0),
    }
    // Paid Amount is no longer hand-edited here — it's only ever moved by the Mark as Paid
    // modal's Full/Partial Payment flows (see MarkPaidModal), so this form just reflects
    // whatever the entry already has and lets the settlement/partial-payment endpoints own it.
    // Never surfaced for a pre-cutover sheet (showPaidAmountFeature false) — see
    // PAID_AMOUNT_FEATURE_CUTOVER_MONTH in src/lib/payroll.ts.
    const isPartialPaid = showPaidAmountFeature && entry.payment_status !== 'Paid' && entry.paid_amount > 0

    const netPayable = entry.basic_salary + numAmounts.extra_duty + entry.leave_surplus_bonus + entry.transportation_bill + entry.snacks_bill
        + numAmounts.performance_bonus + entry.festival_bonus - entry.fine - entry.advance - entry.product_buy - entry.loan - entry.provident_fund - entry.leave_deduction - entry.other_deduction

    // Marking Paid/Partial Paid now lives exclusively in the dedicated "Mark as Paid" button
    // next to the Status column (see MarkPaidModal) — this form only ever touches Extra Duty/
    // Performance Bonus, so payment_status/payment_method/payment_date are never sent here and
    // stay exactly as they already are on the entry.
    const handleSave = async () => {
        setSaving(true)
        try {
            const res = await fetch('/api/payroll/salary-entries', {
                method: 'PUT',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ id: entry.id, ...numAmounts }),
            })
            if (res.ok) {
                onSaved({ ...entry, ...numAmounts, net_payable: netPayable })
                toastSuccess('Salary entry updated')
            } else {
                const err = await res.json()
                toastError(err.error || 'Failed to update')
            }
        } finally {
            setSaving(false)
        }
    }

    return (
        <div className="modal-overlay" onClick={onClose}>
            <motion.div initial={{ opacity: 0, scale: 0.96, y: 10 }} animate={{ opacity: 1, scale: 1, y: 0 }} exit={{ opacity: 0, scale: 0.96, y: 10 }}
                className="modal" style={{ maxWidth: '600px' }} onClick={e => e.stopPropagation()}>
                <div className="modal-header">
                    <div className="modal-title">{entry.employee.name}</div>
                    <button onClick={onClose} style={{ background: 'none', border: 'none', cursor: 'pointer', display: 'flex', color: 'var(--color-text-tertiary)' }}><IconX size={18} /></button>
                </div>

                <div className="modal-body" style={{ display: 'flex', flexDirection: 'column', gap: '16px' }}>
                    <div style={{ display: 'grid', gridTemplateColumns: 'repeat(2, 1fr)', gap: '10px', padding: '12px', borderRadius: '10px', background: 'var(--color-bg-secondary)' }}>
                        <ReadOnlyField label="Employee ID" value={entry.employee.employee_id || '—'} />
                        <ReadOnlyField label="Department" value={entry.employee.department || '—'} />
                        <ReadOnlyField label="Attendance" value={`${entry.attendance.present} present, ${entry.attendance.absent} absent`} />
                        <ReadOnlyField label="Leave Days" value={String(entry.attendance.leave)} />
                        <ReadOnlyField label="Leave Deduction" value={`৳${entry.leave_deduction.toLocaleString()}${entry.leave_deduction > 0 ? ` (${leaveDeductionCaption(entry)})` : ''}`} />
                        <ReadOnlyField label="Basic Salary" value={`৳${entry.basic_salary.toLocaleString()}`} />
                        <ReadOnlyField label="Transportation Bill" value={`৳${entry.transportation_bill.toLocaleString()}`} />
                        <ReadOnlyField label="Snacks Bill" value={`৳${entry.snacks_bill.toLocaleString()}`} />
                        <ReadOnlyField label="Festival Bonus" value={`৳${entry.festival_bonus.toLocaleString()}`} />
                        <ReadOnlyField label="Fine" value={`৳${entry.fine.toLocaleString()}`} />
                        <ReadOnlyField label="Advance" value={`৳${entry.advance.toLocaleString()}${entry.advance_records.length > 1 ? ` (${entry.advance_records.length} records)` : ''}`} />
                        <ReadOnlyField label="Product Buy" value={`৳${entry.product_buy.toLocaleString()}${entry.product_buy_records.length > 1 ? ` (${entry.product_buy_records.length} records)` : ''}`} />
                        <ReadOnlyField label="Loan" value={`৳${entry.loan.toLocaleString()}${entry.loan_records.length > 1 ? ` (${entry.loan_records.length} EMIs)` : ''}`} />
                        <ReadOnlyField label="Provident Fund" value={`৳${entry.provident_fund.toLocaleString()}${entry.provident_fund_records.length > 1 ? ` (${entry.provident_fund_records.length} records)` : ''}`} />
                    </div>

                    <div style={{ display: 'grid', gridTemplateColumns: 'repeat(2, 1fr)', gap: '12px' }}>
                        {EDITABLE_AMOUNT_FIELDS.map(f => {
                            if (f.key === 'extra_duty') {
                                const num = Number(amounts.extra_duty)
                                // This auto-computed-only behavior (Extra Duty entirely driven by
                                // the Leave Surplus Bonus — see computeLeaveSurplusBonus in
                                // src/lib/payroll.ts) only applies from
                                // LEAVE_LOGIC_V2_CUTOVER_MONTH onward, same as every other new
                                // leave-logic feature in this file. A pre-cutover month never has
                                // a surplus bonus (it's always 0 there), so it keeps the original
                                // flat manually-typed Extra Duty field exactly as it always worked.
                                if (!entry.uses_present_day_leave_calc) {
                                    return (
                                        <div key={f.key}>
                                            <label className="form-label">Extra Duty</label>
                                            <input className="form-input" type="number" min={0} value={amounts.extra_duty}
                                                style={{ color: num < 0 ? '#DC2626' : num > 0 ? '#16A34A' : undefined, fontWeight: num !== 0 ? 600 : undefined }}
                                                onFocus={e => e.target.select()}
                                                onChange={e => setAmounts(prev => ({ ...prev, extra_duty: e.target.value }))} />
                                        </div>
                                    )
                                }
                                // Not editable here at all — this cell is just read-only context,
                                // same figure shown on the sheet's Extra Duty column.
                                return (
                                    <div key={f.key}>
                                        <ReadOnlyField label="Extra Duty" value={`৳${(num + entry.leave_surplus_bonus).toLocaleString()}`} />
                                        {entry.leave_surplus_bonus > 0 && (
                                            <div style={{
                                                marginTop: '6px', padding: '6px 10px', borderRadius: '8px',
                                                background: 'rgba(22,163,74,0.1)', border: '1px solid rgba(22,163,74,0.25)',
                                                fontSize: '0.75rem', color: '#16A34A', fontWeight: 600,
                                            }}>
                                                ৳{entry.leave_surplus_bonus.toLocaleString()} Unused Leave Bonus (auto)
                                            </div>
                                        )}
                                    </div>
                                )
                            }
                            const num = Number(amounts[f.key])
                            return (
                                <div key={f.key}>
                                    <label className="form-label">{f.label}</label>
                                    <input className="form-input" type="number" min={0} value={amounts[f.key]}
                                        style={{ color: num < 0 ? '#DC2626' : num > 0 ? '#16A34A' : undefined, fontWeight: num !== 0 ? 600 : undefined }}
                                        onFocus={e => e.target.select()}
                                        onChange={e => setAmounts(prev => ({ ...prev, [f.key]: e.target.value }))} />
                                </div>
                            )
                        })}
                    </div>

                    {/* Read-only payment info — never editable here (that's owned by the Mark as
                        Paid button/modal next to the Status column, Full or Partial Payment tab).
                        A fully Paid entry shows what it was settled with (Paid Amount/Payment
                        Method/Payment Date); a Partial Paid entry shows what's been paid so far
                        against what's still owed (Paid Amount/Due Amount/Payment Date) instead. A
                        plain Unpaid entry with nothing paid yet shows neither — the Net Salary card
                        right below already covers that case. Paid Amount itself is dropped from a
                        pre-cutover sheet's Paid panel (Payment Method/Date still show — those
                        predate this feature and are still real) since that entry's paid_amount is
                        just the migration's default 0, never actually tracked, and would read as a
                        false "৳0 paid" next to a genuinely settled Paid badge. */}
                    {entry.payment_status === 'Paid' ? (
                        <div style={{ display: 'grid', gridTemplateColumns: showPaidAmountFeature ? 'repeat(3, 1fr)' : 'repeat(2, 1fr)', gap: '10px', padding: '12px', borderRadius: '10px', background: 'rgba(22,163,74,0.08)', border: '1px solid rgba(22,163,74,0.25)' }}>
                            {showPaidAmountFeature && <ReadOnlyField label="Paid Amount" value={`৳${entry.paid_amount.toLocaleString()}`} />}
                            <ReadOnlyField label="Payment Method" value={entry.payment_method || '—'} />
                            <ReadOnlyField label="Payment Date" value={entry.payment_date ? new Date(entry.payment_date).toLocaleDateString('en-US', { year: 'numeric', month: 'short', day: 'numeric' }) : '—'} />
                        </div>
                    ) : isPartialPaid && (
                        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(3, 1fr)', gap: '10px', padding: '12px', borderRadius: '10px', background: 'rgba(217,119,6,0.08)', border: '1px solid rgba(217,119,6,0.25)' }}>
                            <ReadOnlyField label="Paid Amount" value={`৳${entry.paid_amount.toLocaleString()}`} />
                            <div>
                                <div style={{ fontSize: '0.6875rem', color: 'var(--color-text-tertiary)', fontWeight: 600, textTransform: 'uppercase', letterSpacing: '0.03em' }}>Due Amount</div>
                                <div style={{ fontSize: '0.8125rem', fontWeight: 600, marginTop: '2px', color: '#DC2626' }}>৳{Math.max(0, netPayable - entry.paid_amount).toLocaleString()}</div>
                            </div>
                            <ReadOnlyField label="Payment Date" value={entry.payment_date ? new Date(entry.payment_date).toLocaleDateString('en-US', { year: 'numeric', month: 'short', day: 'numeric' }) : '—'} />
                        </div>
                    )}
                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', padding: '12px 16px', borderRadius: '10px', background: 'rgba(22,163,74,0.08)' }}>
                        <span style={{ fontSize: '0.875rem', fontWeight: 600 }}>Net Salary</span>
                        <span style={{ fontSize: '1.25rem', fontWeight: 700, color: '#16A34A' }}>৳{netPayable.toLocaleString()}</span>
                    </div>
                </div>

                <div className="modal-footer">
                    <button className="btn btn-secondary" onClick={onClose}>Cancel</button>
                    <button className="btn btn-primary" disabled={saving} onClick={handleSave}>{saving ? 'Saving...' : 'Save'}</button>
                </div>
            </motion.div>
        </div>
    )
}

// Dedicated small modal for the Attendance (Day) column's edit button — lets a Super Admin
// manually correct Present/Leave days for this month's entry (e.g. the daily attendance log
// missed something) without opening the full salary EditEntryModal. Late/Absent stay
// read-only/computed since only Present/Leave were asked to be editable, and attendance never
// feeds into net_payable (see computeNetPayable) so this can't accidentally change anyone's pay.
function EditAttendanceModal({ entry, totalDays, onClose, onSaved }: { entry: SalaryEntry; totalDays: number; onClose: () => void; onSaved: (e: SalaryEntry) => void }) {
    const { success: toastSuccess, error: toastError } = useToast()
    const [present, setPresent] = useState(String(entry.attendance.present))
    const [leave, setLeave] = useState(String(entry.attendance.leave))
    const [saving, setSaving] = useState(false)
    const [deleting, setDeleting] = useState(false)
    const hasOverride = entry.attendance_present_override != null || entry.attendance_leave_override != null

    const numPresent = Math.min(totalDays, Math.max(0, Number(present) || 0))
    const numLeave = Math.min(totalDays, Math.max(0, Number(leave) || 0))

    // Present and Leave are kept complementary against the month's total days — editing one
    // auto-fills the other with the remainder, clamped so neither field can push the pair
    // above totalDays. Left blank mid-typing (e.g. clearing the field to type a new number),
    // the other field is left alone until a real number lands.
    const clampToMonth = (n: number) => Math.max(0, Math.min(totalDays, n))
    const handlePresentChange = (value: string) => {
        setPresent(value)
        if (value === '') return
        const num = Number(value)
        if (!Number.isFinite(num)) return
        setLeave(String(clampToMonth(totalDays - num)))
    }
    const handleLeaveChange = (value: string) => {
        setLeave(value)
        if (value === '') return
        const num = Number(value)
        if (!Number.isFinite(num)) return
        setPresent(String(clampToMonth(totalDays - num)))
    }

    const handleSave = async () => {
        setSaving(true)
        try {
            const res = await fetch('/api/payroll/salary-entries', {
                method: 'PUT',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                    id: entry.id,
                    attendance_present_override: numPresent,
                    attendance_leave_override: numLeave,
                }),
            })
            if (res.ok) {
                const json = await res.json()
                onSaved({
                    ...entry,
                    attendance: { ...entry.attendance, present: numPresent, leave: numLeave },
                    attendance_present_override: numPresent,
                    attendance_leave_override: numLeave,
                    // Leave Deduction/Leave Surplus Bonus (and therefore Payable Salary) depend
                    // on the Present count just saved — the API recomputes all three in the same
                    // response so the row reflects them immediately, without a full sheet reload.
                    ...(json.leave_deduction !== undefined ? { leave_deduction: json.leave_deduction } : {}),
                    ...(json.leave_surplus_bonus !== undefined ? { leave_surplus_bonus: json.leave_surplus_bonus } : {}),
                    ...(json.net_payable !== undefined ? { net_payable: json.net_payable } : {}),
                })
                toastSuccess('Attendance updated')
            } else {
                const err = await res.json()
                toastError(err.error || 'Failed to update attendance')
            }
        } finally {
            setSaving(false)
        }
    }

    // Clears the manual override so this entry falls back to the live-computed attendance-log
    // value again — the API recomputes and returns that value in the same response so the row
    // updates immediately, without needing a full sheet reload.
    const handleDelete = async () => {
        setDeleting(true)
        try {
            const res = await fetch('/api/payroll/salary-entries', {
                method: 'PUT',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                    id: entry.id,
                    attendance_present_override: null,
                    attendance_leave_override: null,
                }),
            })
            if (res.ok) {
                const json = await res.json()
                onSaved({
                    ...entry,
                    attendance: json.attendance || entry.attendance,
                    attendance_present_override: null,
                    attendance_leave_override: null,
                    ...(json.leave_deduction !== undefined ? { leave_deduction: json.leave_deduction } : {}),
                    ...(json.net_payable !== undefined ? { net_payable: json.net_payable } : {}),
                })
                toastSuccess('Adjustment deleted — showing actual attendance')
            } else {
                const err = await res.json()
                toastError(err.error || 'Failed to delete adjustment')
            }
        } finally {
            setDeleting(false)
        }
    }

    return (
        <div className="modal-overlay" onClick={onClose}>
            <motion.div initial={{ opacity: 0, scale: 0.96, y: 10 }} animate={{ opacity: 1, scale: 1, y: 0 }} exit={{ opacity: 0, scale: 0.96, y: 10 }}
                className="modal" style={{ maxWidth: '380px' }} onClick={e => e.stopPropagation()}>
                <div className="modal-header">
                    <div className="modal-title">{entry.employee.name} — Attendance</div>
                    <button onClick={onClose} style={{ background: 'none', border: 'none', cursor: 'pointer', display: 'flex', color: 'var(--color-text-tertiary)' }}><IconX size={18} /></button>
                </div>

                <div className="modal-body" style={{ display: 'flex', flexDirection: 'column', gap: '14px' }}>
                    <div style={{ display: 'grid', gridTemplateColumns: 'repeat(2, 1fr)', gap: '12px' }}>
                        <div>
                            <label className="form-label">Present Days</label>
                            <input className="form-input" type="number" min={0} max={totalDays} value={present}
                                onFocus={e => e.target.select()}
                                onChange={e => handlePresentChange(e.target.value)} />
                        </div>
                        <div>
                            <label className="form-label">Leave Days</label>
                            <input className="form-input" type="number" min={0} max={totalDays} value={leave}
                                onFocus={e => e.target.select()}
                                onChange={e => handleLeaveChange(e.target.value)} />
                        </div>
                    </div>
                    <div style={{ fontSize: '0.75rem', color: 'var(--color-text-tertiary)' }}>
                        Absent: {entry.attendance.absent} (computed from the attendance log, not editable here) · Out of {totalDays} days this month.
                    </div>
                </div>

                <div className="modal-footer">
                    {hasOverride && (
                        <button className="btn btn-secondary" disabled={deleting || saving} onClick={handleDelete}
                            title="Remove the manual adjustment and show the actual attendance-log value"
                            style={{ marginRight: 'auto', display: 'flex', alignItems: 'center', gap: '6px', color: '#DC2626' }}>
                            <IconTrash size={14} /> {deleting ? 'Deleting...' : 'Delete Record'}
                        </button>
                    )}
                    <button className="btn btn-secondary" onClick={onClose}>Cancel</button>
                    <button className="btn btn-primary" disabled={saving} onClick={handleSave}>{saving ? 'Saving...' : 'Save'}</button>
                </div>
            </motion.div>
        </div>
    )
}

// Quick "mark as Paid" flow triggered by the Yes button beside the Non-Paid badge — a
// lighter-weight alternative to opening the full EditEntryModal just to settle payment.
// Reuses the same PUT /api/payroll/salary-entries endpoint, only sending payment_status/
// payment_method/payment_date so the amount fields on the entry are left untouched.
// Two tabs sharing one modal: "Full Payment" settles the entry outright (existing behavior,
// unchanged) — "Partial Payment" records one installment without touching payment_status, so
// the entry stays Unpaid/shows as "Partial Paid" (see paymentStatusInfo) until a later Full
// Payment (or enough partials) clears the Due Amount. Kept as one component/one modal instance
// rather than two separate modals since they share the employee header, the overlay, and most
// of the form chrome.
function MarkPaidModal({ entry, showPaidAmountFeature, onClose, onSaved }: { entry: SalaryEntry; showPaidAmountFeature: boolean; onClose: () => void; onSaved: (e: SalaryEntry) => void }) {
    const { success: toastSuccess, error: toastError } = useToast()
    const [tab, setTab] = useState<'full' | 'partial'>('full')
    const [paymentMethod, setPaymentMethod] = useState('Cash')
    const [paymentDate, setPaymentDate] = useState(getLocalDateString())
    const [partialAmount, setPartialAmount] = useState('')
    const [saving, setSaving] = useState(false)

    const dueAmount = Math.max(0, entry.net_payable - entry.paid_amount)

    const handleFullSubmit = async () => {
        if (!paymentMethod) { toastError('Please select a payment method'); return }
        setSaving(true)
        try {
            const res = await fetch('/api/payroll/salary-entries', {
                method: 'PUT',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ id: entry.id, payment_status: 'Paid', payment_method: paymentMethod, payment_date: paymentDate }),
            })
            if (res.ok) {
                const json = await res.json()
                onSaved({
                    ...entry, payment_status: 'Paid', payment_method: paymentMethod, payment_date: paymentDate,
                    // The API auto-settles Paid Amount to the full Payable Salary when this quick
                    // flow doesn't specify one itself — reflect that immediately so the sheet's
                    // Paid Amount/Due Amount columns never show a stale, contradicting figure.
                    ...(json.paid_amount !== undefined ? { paid_amount: json.paid_amount } : {}),
                })
                toastSuccess('Marked as Paid')
            } else {
                const err = await res.json()
                toastError(err.error || 'Failed to update')
            }
        } finally {
            setSaving(false)
        }
    }

    const handlePartialSubmit = async () => {
        const amount = Number(partialAmount)
        if (!Number.isFinite(amount) || amount <= 0) { toastError('Enter a valid paid amount'); return }
        if (amount > dueAmount) { toastError(`Paid amount cannot exceed the Due Amount (৳${dueAmount.toLocaleString()})`); return }
        setSaving(true)
        try {
            const res = await fetch('/api/payroll/salary-entries', {
                method: 'PUT',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ id: entry.id, partial_payment: { amount, method: paymentMethod || null, date: paymentDate } }),
            })
            if (res.ok) {
                const json = await res.json()
                onSaved({
                    ...entry,
                    payment_method: paymentMethod || entry.payment_method,
                    payment_date: paymentDate,
                    ...(json.paid_amount !== undefined ? { paid_amount: json.paid_amount } : {}),
                })
                toastSuccess('Partial payment recorded')
                onClose()
            } else {
                const err = await res.json()
                toastError(err.error || 'Failed to record payment')
            }
        } finally {
            setSaving(false)
        }
    }

    return (
        <div className="modal-overlay" onClick={onClose}>
            <motion.div initial={{ opacity: 0, scale: 0.96, y: 10 }} animate={{ opacity: 1, scale: 1, y: 0 }} exit={{ opacity: 0, scale: 0.96, y: 10 }}
                className="modal" style={{ maxWidth: '420px' }} onClick={e => e.stopPropagation()}>
                <div className="modal-header">
                    <div className="modal-title">Mark {entry.employee.name} as Paid</div>
                    <button onClick={onClose} style={{ background: 'none', border: 'none', cursor: 'pointer', display: 'flex', color: 'var(--color-text-tertiary)' }}><IconX size={18} /></button>
                </div>

                {/* Partial Payment only exists from PAID_AMOUNT_FEATURE_CUTOVER_MONTH onward (see
                    src/lib/payroll.ts) — an older sheet never tracked Paid Amount, so this tab
                    switcher (and the tab itself) stays hidden and this modal falls back to
                    exactly its original single-purpose "Mark as Paid" behavior. */}
                {showPaidAmountFeature && (
                    <div style={{ display: 'flex', gap: '4px', padding: '12px 20px 0' }}>
                        {(['full', 'partial'] as const).map(t => (
                            <button key={t} onClick={() => setTab(t)}
                                style={{
                                    flex: 1, padding: '8px 0', border: 'none', borderRadius: '8px 8px 0 0', cursor: 'pointer',
                                    fontSize: '0.8125rem', fontWeight: 600,
                                    background: tab === t ? 'var(--color-bg-secondary)' : 'transparent',
                                    color: tab === t ? 'var(--color-text-primary)' : 'var(--color-text-tertiary)',
                                    borderBottom: tab === t ? '2px solid #16A34A' : '2px solid transparent',
                                }}>
                                {t === 'full' ? 'Full Payment' : 'Partial Payment'}
                            </button>
                        ))}
                    </div>
                )}

                {(tab === 'full' || !showPaidAmountFeature) ? (
                    <>
                        <div className="modal-body" style={{ display: 'flex', flexDirection: 'column', gap: '14px' }}>
                            <div>
                                <label className="form-label">Payment Method *</label>
                                <select className="form-input" value={paymentMethod} onChange={e => setPaymentMethod(e.target.value)}>
                                    <option value="">Select method...</option>
                                    {PAYMENT_METHODS.map(m => <option key={m} value={m}>{m}</option>)}
                                </select>
                            </div>
                            <div>
                                <label className="form-label">Payment Date *</label>
                                <input className="form-input" type="date" value={paymentDate} onChange={e => setPaymentDate(e.target.value)} />
                            </div>
                        </div>
                        <div className="modal-footer">
                            <button className="btn btn-secondary" onClick={onClose}>Cancel</button>
                            <button className="btn btn-primary" disabled={saving} onClick={handleFullSubmit}>{saving ? 'Saving...' : 'Mark as Paid'}</button>
                        </div>
                    </>
                ) : (
                    <>
                        <div className="modal-body" style={{ display: 'flex', flexDirection: 'column', gap: '14px' }}>
                            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', padding: '8px 10px', background: 'var(--color-bg-secondary)', borderRadius: '8px' }}>
                                <span style={{ fontSize: '0.8125rem', fontWeight: 600, color: 'var(--color-text-secondary)' }}>Due Amount</span>
                                <span style={{ fontSize: '0.9375rem', fontWeight: 700, color: '#DC2626' }}>৳{dueAmount.toLocaleString()}</span>
                            </div>
                            <div>
                                <label className="form-label">Paid Amount *</label>
                                <input className="form-input" type="text" inputMode="decimal" value={partialAmount}
                                    onChange={e => { if (/^\d*\.?\d*$/.test(e.target.value)) setPartialAmount(e.target.value) }} placeholder="0" />
                            </div>
                            <div>
                                <label className="form-label">Payment Method</label>
                                <select className="form-input" value={paymentMethod} onChange={e => setPaymentMethod(e.target.value)}>
                                    <option value="">Select method...</option>
                                    {PAYMENT_METHODS.map(m => <option key={m} value={m}>{m}</option>)}
                                </select>
                            </div>
                            <div>
                                <label className="form-label">Payment Date *</label>
                                <input className="form-input" type="date" value={paymentDate} onChange={e => setPaymentDate(e.target.value)} />
                            </div>
                        </div>
                        <div className="modal-footer">
                            <button className="btn btn-secondary" onClick={onClose}>Cancel</button>
                            <button className="btn btn-primary" disabled={saving} onClick={handlePartialSubmit}>{saving ? 'Saving...' : 'Record Payment'}</button>
                        </div>
                    </>
                )}
            </motion.div>
        </div>
    )
}

interface PayrollLogEntry {
    id: string
    details: { actor_name?: string; changes?: string[] } | null
    created_at: string
}

// Change history for one salary entry — reads the same generic audit_log table Daily
// Attendance's own edit modal already writes to (module scoped to 'payroll' here instead of
// 'attendance'), populated by the Activity Log entries PUT /api/payroll/salary-entries now
// writes on every save (see that route for the exact "before → after" comparison logic).
function ActivityLogModal({ entry, onClose }: { entry: SalaryEntry; onClose: () => void }) {
    const [logs, setLogs] = useState<PayrollLogEntry[]>([])
    const [loading, setLoading] = useState(true)

    useEffect(() => {
        setLoading(true)
        fetch(`/api/activity-log?module=payroll&target_id=${entry.id}`)
            .then(r => r.json())
            .then(d => { if (Array.isArray(d)) setLogs(d) })
            .catch(() => { })
            .finally(() => setLoading(false))
    }, [entry.id])

    return (
        <div className="modal-overlay" onClick={onClose}>
            <motion.div initial={{ opacity: 0, scale: 0.96, y: 10 }} animate={{ opacity: 1, scale: 1, y: 0 }} exit={{ opacity: 0, scale: 0.96, y: 10 }}
                className="modal" style={{ maxWidth: '480px' }} onClick={e => e.stopPropagation()}>
                <div className="modal-header">
                    <div className="modal-title">{entry.employee.name} — Activity Log</div>
                    <button onClick={onClose} style={{ background: 'none', border: 'none', cursor: 'pointer', display: 'flex', color: 'var(--color-text-tertiary)' }}><IconX size={18} /></button>
                </div>
                <div className="modal-body">
                    {loading ? (
                        <div style={{ fontSize: '0.8125rem', color: 'var(--color-text-tertiary)', textAlign: 'center', padding: '16px' }}>Loading...</div>
                    ) : logs.length === 0 ? (
                        <div style={{ fontSize: '0.8125rem', color: 'var(--color-text-tertiary)', textAlign: 'center', padding: '16px' }}>No changes recorded yet</div>
                    ) : (
                        <div style={{ display: 'flex', flexDirection: 'column', gap: '8px', maxHeight: '400px', overflow: 'auto' }}>
                            {logs.map(log => (
                                <div key={log.id} style={{ padding: '10px 12px', background: 'var(--color-bg-secondary)', borderRadius: '8px', fontSize: '0.8125rem' }}>
                                    <div style={{ display: 'flex', justifyContent: 'space-between', gap: '8px', marginBottom: '4px' }}>
                                        <span style={{ fontWeight: 600 }}>{log.details?.actor_name || '?'}</span>
                                        <span title={timeAgo(log.created_at)} style={{ color: 'var(--color-text-tertiary)', fontSize: '0.75rem', flexShrink: 0 }}>{formatLogDateTime(log.created_at)}</span>
                                    </div>
                                    <div style={{ color: 'var(--color-text-secondary)' }}>
                                        {log.details?.changes?.join(', ') || 'Updated'}
                                    </div>
                                </div>
                            ))}
                        </div>
                    )}
                </div>
                <div className="modal-footer">
                    <button className="btn btn-secondary" onClick={onClose}>Close</button>
                </div>
            </motion.div>
        </div>
    )
}

function ReadOnlyField({ label, value }: { label: string; value: string }) {
    return (
        <div>
            <div style={{ fontSize: '0.6875rem', color: 'var(--color-text-tertiary)', fontWeight: 600, textTransform: 'uppercase', letterSpacing: '0.03em' }}>{label}</div>
            <div style={{ fontSize: '0.8125rem', fontWeight: 600, marginTop: '2px' }}>{value}</div>
        </div>
    )
}




