'use client'

import { useState, useEffect, useCallback } from 'react'
import { motion, AnimatePresence } from 'framer-motion'
import { usePermissions } from '@/lib/PermissionsContext'
import { IconShieldAlert } from '@/components/icons/Icons'
import ModernDatePicker from '@/components/ui/ModernDatePicker'
import { useToast } from '@/lib/ToastContext'
import FundPanel from '@/components/expenses/FundPanel'
import DatePicker from '@/components/ui/DatePicker'
import TransactionsList from '@/components/finance/TransactionsList'
import CategoriesManager from '@/components/finance/CategoriesManager'
import BudgetsManager from '@/components/finance/BudgetsManager'
import ReportsView from '@/components/finance/ReportsView'
import ManagerFunds from '@/components/finance/ManagerFunds'
import ExpenseHub from '@/components/finance/ExpenseHub'
import Link from 'next/link'
import FundsManager from '@/components/finance/FundsManager'
import AdvanceManager from '@/components/finance/AdvanceManager'
import ProvidentFundManager from '@/components/finance/ProvidentFundManager'
import LoadingSpinner from '@/components/finance/LoadingSpinner'
import AccountsTransfers from '@/components/finance/AccountsTransfers'

interface Expense {
    id: string
    date: string
    category: string | null
    description: string | null
    amount: string | number
    payment_method: string | null
    fund_id?: string | null
    invoice_id?: string | null
    payment_status: 'pending' | 'paid' | 'rejected'
    // Independent of payment_status above — only set for Salary Advance/Employee Loan
    // expenses, tracking whether the EMPLOYEE has repaid it (see /api/expenses). "Paid" or
    // "Pending"/"Pending X/N" for EMI installment progress; null for every other expense.
    receiving_status: string | null
    note: string | null
    submitter: { id: string; name: string } | null
    approver: { id: string; name: string } | null
    created_at: string
}

const container = { hidden: { opacity: 0 }, show: { opacity: 1, transition: { staggerChildren: 0.04 } } }
const item = { hidden: { opacity: 0, y: 10 }, show: { opacity: 1, y: 0, transition: { duration: 0.35, ease: [0.22, 1, 0.36, 1] as [number, number, number, number] } } }

const statusConfig: Record<string, { label: string; color: string; bg: string }> = {
    pending: { label: 'Pending', color: '#F59E0B', bg: 'rgba(245,158,11,0.08)' },
    paid: { label: 'Paid', color: '#10B981', bg: 'rgba(16,185,129,0.08)' },
    rejected: { label: 'Rejected', color: '#DC2626', bg: 'rgba(220,38,38,0.08)' },
}

const categories = [
    'Office Rent', 'Electricity Bill', 'Internet Bill', 'Telephone Bills', 'TalkFuze Bill',
    'Employee Snacks Bill', 'Guest Snacks', 'Office Supplies', 'Product Purchase', 'Courier Charges',
    'Transport Bill', 'Travel and Transportation', 'Marketing', 'Advertising', 'Maintenance',
    'Salaries', 'Bonus & Commission', 'Taxes', 'Development', 'Subscriptions', 'Donations',
    'Entertainment Bill', 'Family', 'Personal', 'Miscellaneous', 'Customer Refund',
]
// Categories that require proof of payment (Fund/Method + Invoice ID) before an expense can be
// saved — currently just refunds, since those move money back out without a vendor invoice to
// otherwise cross-check against.
const REQUIRE_PROOF_CATEGORIES = ['Customer Refund']

// Removed categoryOptions to use pure string categories

const paymentMethods = ['bKash - Personal(01601251704)', 'bKash - Merchant(01401251704)', 'bKash - Boss(01835251704)', 'Rocket(01835217045)', 'Nagad(01601251704)', 'Bank', 'Cash']

// Categories for a Cashout (withdrawing an account's balance into the admin's own allocated
// fund) — a separate, smaller list from the main Expense `categories` above, since a cashout
// isn't a company expense.
const cashoutCategories = ['Salary Withdrawal', 'Personal Withdrawal', 'Office Expense']

// Income Hub's Source column: distinct color per source, and for 'Order Advance' entries the
// specific gateway used (stashed in `note` as "Paid via <gateway>" by verify-advance/route.ts)
// is surfaced too, so different bKash numbers/other gateways are visually distinguishable even
// though they all share the one 'Order Advance' source value. Each exact gateway string (e.g.
// "bKash - Personal(...)" vs "bKash - Merchant(...)") gets its own color via a hash into this
// palette, rather than grouping every bKash number under one shared bKash color.
const INCOME_SOURCE_COLORS: Record<string, string> = {
    'Order Advance': '#0EA5E9',
    'Product Sell': '#8B5CF6',
    'Monthly_Budget': '#3B82F6',
}
// Maximally distinct colors first (not a hash) — assigned in the order each gateway is first
// seen, so two similar-looking gateway names (e.g. two bKash numbers) never land on two shades
// of the same hue the way a hash can. Cached across renders so a gateway keeps its color once
// assigned, instead of shuffling as the income list changes.
const INCOME_CHART_PALETTE = ['#E2136E', '#2563EB', '#F7941D', '#10B981', '#8C3494', '#F59E0B', '#6366F1', '#14B8A6', '#F97316', '#84CC16', '#EC4899', '#0EA5E9']
const incomeGatewayColorCache = new Map<string, string>()
function colorForGateway(gateway: string): string {
    const cached = incomeGatewayColorCache.get(gateway)
    if (cached) return cached
    const color = INCOME_CHART_PALETTE[incomeGatewayColorCache.size % INCOME_CHART_PALETTE.length]
    incomeGatewayColorCache.set(gateway, color)
    return color
}
// The Amount column deliberately groups by provider (bKash, Rocket, Nagad, Bank, Cash) rather
// than by the specific number — "bKash - Personal(...)", "bKash - Merchant(...)" and
// "bKash - Boss(...)" are all still bKash money, so their amounts all share bKash's pink. Only
// the Source badge (via colorForGateway above) tells the specific numbers apart.
const INCOME_PROVIDER_COLORS: Record<string, string> = {
    'bKash': '#E2136E',
    'Rocket': '#8C3494',
    'Nagad': '#F7941D',
    'Bank': '#2563EB',
    'Cash': '#10B981',
}
function colorForProvider(gateway: string): string | null {
    const provider = Object.keys(INCOME_PROVIDER_COLORS).find(p => gateway.startsWith(p))
    return provider ? INCOME_PROVIDER_COLORS[provider] : null
}
function getIncomeSourceDisplay(inc: { source: string | null; note: string | null }): { label: string; base: string; detail: string | null; color: string; amountColor: string } {
    const base = inc.source || 'Other'
    const gatewayMatch = base === 'Order Advance' ? inc.note?.match(/^Paid via (.+)$/) : null
    if (gatewayMatch) {
        const gateway = gatewayMatch[1]
        const badgeColor = colorForGateway(gateway)
        return { label: `${base} (${gateway})`, base, detail: gateway, color: badgeColor, amountColor: colorForProvider(gateway) || badgeColor }
    }
    const color = INCOME_SOURCE_COLORS[base] || '#6B7280'
    return { label: base, base, detail: null, color, amountColor: color }
}

const filterTabs = [
    { key: 'all', label: 'All' },
    { key: 'pending', label: 'Pending' },
    { key: 'paid', label: 'Paid' },
]

const getLocalDateString = (d: Date = new Date()) => {
    const local = new Date(d)
    local.setMinutes(local.getMinutes() - local.getTimezoneOffset())
    return local.toISOString().split('T')[0]
}

const emptyForm = {
    date: getLocalDateString(),
    category: '',
    description: '',
    amount: '',
    payment_method: '',
    fund_id: '',
    invoice_id: '',
    note: '',
    business_name: '',
}

const emptyIncomeForm = {
    date: getLocalDateString(),
    description: '',
    amount: '',
    source: '',
    fund_id: '',
    invoice_id: '',
    note: '',
    business_name: '',
}

const emptyCashoutForm = { date: getLocalDateString(), amount: '', account: '', category: '', note: '' }
const emptyTransactionForm = { date: getLocalDateString(), amount: '', from_account: '', to_account: '', note: '' }

interface IncomeEntry {
    id: string
    date: string
    description: string | null
    amount: string | number
    source: string | null
    fund_id?: string | null
    note: string | null
    business_name: string | null
    adder: { id: string; name: string } | null
    created_at: string
}

interface CashoutEntry {
    id: string
    date: string
    amount: string | number
    account: string
    destination: string
    category: string | null
    note: string | null
    creator: { id: string; name: string } | null
    created_at: string
}

interface FundTransactionEntry {
    id: string
    date: string
    amount: string | number
    from_account: string
    to_account: string
    note: string | null
    creator: { id: string; name: string } | null
    created_at: string
}

export default function ExpensesPage() {
    const { data: perms, isLoading: permsLoading } = usePermissions()
    const toast = useToast()
    const [expenses, setExpenses] = useState<Expense[]>([])
    const [stats, setStats] = useState({ total: 0, pending: 0, paid: 0, rejected: 0, count: 0 })
    const [loading, setLoading] = useState(true)
    const [isAdmin, setIsAdmin] = useState(false)
    const [isSuperAdmin, setIsSuperAdmin] = useState(false)
    const [activeFilter, setActiveFilter] = useState('all')
    const [searchQuery, setSearchQuery] = useState('')
    // Clicking a slice/legend row in the "Expenses by Category" card filters the table below to
    // just that category — click the same one again to clear it.
    const [categoryFilter, setCategoryFilter] = useState<string | null>(null)
    // Description cells truncate by default (see the table below); clicking one toggles it to
    // show the full text instead of opening a separate modal.
    const [expandedDescriptionId, setExpandedDescriptionId] = useState<string | null>(null)
    const [showModal, setShowModal] = useState(false)
    const [showExtraFields, setShowExtraFields] = useState(false)
    const [editingExpense, setEditingExpense] = useState<Expense | null>(null)
    const [form, setForm] = useState(emptyForm)
    const [saving, setSaving] = useState(false)
    // Date filtering
    const [dateRange, setDateRange] = useState<'today' | 'week' | 'month' | 'lastMonth' | 'custom'>('today')
    const [refDate, setRefDate] = useState(() => getLocalDateString())
    const [customStart, setCustomStart] = useState('')
    const [customEnd, setCustomEnd] = useState('')
    // Income
    const [incomeEntries, setIncomeEntries] = useState<IncomeEntry[]>([])
    const [totalIncome, setTotalIncome] = useState(0)
    const [showIncomeModal, setShowIncomeModal] = useState(false)
    const [incomeForm, setIncomeForm] = useState(emptyIncomeForm)
    const [incomeSaving, setIncomeSaving] = useState(false)
    // Finance Hub's primary navigation is now just Expenses | Income | Reports (see the tab
    // bar below). The other tab ids below (transactions/categories/budgets/funds/advance/
    // providentFund) are kept — their components, routes, APIs, and data are all still fully
    // intact and reachable by this same state — they're just not currently wired to a visible
    // tab button, pending a later decision on where they belong in the new structure.
    const [activeTab, setActiveTab] = useState<'expenses' | 'income' | 'transactions' | 'categories' | 'budgets' | 'reports' | 'funds' | 'advance' | 'providentFund' | 'overview' | 'managerFunds' | 'accounts' | 'expenseHub'>('expenseHub')
    const [funds, setFunds] = useState<{ id: string; name: string }[]>([])
    const [showGiveFund, setShowGiveFund] = useState(false)
    const [managerFundsKey, setManagerFundsKey] = useState(0)
    const [isFundHolder, setIsFundHolder] = useState(false)
    // Extra categories added in Settings → Expense Categories, for the Add Expense form.
    const [addFromHub, setAddFromHub] = useState(false)
    const [showAddAccount, setShowAddAccount] = useState(false)
    const [settingsCategories, setSettingsCategories] = useState<string[]>([])
    const [incomeSearchQuery, setIncomeSearchQuery] = useState('')
    // Income Hub's own split: 'Order Advance' is auto-mirrored from verified Work Log advances
    // (read-only here, no Add Income button), 'Cash' is everything manually recorded, 'Cashout'
    // and 'Transaction' are the two account-to-account money movements below.
    const [incomeSubTab, setIncomeSubTab] = useState<'advance' | 'cash' | 'cashout' | 'transaction'>('cash')
    // Cashout: withdraws from the chosen Account into the acting admin's own allocated fund
    // (set on their Members profile). Transaction: moves balance from one Account to another.
    // Both share the Income Hub's date filter for their own list below, same as Cash/Advance.
    const [cashouts, setCashouts] = useState<CashoutEntry[]>([])
    const [fundTransactions, setFundTransactions] = useState<FundTransactionEntry[]>([])
    const [showCashoutModal, setShowCashoutModal] = useState(false)
    const [cashoutForm, setCashoutForm] = useState(emptyCashoutForm)
    const [cashoutSaving, setCashoutSaving] = useState(false)
    const [showTransactionModal, setShowTransactionModal] = useState(false)
    const [transactionForm, setTransactionForm] = useState(emptyTransactionForm)
    const [transactionSaving, setTransactionSaving] = useState(false)
    // Backs the "Amount Details" card — unlike everything else on this page, that card
    // deliberately ignores the Today/Week/Month/Custom filter AND the per-admin income/expense
    // privacy scoping (see /api/finance/account-balances): an account's balance is a shared
    // company fact, not personal data, so every admin sees the same true org-wide number.
    const [accountBalances, setAccountBalances] = useState<{ account: string; amount: number }[]>([])
    // Bulk-approve pending expenses (Super Admin only)
    const [selectedIds, setSelectedIds] = useState<string[]>([])
    const [bulkApproving, setBulkApproving] = useState(false)
    // Admin filter (Super Admin only) — who submitted the expenses being viewed
    const [filterSubmitter, setFilterSubmitter] = useState('')

    const getWeekRange = (d: Date) => {
        const day = d.getDay()
        const start = new Date(d); start.setDate(d.getDate() - (day === 0 ? 6 : day - 1))
        const end = new Date(start); end.setDate(start.getDate() + 6)
        return { start: getLocalDateString(start), end: getLocalDateString(end) }
    }
    const getMonthRange = (d: Date) => {
        const start = new Date(d.getFullYear(), d.getMonth(), 1)
        const end = new Date(d.getFullYear(), d.getMonth() + 1, 0)
        return { start: getLocalDateString(start), end: getLocalDateString(end) }
    }
    const getLastMonthRange = () => {
        const prevMonth = new Date()
        prevMonth.setMonth(prevMonth.getMonth() - 1)
        return getMonthRange(prevMonth)
    }

    const fetchExpenses = useCallback(async () => {
        try {
            const params = new URLSearchParams()
            if (dateRange === 'today') {
                params.set('start_date', refDate)
                params.set('end_date', refDate)
            } else if (dateRange === 'week') {
                const r = getWeekRange(new Date(refDate))
                params.set('start_date', r.start)
                params.set('end_date', r.end)
            } else if (dateRange === 'month') {
                const r = getMonthRange(new Date(refDate))
                params.set('start_date', r.start)
                params.set('end_date', r.end)
            } else if (dateRange === 'lastMonth') {
                const r = getLastMonthRange()
                params.set('start_date', r.start)
                params.set('end_date', r.end)
            } else if (dateRange === 'custom' && customStart && customEnd) {
                params.set('start_date', customStart)
                params.set('end_date', customEnd)
            }
            if (filterSubmitter) params.set('submitted_by', filterSubmitter)
            const url = `/api/expenses?${params}`
            const res = await fetch(url)
            if (res.ok) {
                const data = await res.json()
                setExpenses(data.expenses || [])
                setStats(data.stats || { total: 0, pending: 0, paid: 0, rejected: 0, count: 0 })
            }
            // Fetch income with same date range
            const incRes = await fetch(`/api/income?${params}`)
            if (incRes.ok) {
                const incData = await incRes.json()
                setIncomeEntries(incData.entries || [])
                setTotalIncome(incData.totalIncome || 0)
            }
            // Cashout/Transaction lists share this same date range.
            const dateParams = new URLSearchParams()
            if (params.get('start_date')) dateParams.set('start_date', params.get('start_date')!)
            if (params.get('end_date')) dateParams.set('end_date', params.get('end_date')!)
            const [coRes, txRes] = await Promise.all([
                fetch(`/api/finance/cashouts?${dateParams}`),
                fetch(`/api/finance/fund-transactions?${dateParams}`),
            ])
            if (coRes.ok) setCashouts((await coRes.json()).entries || [])
            if (txRes.ok) setFundTransactions((await txRes.json()).entries || [])
        } catch { console.error('Failed to fetch') }
        finally { setLoading(false) }
    }, [dateRange, refDate, customStart, customEnd, filterSubmitter])

    // Backs the "Amount Details" card's per-account balances — kept separate from fetchExpenses
    // above (which respects the date filter and per-admin scoping) and re-run after any mutation
    // that could change a balance (new/deleted income, expense, cashout, transaction).
    const fetchAllTimeBalances = useCallback(async () => {
        try {
            const res = await fetch('/api/finance/account-balances')
            if (res.ok) setAccountBalances((await res.json()).balances || [])
        } catch { console.error('Failed to fetch account balances') }
    }, [])

    useEffect(() => {
        fetchExpenses()
    }, [fetchExpenses])

    useEffect(() => {
        fetchAllTimeBalances()
    }, [fetchAllTimeBalances])

    // Drop any bulk-approve selection that's no longer visible after a tab/filter switch.
    useEffect(() => {
        setSelectedIds([])
    }, [activeFilter])

    useEffect(() => {
        const fetchFunds = async () => {
            try {
                const res = await fetch('/api/finance/funds')
                if (res.ok) {
                    const data = await res.json()
                    setFunds(data)
                }
            } catch (e) {
                console.error(e)
            }
        }
        fetchFunds()
    }, [])

    // Categories added in Settings → Expense Categories also appear in the Add Expense form
    // (hidden ones don't). Admin-only endpoint — anyone else simply keeps the built-in list.
    useEffect(() => {
        fetch('/api/finance/expense-groups')
            .then(r => (r.ok ? r.json() : null))
            .then((d: { categories?: { name: string; is_active: boolean }[] } | null) => {
                if (d?.categories) setSettingsCategories(d.categories.filter(c => c.is_active).map(c => c.name))
            })
            .catch(() => { /* keep built-in list */ })
    }, [])

    useEffect(() => {
        setIsAdmin(perms.is_admin || perms.is_super)
        setIsSuperAdmin(perms.is_super)
    }, [perms])


    const openAddModal = () => { setEditingExpense(null); setForm(emptyForm); setShowExtraFields(false); setAddFromHub(false); setShowModal(true) }
    // Super Admin adding from the Expense Hub: they are the approver, so it's approved on save
    // (the hub only lists approved expenses). Every other Add Expense stays pending as before.
    const openHubAddModal = () => { openAddModal(); setAddFromHub(true) }
    const openEditModal = (e: Expense) => {
        setEditingExpense(e)
        setForm({
            date: e.date || emptyForm.date,
            category: e.category || '',
            description: e.description || '',
            amount: String(e.amount || ''),
            payment_method: e.payment_method || '',
            fund_id: (e as any).fund_id || '',
            invoice_id: (e as unknown as { invoice_id?: string }).invoice_id || '',
            note: e.note || '',
            business_name: (e as unknown as { business_name?: string }).business_name || '',
        })
        setShowExtraFields(!!(e.payment_method || (e as unknown as { invoice_id?: string }).invoice_id || e.note) || REQUIRE_PROOF_CATEGORIES.includes(e.category || ''))
        setShowModal(true)
    }

    const requiresProof = REQUIRE_PROOF_CATEGORIES.includes(form.category)
    const isExpenseFormValid = form.date && form.amount && form.category && form.description.trim()
        && (!requiresProof || ((form.fund_id || form.payment_method) && form.invoice_id.trim()))

    const handleSave = async () => {
        if (!isExpenseFormValid) return
        setSaving(true)
        try {
            const method = editingExpense ? 'PUT' : 'POST'
            const body = editingExpense
                ? { id: editingExpense.id, ...form, amount: Number(form.amount) }
                : { ...form, amount: Number(form.amount), ...(addFromHub && isSuperAdmin ? { auto_approve: true } : {}) }
            const res = await fetch('/api/expenses', { method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) })
            if (res.ok) {
                if (!editingExpense) {
                    const saved = await res.clone().json().catch(() => null)
                    if (saved?.auto_approve_skipped) toast.error(saved.auto_approve_skipped)
                    else if (saved?.payment_status === 'paid') toast.success('Expense added and approved')
                }
                await Promise.all([fetchExpenses(), fetchAllTimeBalances()])
                setManagerFundsKey(k => k + 1)
                setShowModal(false)
            } else {
                const e = await res.json().catch(() => ({}))
                toast.error(e.error || 'Failed to save expense')
            }
        } catch { toast.error('Failed to save expense') }
        finally { setSaving(false) }
    }

    const handleApproval = async (id: string, status: string) => {
        const res = await fetch('/api/expenses', {
            method: 'PUT',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ id, payment_status: status }),
        })
        if (!res.ok) { const e = await res.json().catch(() => ({})); toast.error(e.error || 'Failed to update expense'); return }
        toast.success(`Expense ${status}`)
        await Promise.all([fetchExpenses(), fetchAllTimeBalances()])
    }

    const handleBulkApprove = async () => {
        if (selectedIds.length === 0) return
        if (!confirm(`Approve ${selectedIds.length} selected expense(s)?`)) return
        setBulkApproving(true)
        try {
            const res = await fetch('/api/expenses/bulk-approve', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ ids: selectedIds }),
            })
            if (!res.ok) { const e = await res.json().catch(() => ({})); toast.error(e.error || 'Failed to approve expenses'); return }
            const result = await res.json()
            if (result.skipped?.length > 0) {
                toast.error(`Approved ${result.approved}, skipped ${result.skipped.length} (exceeded available fund)`)
            } else {
                toast.success(`Approved ${result.approved} expense(s)`)
            }
            setSelectedIds([])
            await Promise.all([fetchExpenses(), fetchAllTimeBalances()])
        } catch {
            toast.error('Failed to approve expenses')
        } finally {
            setBulkApproving(false)
        }
    }

    const handleDelete = async (id: string) => {
        if (!confirm('Delete this expense?')) return
        const res = await fetch(`/api/expenses?id=${id}`, { method: 'DELETE' })
        if (!res.ok) { const e = await res.json().catch(() => ({})); toast.error(e.error || 'Failed to delete expense'); return }
        toast.success('Expense deleted')
        setManagerFundsKey(k => k + 1)
        await Promise.all([fetchExpenses(), fetchAllTimeBalances()])
    }

    const handleIncomeDelete = async (id: string) => {
        if (!confirm('Delete this income entry?')) return
        await fetch(`/api/income?id=${id}`, { method: 'DELETE' })
        await Promise.all([fetchExpenses(), fetchAllTimeBalances()])
    }

    const handleCashoutSave = async () => {
        if (!cashoutForm.amount || !cashoutForm.account) return
        setCashoutSaving(true)
        try {
            const res = await fetch('/api/finance/cashouts', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ ...cashoutForm, amount: Number(cashoutForm.amount) }) })
            if (res.ok) {
                toast.success('Cashout recorded')
                await Promise.all([fetchExpenses(), fetchAllTimeBalances()])
                setShowCashoutModal(false)
                setCashoutForm(emptyCashoutForm)
            } else {
                const d = await res.json().catch(() => ({}))
                toast.error(d.error || 'Failed to record cashout')
            }
        } catch { toast.error('Failed to record cashout') }
        finally { setCashoutSaving(false) }
    }

    const handleCashoutDelete = async (id: string) => {
        if (!confirm('Delete this cashout entry?')) return
        await fetch(`/api/finance/cashouts?id=${id}`, { method: 'DELETE' })
        await Promise.all([fetchExpenses(), fetchAllTimeBalances()])
    }

    const handleTransactionSave = async () => {
        if (!transactionForm.amount || !transactionForm.from_account || !transactionForm.to_account) return
        if (transactionForm.from_account === transactionForm.to_account) { toast.error('From and To accounts must be different'); return }
        setTransactionSaving(true)
        try {
            const res = await fetch('/api/finance/fund-transactions', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ ...transactionForm, amount: Number(transactionForm.amount) }) })
            if (res.ok) {
                toast.success('Transaction recorded')
                await Promise.all([fetchExpenses(), fetchAllTimeBalances()])
                setShowTransactionModal(false)
                setTransactionForm(emptyTransactionForm)
            } else {
                const d = await res.json().catch(() => ({}))
                toast.error(d.error || 'Failed to record transaction')
            }
        } catch { toast.error('Failed to record transaction') }
        finally { setTransactionSaving(false) }
    }

    const handleTransactionDelete = async (id: string) => {
        if (!confirm('Delete this transaction?')) return
        await fetch(`/api/finance/fund-transactions?id=${id}`, { method: 'DELETE' })
        await Promise.all([fetchExpenses(), fetchAllTimeBalances()])
    }

    // Same color per category everywhere on this page — built once here (same "highest total
    // first" ordering the "Expenses by Category" chart itself sorts by) so the chart's ring/
    // legend and the table's category badges below can never show two different colors for the
    // same category. The chart still does its own sort/percentage math for the pie itself; this
    // only supplies the color for a given category name so both places agree.
    const categoryChartColors = ['#2563EB', '#10B981', '#F59E0B', '#EF4444', '#8B5CF6', '#EC4899', '#0EA5E9', '#14B8A6', '#F97316', '#6366F1', '#84CC16', '#A855F7', '#06B6D4', '#D946EF', '#78716C', '#64748B', '#DC2626', '#16A34A', '#CA8A04', '#9333EA', '#0891B2']
    const categoryTotalsForColor: Record<string, number> = {}
    expenses.forEach(e => {
        const cat = e.category || 'Other'
        categoryTotalsForColor[cat] = (categoryTotalsForColor[cat] || 0) + Number(e.amount || 0)
    })
    const categoryColorMap: Record<string, string> = {}
    Object.entries(categoryTotalsForColor).sort((a, b) => b[1] - a[1]).forEach(([cat], i) => {
        categoryColorMap[cat] = categoryChartColors[i % categoryChartColors.length]
    })

    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const getName = (obj: any) => {
        if (!obj) return null
        return Array.isArray(obj) ? obj[0]?.name : obj.name
    }

    // Same idea for "By" (submitter) — matches the "Expenses by User" chart's own colors/order.
    const userChartColors = ['#10B981', '#2563EB', '#F59E0B', '#EF4444', '#8B5CF6', '#EC4899', '#0EA5E9', '#14B8A6', '#F97316', '#6366F1', '#84CC16']
    const userTotalsForColor: Record<string, number> = {}
    expenses.forEach(e => {
        const name = getName(e.submitter) || 'Unknown'
        userTotalsForColor[name] = (userTotalsForColor[name] || 0) + Number(e.amount || 0)
    })
    const userColorMap: Record<string, string> = {}
    Object.entries(userTotalsForColor).sort((a, b) => b[1] - a[1]).forEach(([name], i) => {
        userColorMap[name] = userChartColors[i % userChartColors.length]
    })

    const filtered = expenses.filter(e => {
        if (activeFilter !== 'all' && e.payment_status !== activeFilter) return false
        if (categoryFilter && (e.category || 'Other') !== categoryFilter) return false
        if (searchQuery) {
            const q = searchQuery.toLowerCase()
            if (!(e.description || '').toLowerCase().includes(q) && !(e.category || '').toLowerCase().includes(q)) return false
        }
        return true
    })

    // Only the pending rows currently on screen are selectable for bulk-approve.
    const pendingVisibleIds = filtered.filter(e => e.payment_status === 'pending').map(e => e.id)
    const allPendingSelected = pendingVisibleIds.length > 0 && pendingVisibleIds.every(id => selectedIds.includes(id))

    const handleIncomeSave = async () => {
        if (!incomeForm.amount || !incomeForm.description.trim()) return
        setIncomeSaving(true)
        try {
            const res = await fetch('/api/income', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ ...incomeForm, amount: Number(incomeForm.amount) }) })
            if (res.ok) { await Promise.all([fetchExpenses(), fetchAllTimeBalances()]); setShowIncomeModal(false); setIncomeForm(emptyIncomeForm) }
            else { const d = await res.json(); alert(d.error || 'Failed') }
        } catch { console.error('Failed') }
        finally { setIncomeSaving(false) }
    }

    const [showBudgetModal, setShowBudgetModal] = useState(false)
    const [budgetAmount, setBudgetAmount] = useState('')

    const handleBudgetSave = async () => {
        if (!budgetAmount) return
        setIncomeSaving(true)
        try {
            // Update the existing budget row if one is already shown, instead of inserting a duplicate.
            const existingBudget = incomeEntries.find(e => e.source === 'Monthly_Budget')
            const res = existingBudget
                ? await fetch('/api/income', { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ id: existingBudget.id, amount: Number(budgetAmount) }) })
                : await fetch('/api/income', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ date: refDate, amount: Number(budgetAmount), description: 'Monthly Budget allocation', source: 'Monthly_Budget', note: 'System Budget' }) })
            if (res.ok) { await Promise.all([fetchExpenses(), fetchAllTimeBalances()]); setShowBudgetModal(false); setBudgetAmount('') }
            else { const d = await res.json(); alert(d.error || 'Failed') }
        } catch { console.error('Failed') }
        finally { setIncomeSaving(false) }
    }

    // 'Monthly_Budget' is a magic source value the Overview page piggybacks a budget cap onto
    // the income table with — excluded from "real" income totals/the dedicated Income tab's
    // list, but still feeds the Budget card/Budget Analytics chart below via budgetEntries.
    const regularIncome = incomeEntries.filter(e => e.source !== 'Monthly_Budget')
    const budgetEntries = incomeEntries.filter(e => e.source === 'Monthly_Budget')

    const totalRealIncome = regularIncome.reduce((s, e) => s + (Number(e.amount) || 0), 0)
    const totalBudget = budgetEntries.reduce((s, e) => s + (Number(e.amount) || 0), 0)

    // Rejected expenses are denied money and must NOT count against budget or net balance.
    // "Committed" = paid + pending (everything actually owed/spent).
    const committedExpenses = stats.paid + stats.pending
    const netBalance = totalRealIncome - committedExpenses
    const remainingBudget = totalBudget - committedExpenses

    // Overview sub-tab cards (restored to the original combined set — Budget/Income/Expense/
    // Net Balance/Pending together, exactly as the previous single-page Finance Hub showed).
    const statCards = [
        { label: 'Budget', value: `৳${totalBudget.toLocaleString()}`, sub: `Remaining: ৳${remainingBudget.toLocaleString()}`, color: '#3B82F6' },
        // { label: 'Total Income', value: `৳${totalRealIncome.toLocaleString()}`, sub: `${regularIncome.length} entries`, color: '#10B981' },
        { label: 'Total Expenses', value: `৳${committedExpenses.toLocaleString()}`, sub: `${stats.count} entries`, color: '#DC2626' },
        // { label: 'Net Balance', value: `৳${Math.abs(netBalance).toLocaleString()}`, sub: netBalance >= 0 ? 'Profit' : 'Loss', color: netBalance >= 0 ? '#10B981' : '#DC2626' },
        { label: 'Pending', value: `৳${stats.pending.toLocaleString()}`, sub: 'Awaiting approval', color: '#F59E0B' },
    ]

    // Verified advance payments from Work Log orders (POST /api/work-log/[id]/verify-advance
    // mirrors each one into `income` with source: 'Order Advance' — see migration
    // 067_income_work_entry_link.sql) — same figure Work Log's own "Verified Advance Payment"
    // card shows, surfaced here too since it's now real income.
    const verifiedAdvanceIncome = regularIncome.filter(e => e.source === 'Order Advance')
    const totalVerifiedAdvance = verifiedAdvanceIncome.reduce((s, e) => s + (Number(e.amount) || 0), 0)

    // Income tab cards — income-only figures, same card styling as Expenses.
    const incomeStatCards = [
        { label: 'Total Income', value: `৳${totalRealIncome.toLocaleString()}`, sub: `${regularIncome.length} entries`, color: '#10B981' },
        { label: 'Verified Advance', value: `৳${totalVerifiedAdvance.toLocaleString()}`, sub: `${verifiedAdvanceIncome.length} order(s)`, color: '#0EA5E9' },
    ]

    // "Amount Details" card: each account's real running balance — org-wide (every admin's
    // records, see /api/finance/account-balances) and ALL-TIME (ignores the page's date filter),
    // so it always reflects the true current balance rather than one admin's personal slice of
    // the selected period.
    const allTimeAccountBalances: [string, { amount: number; color: string }][] =
        accountBalances.map(({ account, amount }) => [account, { amount, color: colorForGateway(account) }])

    // Same account vocabulary as the Expense Hub's Fund (Method) picker — real Funds first,
    // then the legacy mobile-banking numbers not already represented by a Fund.
    const accountOptions = [...funds.map(f => f.name), ...paymentMethods.filter(pm => !funds.some(f => f.name === pm))]

    // Cash = everything that isn't an auto-mirrored Order Advance (i.e. manually added income,
    // plus Product Sell, which is likewise auto-mirrored but has no tab of its own here).
    const cashIncome = regularIncome.filter(e => e.source !== 'Order Advance')
    const incomeBySubTab = incomeSubTab === 'advance' ? verifiedAdvanceIncome : incomeSubTab === 'cash' ? cashIncome : []

    const filteredIncome = incomeBySubTab.filter(e => {
        if (!incomeSearchQuery) return true
        const q = incomeSearchQuery.toLowerCase()
        return (e.description || '').toLowerCase().includes(q) || (e.source || '').toLowerCase().includes(q)
    })

    const filteredCashouts = cashouts.filter(c => {
        if (!incomeSearchQuery) return true
        const q = incomeSearchQuery.toLowerCase()
        return c.account.toLowerCase().includes(q) || c.destination.toLowerCase().includes(q) || (c.category || '').toLowerCase().includes(q) || (c.note || '').toLowerCase().includes(q)
    })

    const filteredTransactions = fundTransactions.filter(t => {
        if (!incomeSearchQuery) return true
        const q = incomeSearchQuery.toLowerCase()
        return t.from_account.toLowerCase().includes(q) || t.to_account.toLowerCase().includes(q) || (t.note || '').toLowerCase().includes(q)
    })

    // The master tab (Expenses | Income | Reports) is derived from activeTab rather than a
    // separate state — every previous single-level tab id except 'income'/'reports' (i.e.
    // expenses/transactions/categories/budgets/funds/advance/providentFund) is a sub-tab that
    // lives under the Expenses master tab, restored below as its own nested nav bar.
    type MasterTab = 'overview' | 'income' | 'expenses' | 'managerFunds' | 'accounts' | 'reports'
    const masterTab: MasterTab =
        activeTab === 'income' || activeTab === 'reports' || activeTab === 'overview' || activeTab === 'managerFunds' || activeTab === 'accounts'
            ? activeTab
            : 'expenses'

    // The page identity flexes with whichever master tab is active.
    const HUB_META: Record<MasterTab, { title: string; subtitle: string }> = {
        overview: { title: 'Overview', subtitle: 'A single snapshot of money in, money out, and what is left.' },
        income: { title: 'Income Hub', subtitle: 'Record and track all incoming revenue.' },
        expenses: { title: 'Expense Hub', subtitle: 'Track, approve, and manage every company expense.' },
        managerFunds: { title: 'Manager Funds', subtitle: 'Money you hand to the Manager or AGM, what they spent from it, and what is left in their hand.' },
        accounts: { title: 'Accounts & Transfers', subtitle: 'Moving money between your own wallets is not income or expense — only the fee is an expense.' },
        reports: { title: 'Report Hub', subtitle: 'Financial reports and analytics across your business.' },
    }
    // Primary nav, in display order. `soon` tabs render a "Coming soon" placeholder for now —
    // they'll be built out step by step.
    const MASTER_TABS: { id: MasterTab; label: string; soon?: boolean; adminOnly?: boolean }[] = [
        { id: 'overview', label: 'Overview', soon: true },
        { id: 'income', label: 'Income', adminOnly: true },
        { id: 'expenses', label: 'Expenses' },
        { id: 'managerFunds', label: 'Manager Funds', adminOnly: true },
        { id: 'accounts', label: 'Accounts & Transfers', adminOnly: true },
        { id: 'reports', label: 'Reports' },
    ]
    const isComingSoon = MASTER_TABS.some(t => t.id === masterTab && t.soon)
    // The hub is Super-Admin-only; everyone else lands on the previous Expenses overview.
    const subTab = activeTab === 'expenseHub' && !isSuperAdmin ? 'expenses' : activeTab
    // "MORE" finance tools from the redesign — placeholders until each one is built.
    const MORE_TOOLS = ['Categories', 'Stock & Order Profit', 'Ads & ROAS', 'Returns', 'Payables & Receivables', 'Statement Match', 'Month Close', 'Rules & Automation']

    // Finance exposes company expense/income data, so — like Payroll Management — a plain Admin
    // needs an explicit grant from a Super Admin (via Members → Edit Member → Access) to get in;
    // only Owner/Super Admin have it automatically. `isAdmin` above stays the broad org-role flag
    // used for the admin-only tabs/actions further down; this is just the entry gate.
    if (permsLoading) return <LoadingSpinner label="Loading finance…" />

    const hasFinanceAccess = perms.is_super || !!(perms.permissions?.['finance'] && perms.permissions['finance'] !== 'no_access')
    if (!hasFinanceAccess) {
        return (
            <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', height: '60vh', gap: '12px', color: 'var(--color-text-tertiary)' }}>
                <IconShieldAlert size={32} />
                <div style={{ fontSize: '0.9375rem', fontWeight: 600 }}>Access restricted to Admins</div>
            </div>
        )
    }

    return (
        <motion.div variants={container} animate="show">
            {/* Master Tab Navigation — Finance's primary nav, pinned above the page header. */}
            <motion.div variants={item} style={{
                display: 'flex', flexWrap: 'wrap', gap: '4px', padding: '6px', width: 'fit-content', maxWidth: '100%',
                borderRadius: '14px', marginBottom: '20px', background: 'var(--color-bg-primary, #fff)',
                border: '1px solid var(--color-border-light)', boxShadow: '0 1px 2px rgba(0,0,0,0.04)',
            }}>
                {MASTER_TABS.filter(tab => !tab.adminOnly || isAdmin).map(tab => {
                    const isActive = masterTab === tab.id
                    return (
                        <button
                            key={tab.id}
                            onClick={() => setActiveTab(tab.id === 'expenses' && isSuperAdmin ? 'expenseHub' : tab.id)}
                            title={tab.soon ? 'Coming soon' : undefined}
                            style={{
                                position: 'relative', display: 'flex', alignItems: 'center', gap: '6px',
                                padding: '9px 18px', borderRadius: '10px', border: 'none', cursor: 'pointer',
                                background: 'transparent', fontSize: '0.9375rem', fontWeight: 600, zIndex: 1,
                                transition: 'color 0.2s', whiteSpace: 'nowrap',
                                color: isActive ? '#fff' : 'var(--color-text-secondary)',
                            }}
                        >
                            {isActive && (
                                <motion.div layoutId="activeFinanceMasterTab" transition={{ type: 'spring', stiffness: 400, damping: 32 }}
                                    style={{ position: 'absolute', inset: 0, borderRadius: '10px', background: '#0F766E', boxShadow: '0 4px 12px -2px rgba(15,118,110,0.35)', zIndex: -1 }} />
                            )}
                            {tab.label}
                            {tab.soon && (
                                <span style={{
                                    fontSize: '0.625rem', fontWeight: 700, letterSpacing: '0.03em', textTransform: 'uppercase',
                                    padding: '2px 6px', borderRadius: '999px',
                                    background: isActive ? 'rgba(255,255,255,0.2)' : 'rgba(15,118,110,0.1)',
                                    color: isActive ? '#fff' : '#0F766E',
                                }}>Soon</span>
                            )}
                        </button>
                    )
                })}
            </motion.div>

            <motion.div variants={item} style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: '6px', margin: '-8px 0 18px' }}>
                <span style={{ fontSize: '0.75rem', fontWeight: 700, letterSpacing: '0.06em', color: 'var(--color-text-tertiary)', marginRight: '4px' }}>MORE</span>
                {MORE_TOOLS.map(t => (
                    <span key={t} title="Coming soon" aria-disabled="true"
                        style={{ display: 'inline-flex', alignItems: 'center', gap: '6px', padding: '6px 12px', borderRadius: '999px', fontSize: '0.8125rem', fontWeight: 600,
                            border: '1px solid var(--color-border-light)', background: 'var(--color-bg-primary, #fff)', color: 'var(--color-text-tertiary)', cursor: 'default' }}>
                        {t}
                        <span style={{ fontSize: '0.5625rem', fontWeight: 700, letterSpacing: '0.03em', textTransform: 'uppercase', padding: '1px 5px', borderRadius: '999px', background: 'rgba(15,118,110,0.1)', color: '#0F766E' }}>Soon</span>
                    </span>
                ))}
            </motion.div>

            <motion.div className="page-header" variants={item}>
                <div>
                    <h1 className="page-title">{HUB_META[masterTab].title}</h1>
                    <p className="page-subtitle">{activeTab === 'expenseHub' && isSuperAdmin
                        ? 'Every approved taka that left the business — by group, by category, against budget and last month.'
                        : HUB_META[masterTab].subtitle}</p>
                </div>
                <div style={{ display: 'flex', gap: '8px' }}>
                    {activeTab === 'expenseHub' && isSuperAdmin && (
                        <>
                            <button
                                className="btn btn-secondary btn-sm"
                                onClick={() => {
                                    const now = new Date()
                                    const month = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}`
                                    const link = document.createElement('a')
                                    link.href = `/api/export?type=expenses&month=${month}`
                                    link.download = `expenses-${month}.csv`
                                    link.click()
                                }}
                                title="Export this month's expenses"
                            >
                                Export
                            </button>
                            <Link href="/settings/expense-categories" className="btn btn-secondary btn-sm">Edit budgets</Link>
                            <button className="btn btn-sm" style={{ background: '#0F766E', color: '#fff', border: 'none' }} onClick={openHubAddModal}>
                                <svg width="16" height="16" viewBox="0 0 20 20" fill="currentColor"><path fillRule="evenodd" d="M10 3a1 1 0 011 1v5h5a1 1 0 110 2h-5v5a1 1 0 11-2 0v-5H4a1 1 0 110-2h5V4a1 1 0 011-1z" clipRule="evenodd" /></svg>
                                Add Expense
                            </button>
                        </>
                    )}
                    {masterTab === 'expenses' && !(activeTab === 'expenseHub' && isSuperAdmin) && (
                        <>
                            <button
                                className="btn btn-secondary btn-sm"
                                onClick={() => {
                                    const now = new Date()
                                    const month = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}`
                                    const link = document.createElement('a')
                                    link.href = `/api/export?type=expenses&month=${month}`
                                    link.download = `expenses-${month}.csv`
                                    link.click()
                                }}
                                title="Export this month's expenses"
                            >
                                <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round">
                                    <path d="M21 15v4a2 2 0 01-2 2H5a2 2 0 01-2-2v-4" /><polyline points="7 10 12 15 17 10" /><line x1="12" y1="15" x2="12" y2="3" />
                                </svg>
                                Export
                            </button>
                            {isAdmin && (
                                <>
                                    <button className="btn btn-sm" style={{ background: '#3B82F6', color: '#fff', border: 'none' }} onClick={() => { setBudgetAmount(''); setShowBudgetModal(true) }}>
                                        <svg width="16" height="16" viewBox="0 0 20 20" fill="currentColor"><path fillRule="evenodd" d="M10 3a1 1 0 011 1v5h5a1 1 0 110 2h-5v5a1 1 0 11-2 0v-5H4a1 1 0 110-2h5V4a1 1 0 011-1z" clipRule="evenodd" /></svg>
                                        Add Budget
                                    </button>
                                    {/* <button className="btn btn-sm" style={{ background: '#10B981', color: '#fff', border: 'none' }} onClick={() => { setIncomeForm(emptyIncomeForm); setShowIncomeModal(true) }}>
                                        <svg width="16" height="16" viewBox="0 0 20 20" fill="currentColor"><path fillRule="evenodd" d="M10 3a1 1 0 011 1v5h5a1 1 0 110 2h-5v5a1 1 0 11-2 0v-5H4a1 1 0 110-2h5V4a1 1 0 011-1z" clipRule="evenodd" /></svg>
                                        Add Income
                                    </button> */}
                                </>
                            )}
                            <button className="btn btn-primary btn-sm" onClick={openAddModal}>
                                <svg width="16" height="16" viewBox="0 0 20 20" fill="currentColor"><path fillRule="evenodd" d="M10 3a1 1 0 011 1v5h5a1 1 0 110 2h-5v5a1 1 0 11-2 0v-5H4a1 1 0 110-2h5V4a1 1 0 011-1z" clipRule="evenodd" /></svg>
                                Add Expense
                            </button>
                        </>
                    )}
                    {masterTab === 'accounts' && isAdmin && (
                        <button className="btn btn-sm btn-secondary" style={{ color: '#0F766E', borderColor: '#0F766E' }} onClick={() => setShowAddAccount(true)}>
                            <svg width="16" height="16" viewBox="0 0 20 20" fill="currentColor"><path fillRule="evenodd" d="M10 3a1 1 0 011 1v5h5a1 1 0 110 2h-5v5a1 1 0 11-2 0v-5H4a1 1 0 110-2h5V4a1 1 0 011-1z" clipRule="evenodd" /></svg>
                            Add account
                        </button>
                    )}
                    {/* Add Expense — the same form as the Expenses tab, for every admin here */}
                    {masterTab === 'managerFunds' && isAdmin && (
                        <button className="btn btn-sm btn-secondary" style={{ color: '#0F766E', borderColor: '#0F766E' }} onClick={openAddModal}>
                            <svg width="16" height="16" viewBox="0 0 20 20" fill="currentColor"><path fillRule="evenodd" d="M10 3a1 1 0 011 1v5h5a1 1 0 110 2h-5v5a1 1 0 11-2 0v-5H4a1 1 0 110-2h5V4a1 1 0 011-1z" clipRule="evenodd" /></svg>
                            Add Expense
                        </button>
                    )}
                    {/* Give fund: Super Admin, and any member who has been given a fund */}
                    {masterTab === 'managerFunds' && isAdmin && (isSuperAdmin || isFundHolder) && (
                        <button className="btn btn-sm" style={{ background: '#0F766E', color: '#fff', border: 'none' }} onClick={() => setShowGiveFund(true)}>
                            <svg width="16" height="16" viewBox="0 0 20 20" fill="currentColor"><path fillRule="evenodd" d="M10 3a1 1 0 011 1v5h5a1 1 0 110 2h-5v5a1 1 0 11-2 0v-5H4a1 1 0 110-2h5V4a1 1 0 011-1z" clipRule="evenodd" /></svg>
                            Give fund
                        </button>
                    )}
                    {masterTab === 'income' && isAdmin && incomeSubTab === 'cash' && (
                        <button className="btn btn-sm" style={{ background: '#10B981', color: '#fff', border: 'none' }} onClick={() => { setIncomeForm(emptyIncomeForm); setShowIncomeModal(true) }}>
                            <svg width="16" height="16" viewBox="0 0 20 20" fill="currentColor"><path fillRule="evenodd" d="M10 3a1 1 0 011 1v5h5a1 1 0 110 2h-5v5a1 1 0 11-2 0v-5H4a1 1 0 110-2h5V4a1 1 0 011-1z" clipRule="evenodd" /></svg>
                            Add Income
                        </button>
                    )}
                    {masterTab === 'income' && isAdmin && incomeSubTab !== 'cash' && (
                        <>
                            <button className="btn btn-sm" style={{ background: '#F59E0B', color: '#fff', border: 'none' }} onClick={() => { setCashoutForm(emptyCashoutForm); setShowCashoutModal(true) }}>
                                <svg width="16" height="16" viewBox="0 0 20 20" fill="currentColor"><path fillRule="evenodd" d="M4 4a2 2 0 00-2 2v1h16V6a2 2 0 00-2-2H4z" /><path fillRule="evenodd" d="M18 9H2v5a2 2 0 002 2h12a2 2 0 002-2V9zM4 13a1 1 0 011-1h3a1 1 0 110 2H5a1 1 0 01-1-1z" clipRule="evenodd" /></svg>
                                Cashout
                            </button>
                            <button className="btn btn-sm" style={{ background: '#6366F1', color: '#fff', border: 'none' }} onClick={() => { setTransactionForm(emptyTransactionForm); setShowTransactionModal(true) }}>
                                <svg width="16" height="16" viewBox="0 0 20 20" fill="currentColor"><path fillRule="evenodd" d="M12.293 2.293a1 1 0 011.414 0l3 3a1 1 0 010 1.414l-3 3a1 1 0 01-1.414-1.414L13.586 7H3a1 1 0 010-2h10.586l-1.293-1.293a1 1 0 010-1.414zM7.707 10.293a1 1 0 010 1.414L6.414 13H17a1 1 0 110 2H6.414l1.293 1.293a1 1 0 01-1.414 1.414l-3-3a1 1 0 010-1.414l3-3a1 1 0 011.414 0z" clipRule="evenodd" /></svg>
                                Transaction
                            </button>
                        </>
                    )}
                </div>
            </motion.div>

            {/* Expenses sub-nav — the previous single-level Finance Hub tab bar, now nested
                under the Expenses master tab (Reports moved out to its own master tab; the
                rest — Overview/Budgets/Funds/Salary Advance & EMI/Security Insurance/Categories —
                are unchanged from before). "Security Insurance" is the user-facing label for
                the Provident Fund feature (ProvidentFundManager) — only the display text
                changed, the tab id/route stays 'providentFund' internally. */}
            {masterTab === 'expenses' && (
                <motion.div variants={item} style={{ display: 'flex', gap: '24px', borderBottom: '1px solid var(--color-border-light)', marginBottom: '24px', paddingTop: '12px', paddingBottom: '0' }}>
                    {[
                        // Super Admin: the new read-only hub is "Overview"; the previous overview
                        // (add / edit / approve list) stays right next to it as "Entries".
                        ...(isSuperAdmin ? [{ id: 'expenseHub' as const, label: 'Overview' }] : []),
                        { id: 'expenses' as const, label: isSuperAdmin ? 'Entries' : 'Overview' },
                        ...(isAdmin ? [{ id: 'advance' as const, label: 'Salary , Advance & EMI' }] : []),
                        { id: 'budgets' as const, label: 'Budgets' },
                        { id: 'funds' as const, label: 'Funds' },
                        ...(isAdmin ? [{ id: 'providentFund' as const, label: 'Security Insurance' }] : []),
                        { id: 'categories' as const, label: 'Categories' },
                    ].map(tab => (
                        <button
                            key={tab.id}
                            onClick={() => setActiveTab(tab.id)}
                            style={{
                                background: 'none', border: 'none', padding: '0 0 10px 0',
                                fontSize: '0.9375rem', fontWeight: subTab === tab.id ? 600 : 500,
                                color: subTab === tab.id ? 'var(--color-text-primary)' : 'var(--color-text-tertiary)',
                                cursor: 'pointer', position: 'relative'
                            }}
                        >
                            {tab.label}
                            {subTab === tab.id && (
                                <motion.div layoutId="activeExpenseSubTab" style={{ position: 'absolute', bottom: '-1px', left: 0, right: 0, height: '2px', background: '#0070f3', borderRadius: '2px' }} />
                            )}
                        </button>
                    ))}
                </motion.div>
            )}

            {activeTab === 'expenseHub' && isSuperAdmin && <ExpenseHub refreshKey={managerFundsKey} />}
            {activeTab === 'transactions' && <TransactionsList />}
            {activeTab === 'categories' && <CategoriesManager canEdit={isSuperAdmin} />}
            {activeTab === 'budgets' && <BudgetsManager />}
            {activeTab === 'advance' && isAdmin && <AdvanceManager />}
            {activeTab === 'providentFund' && isAdmin && <ProvidentFundManager />}
            {activeTab === 'reports' && <ReportsView />}
            {activeTab === 'managerFunds' && isAdmin && <ManagerFunds giveFundOpen={showGiveFund} onGiveFundClose={() => setShowGiveFund(false)} refreshKey={managerFundsKey}
                onEditExpense={x => openEditModal({
                    id: x.id, date: x.day || '', category: x.category, description: x.description, amount: x.amount,
                    payment_method: x.payment_method, fund_id: x.fund_id, invoice_id: x.invoice_id, note: x.note,
                    business_name: x.business_name, payment_status: 'pending', receiving_status: null,
                    submitter: null, approver: null, created_at: '',
                } as Expense)}
                onDeleteExpense={handleDelete}
                onFundHolderChange={setIsFundHolder} />}
            {activeTab === 'accounts' && isAdmin && (
                <AccountsTransfers addAccountOpen={showAddAccount} onAddAccountClose={() => setShowAddAccount(false)}
                    onChanged={() => { setManagerFundsKey(k => k + 1); fetchAllTimeBalances() }} />
            )}
            {isComingSoon && (
                <motion.div variants={item} style={{
                    display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', gap: '10px',
                    padding: '64px 24px', borderRadius: '16px', textAlign: 'center',
                    border: '1px dashed var(--color-border-light)', background: 'var(--color-bg-primary, #fff)',
                }}>
                    <div style={{ fontSize: '0.75rem', fontWeight: 700, letterSpacing: '0.06em', textTransform: 'uppercase', color: '#0F766E', background: 'rgba(15,118,110,0.1)', padding: '4px 10px', borderRadius: '999px' }}>Coming soon</div>
                    <div style={{ fontSize: '1.125rem', fontWeight: 700, color: 'var(--color-text-primary)' }}>{HUB_META[masterTab].title} is on the way</div>
                    <div style={{ fontSize: '0.875rem', color: 'var(--color-text-tertiary)', maxWidth: '420px' }}>{HUB_META[masterTab].subtitle}</div>
                </motion.div>
            )}

            {subTab === 'expenses' && (
                <>
            {/* Stats */}
            <motion.div variants={item} style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(180px, 1fr))', gap: '12px', marginBottom: '24px' }}>
                {statCards.map(s => (
                    <div key={s.label} className="card" style={{ padding: '16px 20px' }}>
                        <div style={{ fontSize: '0.75rem', color: 'var(--color-text-tertiary)', marginBottom: '4px' }}>{s.label}</div>
                        <div style={{ fontSize: '1.375rem', fontWeight: 700, color: s.color, lineHeight: 1.2 }}>{s.value}</div>
                        <div style={{ fontSize: '0.6875rem', color: 'var(--color-text-tertiary)', marginTop: '2px' }}>{s.sub}</div>
                    </div>
                ))}
            </motion.div>

            {/* Fund system (#18/#19) — admins see the transparent gamified fund overview.
                Super Admin can click an admin's card to filter the expense list/charts to
                just their expenses (click again to clear). */}
            {isAdmin && (
                <FundPanel
                    activeEmployeeId={isSuperAdmin ? (filterSubmitter || null) : undefined}
                    onSelectEmployee={isSuperAdmin ? (id) => setFilterSubmitter(id || '') : undefined}
                />
            )}

            {/* Date Range Filter */}
            <motion.div variants={item} style={{ display: 'flex', alignItems: 'center', gap: '12px', marginBottom: '16px', flexWrap: 'wrap' }}>
                <div style={{ display: 'flex', position: 'relative', background: 'rgba(118,118,128,0.08)', borderRadius: '10px', padding: '2px' }}>
                    {([{ key: 'today', label: 'Today' }, { key: 'week', label: 'This Week' }, { key: 'month', label: 'This Month' }, { key: 'lastMonth', label: 'Last Month' }, { key: 'custom', label: 'Custom' }] as const).map(opt => (
                        <button key={opt.key} onClick={() => setDateRange(opt.key)}
                            style={{ position: 'relative', padding: '6px 14px', borderRadius: '8px', border: 'none', fontSize: '0.8125rem', fontWeight: 500, background: 'transparent', color: dateRange === opt.key ? 'var(--color-text-primary)' : 'var(--color-text-tertiary)', cursor: 'pointer', transition: 'color 0.2s', zIndex: 1 }}>
                            {dateRange === opt.key && (
                                <motion.div layoutId="expDateTab" style={{ position: 'absolute', inset: 0, background: 'var(--color-bg-primary)', borderRadius: '8px', boxShadow: '0 1px 3px rgba(0,0,0,0.08)' }} transition={{ type: 'spring', stiffness: 400, damping: 30 }} />
                            )}
                            <span style={{ position: 'relative', zIndex: 1 }}>{opt.label}</span>
                        </button>
                    ))}
                </div>
                {(dateRange === 'today' || dateRange === 'week' || dateRange === 'month') && (
                    <div style={{ display: 'flex', alignItems: 'center', gap: '8px', background: 'var(--color-surface)', border: '1px solid var(--color-border-light)', borderRadius: '10px', padding: '4px' }}>
                        <button className="btn btn-ghost btn-icon" onClick={() => {
                            const d = new Date(refDate); d.setDate(d.getDate() - (dateRange === 'week' ? 7 : dateRange === 'month' ? 30 : 1)); setRefDate(getLocalDateString(d))
                        }} style={{ borderRadius: '8px' }}>
                            <svg width="16" height="16" viewBox="0 0 20 20" fill="currentColor"><path fillRule="evenodd" d="M12.707 5.293a1 1 0 010 1.414L9.414 10l3.293 3.293a1 1 0 01-1.414 1.414l-4-4a1 1 0 010-1.414l4-4a1 1 0 011.414 0z" clipRule="evenodd" /></svg>
                        </button>
                        <div style={{ width: '160px' }}>
                            <ModernDatePicker value={refDate} onChange={setRefDate} />
                        </div>
                        <button className="btn btn-ghost btn-icon" onClick={() => {
                            const d = new Date(refDate); d.setDate(d.getDate() + (dateRange === 'week' ? 7 : dateRange === 'month' ? 30 : 1)); setRefDate(getLocalDateString(d))
                        }} style={{ borderRadius: '8px' }}>
                            <svg width="16" height="16" viewBox="0 0 20 20" fill="currentColor"><path fillRule="evenodd" d="M7.293 14.707a1 1 0 010-1.414L10.586 10 7.293 6.707a1 1 0 011.414-1.414l4 4a1 1 0 010 1.414l-4 4a1 1 0 01-1.414 0z" clipRule="evenodd" /></svg>
                        </button>
                    </div>
                )}
                {dateRange === 'custom' && (
                    <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
                        <div style={{ width: '150px' }}><ModernDatePicker value={customStart} onChange={setCustomStart} placeholder="Start Date" /></div>
                        <span style={{ color: 'var(--color-text-tertiary)', fontSize: '0.8125rem' }}>to</span>
                        <div style={{ width: '150px' }}><ModernDatePicker value={customEnd} onChange={setCustomEnd} placeholder="End Date" /></div>
                    </div>
                )}
                {dateRange === 'lastMonth' && (
                    <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
                        <div style={{ width: '150px' }}><ModernDatePicker value={getLastMonthRange().start} onChange={() => {}} disabled /></div>
                        <span style={{ color: 'var(--color-text-tertiary)', fontSize: '0.8125rem' }}>to</span>
                        <div style={{ width: '150px' }}><ModernDatePicker value={getLastMonthRange().end} onChange={() => {}} disabled /></div>
                    </div>
                )}
            </motion.div>

            {/* Segmented Control + Search */}
            <motion.div variants={item} style={{ display: 'flex', alignItems: 'center', gap: '16px', marginBottom: '24px', flexWrap: 'wrap' }}>
                <div style={{ display: 'flex', position: 'relative', background: 'rgba(118,118,128,0.08)', borderRadius: '10px', padding: '2px' }}>
                    {filterTabs.map(tab => (
                        <button key={tab.key} onClick={() => setActiveFilter(tab.key)}
                            style={{
                                position: 'relative', padding: '7px 16px', borderRadius: '8px', border: 'none',
                                fontSize: '0.8125rem', fontWeight: 500, background: 'transparent',
                                color: activeFilter === tab.key ? 'var(--color-text-primary)' : 'var(--color-text-tertiary)',
                                cursor: 'pointer', transition: 'color 0.2s', zIndex: 1,
                            }}>
                            {activeFilter === tab.key && (
                                <motion.div layoutId="expenseTab" style={{
                                    position: 'absolute', inset: 0, background: 'var(--color-bg-primary)',
                                    borderRadius: '8px', boxShadow: '0 1px 3px rgba(0,0,0,0.08), 0 1px 2px rgba(0,0,0,0.04)',
                                }} transition={{ type: 'spring', stiffness: 400, damping: 30 }} />
                            )}
                            <span style={{ position: 'relative', zIndex: 1 }}>{tab.label}</span>
                        </button>
                    ))}
                </div>
                <div style={{ flex: 1, minWidth: '200px', maxWidth: '300px' }}>
                    <div style={{ position: 'relative' }}>
                        <svg width="15" height="15" viewBox="0 0 20 20" fill="var(--color-text-tertiary)" style={{ position: 'absolute', left: '11px', top: '50%', transform: 'translateY(-50%)', opacity: 0.5 }}>
                            <path fillRule="evenodd" d="M8 4a4 4 0 100 8 4 4 0 000-8zM2 8a6 6 0 1110.89 3.476l4.817 4.817a1 1 0 01-1.414 1.414l-4.816-4.816A6 6 0 012 8z" clipRule="evenodd" />
                        </svg>
                        <input className="form-input" type="text" placeholder="Search expenses..."
                            value={searchQuery} onChange={e => setSearchQuery(e.target.value)}
                            style={{ paddingLeft: '34px', height: '36px', fontSize: '0.8125rem', background: 'rgba(118,118,128,0.08)', border: 'none', borderRadius: '10px' }}
                        />
                    </div>
                </div>
            </motion.div>

            {/* Donut Charts: By Category & By User */}
            {expenses.length > 0 && (
                <motion.div variants={item} style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(320px, 1fr))', gap: '16px', marginBottom: '24px' }}>
                    {/* Gamified Budget Analytics Card */}
                    {totalBudget > 0 && isAdmin && (() => {
                        const usedPct = Math.min(committedExpenses / totalBudget, 1)
                        const overBudget = committedExpenses > totalBudget
                        const remaining = totalBudget - committedExpenses

                        let statusColor = '#10B981' // Green
                        let statusText = 'On Track 🎯'
                        let trackColor = 'rgba(16, 185, 129, 0.1)'
                        if (usedPct >= 0.9) {
                            statusColor = '#EF4444' // Red
                            statusText = 'Over Budget 🚨'
                            trackColor = 'rgba(239, 68, 68, 0.1)'
                        } else if (usedPct >= 0.75) {
                            statusColor = '#F59E0B' // Orange
                            statusText = 'Nearing Limit ⚠️'
                            trackColor = 'rgba(245, 158, 11, 0.1)'
                        }

                        if (overBudget) {
                            statusText = 'Limit Exceeded ❌'
                        }

                        const r = 70, cx = 90, cy = 90, stroke = 20
                        const circumference = Math.PI * r
                        const dashLen = usedPct * circumference
                        const dashOffset = circumference - dashLen

                        return (
                            <div className="card" style={{ padding: '20px', display: 'flex', flexDirection: 'column' }}>
                                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '16px' }}>
                                    <div style={{ fontSize: '0.875rem', fontWeight: 600, color: 'var(--color-text-primary)' }}>Budget Analytics</div>
                                    <div style={{ fontSize: '0.75rem', fontWeight: 600, padding: '4px 10px', borderRadius: '20px', background: trackColor, color: statusColor }}>
                                        {Math.round((committedExpenses / totalBudget) * 100)}% Used
                                    </div>
                                </div>
                                <div style={{ flex: 1, display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', gap: '4px' }}>
                                    <div style={{ position: 'relative', width: '180px', height: '100px', overflow: 'hidden' }}>
                                        <svg width="180" height="100" viewBox="0 0 180 100">
                                            {/* Background track */}
                                            <path d={`M ${cx - r} ${cy} A ${r} ${r} 0 0 1 ${cx + r} ${cy}`} fill="none" stroke="rgba(118,118,128,0.15)" strokeWidth={stroke} strokeLinecap="round" />
                                            {/* Foreground track */}
                                            <path d={`M ${cx - r} ${cy} A ${r} ${r} 0 0 1 ${cx + r} ${cy}`} fill="none" stroke={statusColor} strokeWidth={stroke} strokeLinecap="round"
                                                strokeDasharray={circumference}
                                                strokeDashoffset={dashOffset}
                                                style={{ transition: 'stroke-dashoffset 1s ease-out' }}
                                            />
                                        </svg>
                                        <div style={{ position: 'absolute', bottom: '0px', left: '0', right: '0', textAlign: 'center' }}>
                                            <div style={{ fontSize: '1.25rem', fontWeight: 800, color: 'var(--color-text-primary)' }}>৳{committedExpenses.toLocaleString()}</div>
                                            <div style={{ fontSize: '0.6875rem', color: 'var(--color-text-tertiary)', marginTop: '-2px' }}>of ৳{totalBudget.toLocaleString()}</div>
                                        </div>
                                    </div>
                                    <div style={{ marginTop: '8px', fontSize: '0.875rem', fontWeight: 600, color: statusColor }}>
                                        {statusText}
                                    </div>
                                    <div style={{ fontSize: '0.75rem', color: 'var(--color-text-secondary)' }}>
                                        {remaining >= 0 ? `৳${remaining.toLocaleString()} remaining` : `Over by ৳${Math.abs(remaining).toLocaleString()}`}
                                    </div>
                                </div>
                            </div>
                        )
                    })()}
                    {/* By Category */}
                    {(() => {
                        const catBreakdown: Record<string, number> = {}
                        expenses.forEach(e => {
                            const cat = e.category || 'Other'
                            catBreakdown[cat] = (catBreakdown[cat] || 0) + Number(e.amount || 0)
                        })
                        const sorted = Object.entries(catBreakdown).sort((a, b) => b[1] - a[1])
                        const total = sorted.reduce((s, [, v]) => s + v, 0)
                        const r = 70, cx = 90, cy = 90, stroke = 28
                        const circumference = 2 * Math.PI * r
                        let offset = 0
                        return (
                            <div className="card" style={{ padding: '20px' }}>
                                <div style={{ fontSize: '0.875rem', fontWeight: 600, marginBottom: '16px', color: 'var(--color-text-primary)' }}>Expenses by Category</div>
                                <div style={{ display: 'flex', alignItems: 'center', gap: '24px' }}>
                                    <div style={{ position: 'relative', flexShrink: 0 }}>
                                        <svg width="180" height="180" viewBox="0 0 180 180">
                                            {sorted.map(([cat, amount]) => {
                                                const pct = total > 0 ? amount / total : 0
                                                const dashLen = pct * circumference
                                                const dashOffset = -offset
                                                offset += dashLen
                                                return (
                                                    <circle key={cat} cx={cx} cy={cy} r={r} fill="none"
                                                        stroke={categoryColorMap[cat]}
                                                        strokeWidth={stroke}
                                                        strokeDasharray={`${dashLen} ${circumference - dashLen}`}
                                                        strokeDashoffset={dashOffset}
                                                        transform={`rotate(-90 ${cx} ${cy})`}
                                                        onClick={() => setCategoryFilter(categoryFilter === cat ? null : cat)}
                                                        style={{ transition: 'stroke-dasharray 0.5s ease, stroke-dashoffset 0.5s ease', cursor: 'pointer', opacity: categoryFilter && categoryFilter !== cat ? 0.35 : 1 }}
                                                    />
                                                )
                                            })}
                                        </svg>
                                        <div style={{ position: 'absolute', top: '50%', left: '50%', transform: 'translate(-50%, -50%)', textAlign: 'center' }}>
                                            <div style={{ fontSize: '0.625rem', color: 'var(--color-text-tertiary)' }}>Total</div>
                                            <div style={{ fontSize: '1rem', fontWeight: 700, color: 'var(--color-text-primary)' }}>৳{total.toLocaleString()}</div>
                                        </div>
                                    </div>
                                    <div style={{ display: 'flex', flexDirection: 'column', gap: '4px', flex: 1 }}>
                                        {sorted.map(([cat, amount]) => (
                                            <div key={cat} onClick={() => setCategoryFilter(categoryFilter === cat ? null : cat)}
                                                title={categoryFilter === cat ? 'Click to clear filter' : `Click to filter by ${cat}`}
                                                style={{
                                                    display: 'flex', alignItems: 'center', gap: '8px', fontSize: '0.75rem', cursor: 'pointer',
                                                    padding: '3px 6px', margin: '-3px -6px', borderRadius: '6px',
                                                    background: categoryFilter === cat ? 'rgba(118,118,128,0.1)' : 'transparent',
                                                    opacity: categoryFilter && categoryFilter !== cat ? 0.5 : 1,
                                                }}>
                                                <span style={{ width: '8px', height: '8px', borderRadius: '50%', background: categoryColorMap[cat], flexShrink: 0 }} />
                                                <span style={{ flex: 1, color: 'var(--color-text-secondary)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', fontWeight: categoryFilter === cat ? 700 : 400 }}>{cat} ({expenses.filter(e => (e.category || 'Other') === cat).length})</span>
                                                <span style={{ fontWeight: 600, color: 'var(--color-text-primary)', whiteSpace: 'nowrap' }}>৳{amount.toLocaleString()}</span>
                                            </div>
                                        ))}
                                    </div>
                                </div>
                            </div>
                        )
                    })()}

                    {/* By User */}
                    {(() => {
                        const userBreakdown: Record<string, number> = {}
                        expenses.forEach(e => {
                            const name = getName(e.submitter) || 'Unknown'
                            userBreakdown[name] = (userBreakdown[name] || 0) + Number(e.amount || 0)
                        })
                        const sorted = Object.entries(userBreakdown).sort((a, b) => b[1] - a[1])
                        const total = sorted.reduce((s, [, v]) => s + v, 0)
                        const chartColors = ['#10B981', '#2563EB', '#F59E0B', '#EF4444', '#8B5CF6', '#EC4899', '#0EA5E9', '#14B8A6', '#F97316', '#6366F1', '#84CC16']
                        const r = 70, cx = 90, cy = 90, stroke = 28
                        const circumference = 2 * Math.PI * r
                        let offset = 0
                        return (
                            <div className="card" style={{ padding: '20px' }}>
                                <div style={{ fontSize: '0.875rem', fontWeight: 600, marginBottom: '16px', color: 'var(--color-text-primary)' }}>Expenses by User</div>
                                <div style={{ display: 'flex', alignItems: 'center', gap: '24px' }}>
                                    <div style={{ position: 'relative', flexShrink: 0 }}>
                                        <svg width="180" height="180" viewBox="0 0 180 180">
                                            {sorted.map(([name, amount], i) => {
                                                const pct = total > 0 ? amount / total : 0
                                                const dashLen = pct * circumference
                                                const dashOffset = -offset
                                                offset += dashLen
                                                return (
                                                    <circle key={name} cx={cx} cy={cy} r={r} fill="none"
                                                        stroke={chartColors[i % chartColors.length]}
                                                        strokeWidth={stroke}
                                                        strokeDasharray={`${dashLen} ${circumference - dashLen}`}
                                                        strokeDashoffset={dashOffset}
                                                        transform={`rotate(-90 ${cx} ${cy})`}
                                                        style={{ transition: 'stroke-dasharray 0.5s ease, stroke-dashoffset 0.5s ease' }}
                                                    />
                                                )
                                            })}
                                        </svg>
                                        <div style={{ position: 'absolute', top: '50%', left: '50%', transform: 'translate(-50%, -50%)', textAlign: 'center' }}>
                                            <div style={{ fontSize: '0.625rem', color: 'var(--color-text-tertiary)' }}>{sorted.length} Users</div>
                                            <div style={{ fontSize: '1rem', fontWeight: 700, color: 'var(--color-text-primary)' }}>৳{total.toLocaleString()}</div>
                                        </div>
                                    </div>
                                    <div style={{ display: 'flex', flexDirection: 'column', gap: '4px', flex: 1, maxHeight: '180px', overflowY: 'auto' }}>
                                        {sorted.map(([name, amount], i) => (
                                            <div key={name} style={{ display: 'flex', alignItems: 'center', gap: '8px', fontSize: '0.75rem' }}>
                                                <span style={{ width: '8px', height: '8px', borderRadius: '50%', background: chartColors[i % chartColors.length], flexShrink: 0 }} />
                                                <span style={{ flex: 1, color: 'var(--color-text-secondary)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{name} ({expenses.filter(e => (getName(e.submitter) || 'Unknown') === name).length})</span>
                                                <span style={{ fontWeight: 600, color: 'var(--color-text-primary)', whiteSpace: 'nowrap' }}>৳{amount.toLocaleString()}</span>
                                            </div>
                                        ))}
                                    </div>
                                </div>
                            </div>
                        )
                    })()}
                </motion.div>
            )}

            {isSuperAdmin && selectedIds.length > 0 && (
                <motion.div variants={item} style={{ display: 'flex', marginBottom: '24px' }}>
                    <button className="btn btn-primary btn-sm" onClick={handleBulkApprove} disabled={bulkApproving} style={{ display: 'flex', alignItems: 'center', gap: '6px' }}>
                        ✓ {bulkApproving ? 'Approving...' : `Approve Selected (${selectedIds.length})`}
                    </button>
                </motion.div>
            )}

            {/* Expenses Table */}
            {loading ? (
                <motion.div variants={item} style={{ display: 'flex', flexDirection: 'column', gap: '12px' }}>
                    {[1, 2, 3].map(i => (
                        <div key={i} className="card" style={{ padding: '16px 20px', display: 'flex', alignItems: 'center', gap: '16px' }}>
                            <div className="skeleton" style={{ width: 36, height: 36, borderRadius: '10px', flexShrink: 0 }} />
                            <div style={{ flex: 1, display: 'flex', flexDirection: 'column', gap: '8px' }}>
                                <div className="skeleton" style={{ width: '55%', height: 14 }} />
                                <div className="skeleton" style={{ width: '35%', height: 10 }} />
                            </div>
                            <div className="skeleton" style={{ width: 70, height: 14 }} />
                        </div>
                    ))}
                </motion.div>
            ) : filtered.length === 0 ? (
                <motion.div variants={item} className="card" style={{ textAlign: 'center', padding: '60px 24px' }}>
                    <svg width="48" height="48" viewBox="0 0 24 24" fill="none" stroke="var(--color-text-tertiary)" strokeWidth="1.5" style={{ margin: '0 auto 16px' }}>
                        <path d="M12 8c-1.657 0-3 .895-3 2s1.343 2 3 2 3 .895 3 2-1.343 2-3 2m0-8c1.11 0 2.08.402 2.599 1M12 8V7m0 1v8m0 0v1m0-1c-1.11 0-2.08-.402-2.599-1M21 12a9 9 0 11-18 0 9 9 0 0118 0z" strokeLinecap="round" strokeLinejoin="round" />
                    </svg>
                    <h3 style={{ fontSize: '1.125rem', fontWeight: 600, marginBottom: '8px' }}>No expenses yet</h3>
                    <p style={{ color: 'var(--color-text-tertiary)', fontSize: '0.875rem' }}>Click &quot;Add Expense&quot; to record one.</p>
                </motion.div>
            ) : (
                <motion.div variants={item} className="card" style={{ overflow: 'hidden', padding: 0 }}>
                    <div style={{ overflowX: 'auto' }}>
                        <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: '0.8125rem' }}>
                            <thead>
                                <tr style={{ borderBottom: '1px solid var(--color-border-light)' }}>
                                    {isSuperAdmin && (
                                        <th style={{ padding: '12px 16px', width: '32px' }}>
                                            {pendingVisibleIds.length > 0 && (
                                                <input type="checkbox" checked={allPendingSelected}
                                                    onChange={e => setSelectedIds(e.target.checked ? pendingVisibleIds : [])}
                                                    title="Select all pending" style={{ cursor: 'pointer' }} />
                                            )}
                                        </th>
                                    )}
                                    <th style={{ padding: '12px 16px', textAlign: 'left', fontWeight: 600, color: 'var(--color-text-tertiary)', fontSize: '0.75rem', textTransform: 'uppercase', letterSpacing: '0.05em' }}>Date</th>
                                    <th style={{ padding: '12px 16px', textAlign: 'left', fontWeight: 600, color: 'var(--color-text-tertiary)', fontSize: '0.75rem', textTransform: 'uppercase', letterSpacing: '0.05em' }}>Category</th>
                                    <th style={{ padding: '12px 16px', textAlign: 'left', fontWeight: 600, color: 'var(--color-text-tertiary)', fontSize: '0.75rem', textTransform: 'uppercase', letterSpacing: '0.05em' }}>Description</th>
                                    <th style={{ padding: '12px 16px', textAlign: 'right', fontWeight: 600, color: 'var(--color-text-tertiary)', fontSize: '0.75rem', textTransform: 'uppercase', letterSpacing: '0.05em' }}>Amount</th>
                                    <th style={{ padding: '12px 16px', textAlign: 'left', fontWeight: 600, color: 'var(--color-text-tertiary)', fontSize: '0.75rem', textTransform: 'uppercase', letterSpacing: '0.05em' }}>Method</th>
                                    <th style={{ padding: '12px 16px', textAlign: 'left', fontWeight: 600, color: 'var(--color-text-tertiary)', fontSize: '0.75rem', textTransform: 'uppercase', letterSpacing: '0.05em' }}>Status</th>
                                    <th style={{ padding: '12px 16px', textAlign: 'left', fontWeight: 600, color: 'var(--color-text-tertiary)', fontSize: '0.75rem', textTransform: 'uppercase', letterSpacing: '0.05em' }}>Receiving Status</th>
                                    <th style={{ padding: '12px 16px', textAlign: 'left', fontWeight: 600, color: 'var(--color-text-tertiary)', fontSize: '0.75rem', textTransform: 'uppercase', letterSpacing: '0.05em' }}>By</th>
                                    {isAdmin && <th style={{ padding: '12px 16px', textAlign: 'right', fontWeight: 600, color: 'var(--color-text-tertiary)', fontSize: '0.75rem', textTransform: 'uppercase', letterSpacing: '0.05em' }}>Actions</th>}
                                </tr>
                            </thead>
                            <tbody>
                                {filtered.map((e, i) => {
                                    const sc = statusConfig[e.payment_status] || statusConfig.pending
                                    return (
                                        <tr key={e.id} style={{ borderBottom: i < filtered.length - 1 ? '1px solid var(--color-border-light)' : 'none', transition: 'background 0.15s' }}
                                            onMouseEnter={ev => (ev.currentTarget.style.background = 'rgba(118,118,128,0.04)')}
                                            onMouseLeave={ev => (ev.currentTarget.style.background = 'transparent')}>
                                            {isSuperAdmin && (
                                                <td style={{ padding: '10px 16px' }}>
                                                    {e.payment_status === 'pending' && (
                                                        <input type="checkbox" checked={selectedIds.includes(e.id)}
                                                            onChange={ev => setSelectedIds(ev.target.checked ? [...selectedIds, e.id] : selectedIds.filter(id => id !== e.id))}
                                                            style={{ cursor: 'pointer' }} />
                                                    )}
                                                </td>
                                            )}
                                            <td style={{ padding: '10px 16px', whiteSpace: 'nowrap', color: 'var(--color-text-secondary)' }}>
                                                {new Date(e.date + 'T00:00:00').toLocaleDateString('en-US', { month: 'short', day: 'numeric' })}
                                            </td>
                                            <td style={{ padding: '10px 16px' }}>
                                                {(() => {
                                                    const catColor = categoryColorMap[e.category || 'Other'] || '#64748B'
                                                    return (
                                                        <span style={{ padding: '2px 8px', borderRadius: '6px', fontSize: '0.6875rem', fontWeight: 500, background: `${catColor}1A`, color: catColor }}>
                                                            {e.category || 'Other'}
                                                        </span>
                                                    )
                                                })()}
                                            </td>
                                            <td style={{ padding: '10px 16px', maxWidth: '200px' }}>
                                                {e.description ? (
                                                    <span onClick={() => setExpandedDescriptionId(expandedDescriptionId === e.id ? null : e.id)}
                                                        title={expandedDescriptionId === e.id ? 'Click to collapse' : 'Click to see full description'}
                                                        style={expandedDescriptionId === e.id
                                                            ? { display: 'block', whiteSpace: 'normal', wordBreak: 'break-word', cursor: 'pointer' }
                                                            : { display: 'block', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', cursor: 'pointer' }}>
                                                        {e.description}
                                                    </span>
                                                ) : '-'}
                                            </td>
                                            <td style={{ padding: '10px 16px', textAlign: 'right', fontWeight: 600, fontFamily: 'monospace' }}>
                                                ৳{Number(e.amount).toLocaleString()}
                                            </td>
                                            <td style={{ padding: '10px 16px', color: 'var(--color-text-tertiary)' }}>
                                                {e.payment_method ? (e.invoice_id ? `${e.payment_method} (${e.invoice_id})` : e.payment_method) : '-'}
                                            </td>
                                            <td style={{ padding: '10px 16px' }}>
                                                <span style={{ padding: '2px 8px', borderRadius: '6px', fontSize: '0.6875rem', fontWeight: 600, color: sc.color, background: sc.bg }}>{sc.label}</span>
                                            </td>
                                            <td style={{ padding: '10px 16px' }}>
                                                {/* Independent of Status above — tracks employee
                                                    repayment of the linked Salary Advance/
                                                    Employee Loan, not the company's own paid/
                                                    pending approval. Only set for those two
                                                    categories; every other expense shows '-'. */}
                                                {e.receiving_status ? (
                                                    <span style={{
                                                        padding: '2px 8px', borderRadius: '6px', fontSize: '0.6875rem', fontWeight: 600,
                                                        color: e.receiving_status.startsWith('Paid') ? '#16A34A' : '#B45309',
                                                        background: e.receiving_status.startsWith('Paid') ? 'rgba(22,163,74,0.1)' : 'rgba(217,119,6,0.12)',
                                                    }}>
                                                        {e.receiving_status}
                                                    </span>
                                                ) : (
                                                    <span style={{ color: 'var(--color-text-tertiary)' }}>-</span>
                                                )}
                                            </td>
                                            <td style={{ padding: '10px 16px' }}>
                                                {(() => {
                                                    const submitterName = getName(e.submitter)
                                                    if (!submitterName) return <span style={{ color: 'var(--color-text-tertiary)', fontSize: '0.75rem' }}>-</span>
                                                    const userColor = userColorMap[submitterName] || '#64748B'
                                                    return (
                                                        <span style={{ padding: '2px 8px', borderRadius: '6px', fontSize: '0.6875rem', fontWeight: 500, background: `${userColor}1A`, color: userColor }}>
                                                            {submitterName}
                                                        </span>
                                                    )
                                                })()}
                                            </td>
                                            {isAdmin && (
                                                <td style={{ padding: '10px 16px', textAlign: 'right' }}>
                                                    <div style={{ display: 'flex', gap: '4px', justifyContent: 'flex-end' }}>
                                                        {e.payment_status === 'pending' && isSuperAdmin && (
                                                            <button className="btn btn-ghost btn-sm" onClick={() => handleApproval(e.id, 'paid')} title="Approve" style={{ padding: '4px', color: '#10B981' }}>✓</button>
                                                        )}
                                                        <button className="btn btn-ghost btn-sm" onClick={() => openEditModal(e)} style={{ padding: '4px' }} title="Edit">
                                                            <svg width="14" height="14" viewBox="0 0 20 20" fill="currentColor"><path d="M13.586 3.586a2 2 0 112.828 2.828l-.793.793-2.828-2.828.793-.793zM11.379 5.793L3 14.172V17h2.828l8.38-8.379-2.83-2.828z" /></svg>
                                                        </button>
                                                        <button className="btn btn-ghost btn-sm" onClick={() => handleDelete(e.id)} style={{ padding: '4px', color: '#DC2626' }} title="Remove">
                                                            <svg width="14" height="14" viewBox="0 0 20 20" fill="currentColor"><path fillRule="evenodd" d="M9 2a1 1 0 00-.894.553L7.382 4H4a1 1 0 000 2v10a2 2 0 002 2h8a2 2 0 002-2V6a1 1 0 100-2h-3.382l-.724-1.447A1 1 0 0011 2H9zM7 8a1 1 0 012 0v6a1 1 0 11-2 0V8zm5-1a1 1 0 00-1 1v6a1 1 0 102 0V8a1 1 0 00-1-1z" clipRule="evenodd" /></svg>
                                                        </button>
                                                    </div>
                                                </td>
                                            )}
                                        </tr>
                                    )
                                })}
                            </tbody>
                        </table>
                    </div>
                </motion.div>
            )}

            </>
            )}

            {/* Add/Edit Expense modal — rendered outside the Expenses tab so Manager Funds can
                open the very same form (an admin adding their own fund expense). */}
            <AnimatePresence>
                {showModal && (
                    <motion.div className="modal-overlay" initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }} onClick={() => setShowModal(false)}>
                        <motion.div className="modal" initial={{ opacity: 0, scale: 0.95, y: 20 }} animate={{ opacity: 1, scale: 1, y: 0 }} exit={{ opacity: 0, scale: 0.95, y: 20 }}
                            onClick={e => e.stopPropagation()} style={{ maxWidth: '520px', width: '100%' }}>
                            <div className="modal-header" style={{ borderBottom: 'none', paddingBottom: 0, justifyContent: 'center', position: 'relative' }}>
                                <div style={{ position: 'absolute', top: '16px', right: '16px' }}>
                                    <button className="btn btn-ghost btn-sm" onClick={() => setShowModal(false)}>
                                        <svg width="20" height="20" viewBox="0 0 20 20" fill="currentColor"><path fillRule="evenodd" d="M4.293 4.293a1 1 0 011.414 0L10 8.586l4.293-4.293a1 1 0 111.414 1.414L11.414 10l4.293 4.293a1 1 0 01-1.414 1.414L10 11.414l-4.293 4.293a1 1 0 01-1.414-1.414L8.586 10 4.293 5.707a1 1 0 010-1.414z" clipRule="evenodd" /></svg>
                                    </button>
                                </div>
                                <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: '12px' }}>
                                    <div style={{ width: '56px', height: '56px', borderRadius: '16px', background: 'rgba(118,118,128,0.06)', display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
                                        <svg width="28" height="28" viewBox="0 0 24 24" fill="none" stroke="var(--color-text-secondary)" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round">
                                            <rect x="3" y="6" width="18" height="12" rx="2" /><path d="M7 12h.01M17 12h.01" /><circle cx="12" cy="12" r="2" />
                                        </svg>
                                    </div>
                                    <h2 className="modal-title" style={{ fontSize: '1.25rem', fontWeight: 600 }}>{editingExpense ? 'Edit Expense' : 'New Expense'}</h2>
                                </div>
                            </div>
                            <div className="modal-body" style={{ display: 'flex', flexDirection: 'column', gap: '20px', paddingTop: '24px' }}>
                                
                                {/* Amount Input - Minimal */}
                                <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', background: 'rgba(118,118,128,0.03)', padding: '24px', borderRadius: '16px', border: '1px solid var(--color-border-light)' }}>
                                    <label style={{ fontSize: '0.75rem', fontWeight: 600, color: 'var(--color-text-tertiary)', textTransform: 'uppercase', letterSpacing: '0.05em', marginBottom: '8px' }}>Amount Spent</label>
                                    <div style={{ display: 'flex', alignItems: 'center', gap: '6px' }}>
                                        <span style={{ fontSize: '1.75rem', fontWeight: 600, color: 'var(--color-text-tertiary)' }}>৳</span>
                                        <input 
                                            type="number" 
                                            value={form.amount} 
                                            onChange={e => setForm({ ...form, amount: e.target.value })} 
                                            placeholder="0" 
                                            style={{ 
                                                fontSize: '3rem', fontWeight: 700, color: 'var(--color-text-primary)', 
                                                background: 'transparent', border: 'none', outline: 'none', 
                                                width: '160px', textAlign: 'center', padding: 0 
                                            }} 
                                        />
                                    </div>
                                </div>

                                <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '16px' }}>
                                    <div className="form-group">
                                        <label className="form-label" style={{ display: 'flex', alignItems: 'center', gap: '6px', color: 'var(--color-text-secondary)' }}>
                                            <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round"><rect x="3" y="4" width="18" height="18" rx="2" ry="2"></rect><line x1="16" y1="2" x2="16" y2="6"></line><line x1="8" y1="2" x2="8" y2="6"></line><line x1="3" y1="10" x2="21" y2="10"></line></svg>
                                            Date
                                        </label>
                                        <ModernDatePicker value={form.date} onChange={val => setForm({ ...form, date: val })} />
                                    </div>
                                    <div className="form-group">
                                        <label className="form-label" style={{ display: 'flex', alignItems: 'center', gap: '6px', color: 'var(--color-text-secondary)' }}>
                                            <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round"><path d="M20.59 13.41l-7.17 7.17a2 2 0 0 1-2.83 0L2 12V2h10l8.59 8.59a2 2 0 0 1 0 2.82z"></path><line x1="7" y1="7" x2="7.01" y2="7"></line></svg>
                                            Category
                                        </label>
                                        <select className="form-input" value={form.category} onChange={e => {
                                            const category = e.target.value
                                            setForm({ ...form, category })
                                            if (REQUIRE_PROOF_CATEGORIES.includes(category)) setShowExtraFields(true)
                                        }} style={{ padding: '10px 14px', borderRadius: '10px' }}>
                                            <option value="">Select category...</option>
                                            {[...categories, ...settingsCategories.filter(c => !categories.includes(c))].map(c => (
                                                <option key={c} value={c} style={REQUIRE_PROOF_CATEGORIES.includes(c) ? { backgroundColor: '#FEE2E2', color: '#DC2626' } : undefined}>{c}</option>
                                            ))}
                                        </select>
                                    </div>
                                </div>

                                <div className="form-group">
                                    <label className="form-label" style={{ display: 'flex', alignItems: 'center', gap: '6px', color: 'var(--color-text-secondary)' }}>
                                        <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round"><path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"></path><polyline points="14 2 14 8 20 8"></polyline><line x1="16" y1="13" x2="8" y2="13"></line><line x1="16" y1="17" x2="8" y2="17"></line><polyline points="10 9 9 9 8 9"></polyline></svg>
                                        Description
                                    </label>
                                    <input className="form-input" value={form.description} onChange={e => setForm({ ...form, description: e.target.value })} placeholder="e.g. Bought some snacks for the team..." required style={{ padding: '12px 14px', borderRadius: '10px', fontSize: '1rem' }} />
                                </div>
                                
                                <AnimatePresence>
                                    {showExtraFields ? (
                                        <motion.div initial={{ height: 0, opacity: 0 }} animate={{ height: 'auto', opacity: 1 }} exit={{ height: 0, opacity: 0 }} style={{ overflow: 'hidden' }}>
                                            <div style={{ display: 'flex', flexDirection: 'column', gap: '16px', paddingTop: '16px', borderTop: '1px dashed var(--color-border-light)' }}>
                                                <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '16px' }}>
                                                    <div className="form-group">
                                                        <label className="form-label">Fund (Method){requiresProof && ' *'}</label>
                                                        <select className="form-input" value={form.fund_id || form.payment_method} onChange={e => {
                                                            const fund = funds.find(f => f.id === e.target.value)
                                                            if (fund) {
                                                                setForm({ ...form, fund_id: fund.id, payment_method: fund.name })
                                                            } else {
                                                                setForm({ ...form, fund_id: '', payment_method: e.target.value })
                                                            }
                                                        }}>
                                                            <option value="">Select Fund...</option>
                                                            {funds.map(f => <option key={f.id} value={f.id}>{f.name}</option>)}
                                                            {/* Fallback for legacy methods */}
                                                            {paymentMethods.filter(pm => !funds.some(f => f.name === pm)).map(m => <option key={m} value={m}>{m}</option>)}
                                                        </select>
                                                    </div>
                                                    <div className="form-group">
                                                        <label className="form-label">Invoice ID / Transaction ID{requiresProof && ' *'}</label>
                                                        <input className="form-input" value={form.invoice_id} onChange={e => setForm({ ...form, invoice_id: e.target.value })} placeholder="#INV-001" />
                                                    </div>
                                                </div>
                                                <div className="form-group">
                                                    <label className="form-label">Additional Note</label>
                                                    <input className="form-input" value={form.note} onChange={e => setForm({ ...form, note: e.target.value })} placeholder="Any extra details..." />
                                                </div>
                                            </div>
                                        </motion.div>
                                    ) : (
                                        <button className="btn btn-ghost" onClick={() => setShowExtraFields(true)} style={{ color: 'var(--color-text-tertiary)', fontSize: '0.875rem', marginTop: '-8px' }}>
                                            + Add method, invoice, or notes
                                        </button>
                                    )}
                                </AnimatePresence>
                            </div>
                            <div className="modal-footer" style={{ borderTop: 'none', paddingTop: 0 }}>
                                <button 
                                    className="btn btn-primary" 
                                    onClick={handleSave} 
                                    disabled={saving || !isExpenseFormValid}
                                    style={{ width: '100%', padding: '14px', fontSize: '1rem', borderRadius: '12px', background: isExpenseFormValid ? '#0070f3' : 'var(--color-bg-secondary)', color: isExpenseFormValid ? 'white' : 'var(--color-text-tertiary)', transition: 'all 0.2s ease', border: 'none', fontWeight: 600 }}
                                >
                                    {saving ? 'Saving...' : editingExpense ? 'Update Expense' : 'Record Expense'}
                                </button>
                            </div>
                        </motion.div>
                    </motion.div>
                )}
            </AnimatePresence>

            {/* Add Budget Modal */}
            <AnimatePresence>
                {showBudgetModal && (
                    <motion.div className="modal-overlay" initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }} onClick={() => setShowBudgetModal(false)}>
                        <motion.div className="modal" initial={{ opacity: 0, scale: 0.95, y: 20 }} animate={{ opacity: 1, scale: 1, y: 0 }} exit={{ opacity: 0, scale: 0.95, y: 20 }}
                            onClick={e => e.stopPropagation()} style={{ maxWidth: '400px', width: '100%' }}>
                            <div className="modal-header">
                                <h2 className="modal-title" style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
                                    <svg width="20" height="20" viewBox="0 0 20 20" fill="#3B82F6"><path fillRule="evenodd" d="M10 18a8 8 0 100-16 8 8 0 000 16zm1-11a1 1 0 10-2 0v2H7a1 1 0 100 2h2v2a1 1 0 102 0v-2h2a1 1 0 100-2h-2V7z" clipRule="evenodd" /></svg>
                                    Set Monthly Budget
                                </h2>
                                <button className="btn btn-ghost btn-sm" onClick={() => setShowBudgetModal(false)}>
                                    <svg width="20" height="20" viewBox="0 0 20 20" fill="currentColor"><path fillRule="evenodd" d="M4.293 4.293a1 1 0 011.414 0L10 8.586l4.293-4.293a1 1 0 111.414 1.414L11.414 10l4.293 4.293a1 1 0 01-1.414 1.414L10 11.414l-4.293 4.293a1 1 0 01-1.414-1.414L8.586 10 4.293 5.707a1 1 0 010-1.414z" clipRule="evenodd" /></svg>
                                </button>
                            </div>
                            <div className="modal-body" style={{ display: 'flex', flexDirection: 'column', gap: '14px' }}>
                                <div className="form-group">
                                    <label className="form-label">Budget Amount (৳) *</label>
                                    <input className="form-input" type="number" value={budgetAmount} onChange={e => setBudgetAmount(e.target.value)} placeholder="Enter budget for this period" />
                                </div>
                                <p style={{ fontSize: '0.8125rem', color: 'var(--color-text-tertiary)', lineHeight: 1.5 }}>
                                    This will add a budget entry to the current period. To adjust the budget, you can add another entry or delete the existing one from the Income Entries table below.
                                </p>
                            </div>
                            <div className="modal-footer">
                                <button className="btn btn-secondary btn-sm" onClick={() => setShowBudgetModal(false)}>Cancel</button>
                                <button className="btn btn-sm" style={{ background: '#3B82F6', color: '#fff', border: 'none' }} onClick={handleBudgetSave} disabled={incomeSaving || !budgetAmount}>
                                    {incomeSaving ? 'Saving...' : 'Set Budget'}
                                </button>
                            </div>
                        </motion.div>
                    </motion.div>
                )}
            </AnimatePresence>

            {/* Income tab — mirrors the Expenses tab's structure (cards → date filter →
                search → table), per its own clean foundation: no expense-specific logic
                copied in, just the same visual pattern applied to the existing income data/
                handlers that already lived on this page. */}
            {activeTab === 'income' && isAdmin && (
                <>
                    <motion.div variants={item} style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(180px, 1fr))', gap: '12px', marginBottom: '24px' }}>
                        {incomeStatCards.map(s => (
                            <div key={s.label} className="card" style={{ padding: '16px 20px' }}>
                                <div style={{ fontSize: '0.75rem', color: 'var(--color-text-tertiary)', marginBottom: '4px' }}>{s.label}</div>
                                <div style={{ fontSize: '1.375rem', fontWeight: 700, color: s.color, lineHeight: 1.2 }}>{s.value}</div>
                                <div style={{ fontSize: '0.6875rem', color: 'var(--color-text-tertiary)', marginTop: '2px' }}>{s.sub}</div>
                            </div>
                        ))}
                    </motion.div>

                    {/* Cash (manually recorded income, plus Product Sell) vs Order Advance
                        (auto-mirrored from verified Work Log advances, read-only — no Add Income
                        here, plus its own Cashout/Transaction sections below) — same underline
                        sub-nav visual pattern as the Expenses tab's own Overview/Budgets/Funds/...
                        tab bar above. */}
                    <motion.div variants={item} style={{ display: 'flex', gap: '24px', borderBottom: '1px solid var(--color-border-light)', marginBottom: '20px' }}>
                        {([{ key: 'cash', label: 'Cash' }, { key: 'advance', label: 'Order Advance' }] as const).map(opt => {
                            const isActive = opt.key === 'cash' ? incomeSubTab === 'cash' : incomeSubTab !== 'cash'
                            return (
                                <button
                                    key={opt.key}
                                    onClick={() => setIncomeSubTab(opt.key)}
                                    style={{
                                        background: 'none', border: 'none', padding: '0 0 10px 0',
                                        fontSize: '0.9375rem', fontWeight: isActive ? 600 : 500,
                                        color: isActive ? 'var(--color-text-primary)' : 'var(--color-text-tertiary)',
                                        cursor: 'pointer', position: 'relative'
                                    }}
                                >
                                    {opt.label}
                                    {isActive && (
                                        <motion.div layoutId="incSubTab" style={{ position: 'absolute', bottom: '-1px', left: 0, right: 0, height: '2px', background: '#0070f3', borderRadius: '2px' }} />
                                    )}
                                </button>
                            )
                        })}
                    </motion.div>

                    {/* Date Range Filter — shares dateRange/refDate/customStart/customEnd with
                        the Expenses tab: fetchExpenses() already pulls both expenses and
                        income for the same window in one pass, so this stays one filter, not
                        two independent ones that could drift apart. */}
                    <motion.div variants={item} style={{ display: 'flex', alignItems: 'center', gap: '12px', marginBottom: '16px', flexWrap: 'wrap' }}>
                        <div style={{ display: 'flex', position: 'relative', background: 'rgba(118,118,128,0.08)', borderRadius: '10px', padding: '2px' }}>
                            {([{ key: 'today', label: 'Today' }, { key: 'week', label: 'This Week' }, { key: 'month', label: 'This Month' }, { key: 'lastMonth', label: 'Last Month' }, { key: 'custom', label: 'Custom' }] as const).map(opt => (
                                <button key={opt.key} onClick={() => setDateRange(opt.key)}
                                    style={{ position: 'relative', padding: '6px 14px', borderRadius: '8px', border: 'none', fontSize: '0.8125rem', fontWeight: 500, background: 'transparent', color: dateRange === opt.key ? 'var(--color-text-primary)' : 'var(--color-text-tertiary)', cursor: 'pointer', transition: 'color 0.2s', zIndex: 1 }}>
                                    {dateRange === opt.key && (
                                        <motion.div layoutId="incDateTab" style={{ position: 'absolute', inset: 0, background: 'var(--color-bg-primary)', borderRadius: '8px', boxShadow: '0 1px 3px rgba(0,0,0,0.08)' }} transition={{ type: 'spring', stiffness: 400, damping: 30 }} />
                                    )}
                                    <span style={{ position: 'relative', zIndex: 1 }}>{opt.label}</span>
                                </button>
                            ))}
                        </div>
                        {(dateRange === 'today' || dateRange === 'week' || dateRange === 'month') && (
                            <div style={{ display: 'flex', alignItems: 'center', gap: '8px', background: 'var(--color-surface)', border: '1px solid var(--color-border-light)', borderRadius: '10px', padding: '4px' }}>
                                <button className="btn btn-ghost btn-icon" onClick={() => {
                                    const d = new Date(refDate); d.setDate(d.getDate() - (dateRange === 'week' ? 7 : dateRange === 'month' ? 30 : 1)); setRefDate(getLocalDateString(d))
                                }} style={{ borderRadius: '8px' }}>
                                    <svg width="16" height="16" viewBox="0 0 20 20" fill="currentColor"><path fillRule="evenodd" d="M12.707 5.293a1 1 0 010 1.414L9.414 10l3.293 3.293a1 1 0 01-1.414 1.414l-4-4a1 1 0 010-1.414l4-4a1 1 0 011.414 0z" clipRule="evenodd" /></svg>
                                </button>
                                <div style={{ width: '160px' }}>
                                    <ModernDatePicker value={refDate} onChange={setRefDate} />
                                </div>
                                <button className="btn btn-ghost btn-icon" onClick={() => {
                                    const d = new Date(refDate); d.setDate(d.getDate() + (dateRange === 'week' ? 7 : dateRange === 'month' ? 30 : 1)); setRefDate(getLocalDateString(d))
                                }} style={{ borderRadius: '8px' }}>
                                    <svg width="16" height="16" viewBox="0 0 20 20" fill="currentColor"><path fillRule="evenodd" d="M7.293 14.707a1 1 0 010-1.414L10.586 10 7.293 6.707a1 1 0 011.414-1.414l4 4a1 1 0 010 1.414l-4 4a1 1 0 01-1.414 0z" clipRule="evenodd" /></svg>
                                </button>
                            </div>
                        )}
                        {dateRange === 'custom' && (
                            <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
                                <div style={{ width: '150px' }}><ModernDatePicker value={customStart} onChange={setCustomStart} placeholder="Start Date" /></div>
                                <span style={{ color: 'var(--color-text-tertiary)', fontSize: '0.8125rem' }}>to</span>
                                <div style={{ width: '150px' }}><ModernDatePicker value={customEnd} onChange={setCustomEnd} placeholder="End Date" /></div>
                            </div>
                        )}
                        {dateRange === 'lastMonth' && (
                            <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
                                <div style={{ width: '150px' }}><ModernDatePicker value={getLastMonthRange().start} onChange={() => {}} disabled /></div>
                                <span style={{ color: 'var(--color-text-tertiary)', fontSize: '0.8125rem' }}>to</span>
                                <div style={{ width: '150px' }}><ModernDatePicker value={getLastMonthRange().end} onChange={() => {}} disabled /></div>
                            </div>
                        )}
                    </motion.div>

                    {/* Search */}
                    <motion.div variants={item} style={{ display: 'flex', alignItems: 'center', gap: '16px', marginBottom: '24px', flexWrap: 'wrap' }}>
                        <div style={{ flex: 1, minWidth: '200px', maxWidth: '300px' }}>
                            <div style={{ position: 'relative' }}>
                                <svg width="15" height="15" viewBox="0 0 20 20" fill="var(--color-text-tertiary)" style={{ position: 'absolute', left: '11px', top: '50%', transform: 'translateY(-50%)', opacity: 0.5 }}>
                                    <path fillRule="evenodd" d="M8 4a4 4 0 100 8 4 4 0 000-8zM2 8a6 6 0 1110.89 3.476l4.817 4.817a1 1 0 01-1.414 1.414l-4.816-4.816A6 6 0 012 8z" clipRule="evenodd" />
                                </svg>
                                <input className="form-input" type="text" placeholder="Search income..."
                                    value={incomeSearchQuery} onChange={e => setIncomeSearchQuery(e.target.value)}
                                    style={{ paddingLeft: '34px', height: '36px', fontSize: '0.8125rem', background: 'rgba(118,118,128,0.08)', border: 'none', borderRadius: '10px' }}
                                />
                            </div>
                        </div>
                    </motion.div>

                    {/* Donut Chart: By Source — same visual pattern as the Expenses tab's "By
                        Category" chart, grouping by getIncomeSourceDisplay's label (an 'Order
                        Advance' entry splits out by its specific gateway, e.g. "Order Advance
                        (bKash - Personal(...))", rather than lumping every advance into one
                        slice regardless of which gateway received it), using that same helper's
                        color so a slice always matches its pill color in the table below. Beside
                        it: "Amount Details" — each account's real running balance, deliberately
                        ALL-TIME (ignores the date filter above) with its own pie chart, so it's
                        never just a snapshot of the currently selected period. Shown for every
                        Income Hub view (Cash and all three Order Advance sections below), since
                        Amount Details is always-true account data. */}
                    <motion.div variants={item} style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(320px, 1fr))', gap: '16px', marginBottom: '24px' }}>
                        {(() => {
                                const sourceBreakdown: Record<string, { amount: number; color: string }> = {}
                                incomeBySubTab.forEach(e => {
                                    const { label, color } = getIncomeSourceDisplay(e)
                                    if (!sourceBreakdown[label]) sourceBreakdown[label] = { amount: 0, color }
                                    sourceBreakdown[label].amount += (Number(e.amount) || 0)
                                })
                                const sorted = Object.entries(sourceBreakdown).sort((a, b) => b[1].amount - a[1].amount)
                                const total = sorted.reduce((s, [, v]) => s + v.amount, 0)
                                const r = 70, cx = 90, cy = 90, stroke = 28
                                const circumference = 2 * Math.PI * r
                                let offset = 0
                                return (
                                    <div className="card" style={{ padding: '20px' }}>
                                        <div style={{ fontSize: '0.875rem', fontWeight: 600, marginBottom: '16px', color: 'var(--color-text-primary)' }}>Income by Source</div>
                                        {sorted.length === 0 ? (
                                            <div style={{ fontSize: '0.8125rem', color: 'var(--color-text-tertiary)' }}>No income in this period</div>
                                        ) : (
                                        <div style={{ display: 'flex', alignItems: 'center', gap: '24px' }}>
                                            <div style={{ position: 'relative', flexShrink: 0 }}>
                                                <svg width="180" height="180" viewBox="0 0 180 180">
                                                    {sorted.map(([src, { amount, color }]) => {
                                                        const pct = total > 0 ? amount / total : 0
                                                        const dashLen = pct * circumference
                                                        const dashOffset = -offset
                                                        offset += dashLen
                                                        return (
                                                            <circle key={src} cx={cx} cy={cy} r={r} fill="none"
                                                                stroke={color}
                                                                strokeWidth={stroke}
                                                                strokeDasharray={`${dashLen} ${circumference - dashLen}`}
                                                                strokeDashoffset={dashOffset}
                                                                transform={`rotate(-90 ${cx} ${cy})`}
                                                                style={{ transition: 'stroke-dasharray 0.5s ease, stroke-dashoffset 0.5s ease' }}
                                                            />
                                                        )
                                                    })}
                                                </svg>
                                                <div style={{ position: 'absolute', top: '50%', left: '50%', transform: 'translate(-50%, -50%)', textAlign: 'center' }}>
                                                    <div style={{ fontSize: '0.625rem', color: 'var(--color-text-tertiary)' }}>Total</div>
                                                    <div style={{ fontSize: '1rem', fontWeight: 700, color: 'var(--color-text-primary)' }}>৳{total.toLocaleString()}</div>
                                                </div>
                                            </div>
                                            <div style={{ display: 'flex', flexDirection: 'column', gap: '4px', flex: 1, maxHeight: '180px', overflowY: 'auto' }}>
                                                {sorted.map(([src, { amount, color }]) => (
                                                    <div key={src} style={{ display: 'flex', alignItems: 'center', gap: '8px', fontSize: '0.75rem' }}>
                                                        <span style={{ width: '8px', height: '8px', borderRadius: '50%', background: color, flexShrink: 0 }} />
                                                        <span style={{ flex: 1, color: 'var(--color-text-secondary)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{src} ({incomeBySubTab.filter(e => getIncomeSourceDisplay(e).label === src).length})</span>
                                                        <span style={{ fontWeight: 600, color: 'var(--color-text-primary)', whiteSpace: 'nowrap' }}>৳{amount.toLocaleString()}</span>
                                                    </div>
                                                ))}
                                            </div>
                                        </div>
                                        )}
                                    </div>
                                )
                            })()}
                            {(() => {
                                const sorted = allTimeAccountBalances
                                const total = sorted.reduce((s, [, v]) => s + Math.max(v.amount, 0), 0)
                                const r = 70, cx = 90, cy = 90, stroke = 28
                                const circumference = 2 * Math.PI * r
                                let offset = 0
                                return (
                                    <div className="card" style={{ padding: '20px' }}>
                                        <div style={{ fontSize: '0.875rem', fontWeight: 600, marginBottom: '16px', color: 'var(--color-text-primary)' }}>Amount Details</div>
                                        {sorted.length === 0 ? (
                                            <div style={{ fontSize: '0.8125rem', color: 'var(--color-text-tertiary)' }}>No account balances yet</div>
                                        ) : (
                                        <div style={{ display: 'flex', alignItems: 'center', gap: '24px' }}>
                                            <div style={{ position: 'relative', flexShrink: 0 }}>
                                                <svg width="180" height="180" viewBox="0 0 180 180">
                                                    {sorted.map(([acc, { amount, color }]) => {
                                                        const pct = total > 0 ? Math.max(amount, 0) / total : 0
                                                        const dashLen = pct * circumference
                                                        const dashOffset = -offset
                                                        offset += dashLen
                                                        return (
                                                            <circle key={acc} cx={cx} cy={cy} r={r} fill="none"
                                                                stroke={color}
                                                                strokeWidth={stroke}
                                                                strokeDasharray={`${dashLen} ${circumference - dashLen}`}
                                                                strokeDashoffset={dashOffset}
                                                                transform={`rotate(-90 ${cx} ${cy})`}
                                                                style={{ transition: 'stroke-dasharray 0.5s ease, stroke-dashoffset 0.5s ease' }}
                                                            />
                                                        )
                                                    })}
                                                </svg>
                                                <div style={{ position: 'absolute', top: '50%', left: '50%', transform: 'translate(-50%, -50%)', textAlign: 'center' }}>
                                                    <div style={{ fontSize: '0.625rem', color: 'var(--color-text-tertiary)' }}>Total</div>
                                                    <div style={{ fontSize: '1rem', fontWeight: 700, color: 'var(--color-text-primary)' }}>৳{total.toLocaleString()}</div>
                                                </div>
                                            </div>
                                            <div style={{ display: 'flex', flexDirection: 'column', gap: '4px', flex: 1, maxHeight: '180px', overflowY: 'auto' }}>
                                                {sorted.map(([acc, { amount, color }]) => (
                                                    <div key={acc} style={{ display: 'flex', alignItems: 'center', gap: '8px', fontSize: '0.75rem' }}>
                                                        <span style={{ width: '8px', height: '8px', borderRadius: '50%', background: color, flexShrink: 0 }} />
                                                        <span style={{ flex: 1, color: 'var(--color-text-secondary)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{acc}</span>
                                                        <span style={{ fontWeight: 600, color: amount < 0 ? '#DC2626' : 'var(--color-text-primary)', whiteSpace: 'nowrap' }}>৳{amount.toLocaleString()}</span>
                                                    </div>
                                                ))}
                                            </div>
                                        </div>
                                        )}
                                    </div>
                                )
                            })()}
                    </motion.div>

                    {/* Order Advance section nav: Advance (the income list) | Cashout | Transaction
                        — nested one level under the "Order Advance" top tab, placed right under
                        the Income by Source / Amount Details row above. Cash never shows this. */}
                    {incomeSubTab !== 'cash' && (
                        <motion.div variants={item} style={{ display: 'flex', gap: '8px', marginBottom: '20px' }}>
                            {([{ key: 'advance', label: 'Advance' }, { key: 'cashout', label: 'Cashout' }, { key: 'transaction', label: 'Transaction' }] as const).map(opt => (
                                <button key={opt.key} onClick={() => setIncomeSubTab(opt.key)}
                                    style={{
                                        position: 'relative', padding: '6px 14px', borderRadius: '8px', border: 'none',
                                        fontSize: '0.8125rem', fontWeight: 500, cursor: 'pointer', transition: 'color 0.2s',
                                        background: incomeSubTab === opt.key ? 'rgba(118,118,128,0.1)' : 'transparent',
                                        color: incomeSubTab === opt.key ? 'var(--color-text-primary)' : 'var(--color-text-tertiary)',
                                    }}>
                                    {opt.label}
                                </button>
                            ))}
                        </motion.div>
                    )}

                    {/* Income Table */}
                    {(incomeSubTab === 'cash' || incomeSubTab === 'advance') && (loading ? (
                        <motion.div variants={item} style={{ display: 'flex', flexDirection: 'column', gap: '12px' }}>
                            {[1, 2, 3].map(i => (
                                <div key={i} className="card" style={{ padding: '16px 20px', display: 'flex', alignItems: 'center', gap: '16px' }}>
                                    <div className="skeleton" style={{ width: 36, height: 36, borderRadius: '10px', flexShrink: 0 }} />
                                    <div style={{ flex: 1, display: 'flex', flexDirection: 'column', gap: '8px' }}>
                                        <div className="skeleton" style={{ width: '55%', height: 14 }} />
                                        <div className="skeleton" style={{ width: '35%', height: 10 }} />
                                    </div>
                                    <div className="skeleton" style={{ width: 70, height: 14 }} />
                                </div>
                            ))}
                        </motion.div>
                    ) : filteredIncome.length === 0 ? (
                        <motion.div variants={item} className="card" style={{ textAlign: 'center', padding: '60px 24px' }}>
                            <svg width="48" height="48" viewBox="0 0 20 20" fill="#10B981" style={{ margin: '0 auto 16px', opacity: 0.5 }}><path fillRule="evenodd" d="M10 18a8 8 0 100-16 8 8 0 000 16zm1-11a1 1 0 10-2 0v2H7a1 1 0 100 2h2v2a1 1 0 102 0v-2h2a1 1 0 100-2h-2V7z" clipRule="evenodd" /></svg>
                            <h3 style={{ fontSize: '1.125rem', fontWeight: 600, marginBottom: '8px' }}>No income yet</h3>
                            <p style={{ color: 'var(--color-text-tertiary)', fontSize: '0.875rem' }}>Click &quot;Add Income&quot; to record one.</p>
                        </motion.div>
                    ) : (
                        <motion.div variants={item} className="card" style={{ overflow: 'hidden', padding: 0 }}>
                            <div style={{ overflowX: 'auto' }}>
                                <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: '0.8125rem' }}>
                                    <thead>
                                        <tr style={{ borderBottom: '1px solid var(--color-border-light)' }}>
                                            <th style={{ padding: '10px 16px', textAlign: 'left', fontWeight: 600, color: 'var(--color-text-tertiary)', fontSize: '0.75rem', textTransform: 'uppercase' }}>Date</th>
                                            <th style={{ padding: '10px 16px', textAlign: 'left', fontWeight: 600, color: 'var(--color-text-tertiary)', fontSize: '0.75rem', textTransform: 'uppercase' }}>Description</th>
                                            <th style={{ padding: '10px 16px', textAlign: 'left', fontWeight: 600, color: 'var(--color-text-tertiary)', fontSize: '0.75rem', textTransform: 'uppercase' }}>Source</th>
                                            <th style={{ padding: '10px 16px', textAlign: 'right', fontWeight: 600, color: 'var(--color-text-tertiary)', fontSize: '0.75rem', textTransform: 'uppercase' }}>Amount</th>
                                            <th style={{ padding: '10px 16px', textAlign: 'right', fontWeight: 600, color: 'var(--color-text-tertiary)', fontSize: '0.75rem', textTransform: 'uppercase' }}>Actions</th>
                                        </tr>
                                    </thead>
                                    <tbody>
                                        {filteredIncome.map((inc, idx) => (
                                            <tr key={inc.id} style={{ borderBottom: idx < filteredIncome.length - 1 ? '1px solid var(--color-border-light)' : 'none' }}>
                                                <td style={{ padding: '10px 16px', color: 'var(--color-text-secondary)' }}>{new Date(inc.date + 'T00:00:00').toLocaleDateString('en-US', { month: 'short', day: 'numeric' })}</td>
                                                <td style={{ padding: '10px 16px' }}>{inc.description || '-'}</td>
                                                <td style={{ padding: '10px 16px' }}>
                                                    {inc.source ? (() => {
                                                        const { base, detail, color } = getIncomeSourceDisplay(inc)
                                                        return (
                                                            <span style={{ padding: '2px 8px', borderRadius: '6px', fontSize: '0.6875rem', fontWeight: 600, color, background: `${color}15` }}>
                                                                {base}
                                                                {detail && <span style={{ fontWeight: 500, color: 'var(--color-text-tertiary)' }}> ({detail})</span>}
                                                            </span>
                                                        )
                                                    })() : <span style={{ color: 'var(--color-text-tertiary)' }}>-</span>}
                                                </td>
                                                <td style={{ padding: '10px 16px', textAlign: 'right', fontWeight: 600, color: inc.source ? getIncomeSourceDisplay(inc).amountColor : '#10B981', fontFamily: 'monospace' }}>+৳{Number(inc.amount).toLocaleString()}</td>
                                                <td style={{ padding: '10px 16px', textAlign: 'right' }}>
                                                    <button className="btn btn-ghost btn-sm" onClick={() => handleIncomeDelete(inc.id)} style={{ padding: '4px', color: '#DC2626' }}>
                                                        <svg width="14" height="14" viewBox="0 0 20 20" fill="currentColor"><path fillRule="evenodd" d="M9 2a1 1 0 00-.894.553L7.382 4H4a1 1 0 000 2v10a2 2 0 002 2h8a2 2 0 002-2V6a1 1 0 100-2h-3.382l-.724-1.447A1 1 0 0011 2H9zM7 8a1 1 0 012 0v6a1 1 0 11-2 0V8zm5-1a1 1 0 00-1 1v6a1 1 0 102 0V8a1 1 0 00-1-1z" clipRule="evenodd" /></svg>
                                                    </button>
                                                </td>
                                            </tr>
                                        ))}
                                    </tbody>
                                </table>
                            </div>
                        </motion.div>
                    ))}

                    {/* Cashout Table */}
                    {incomeSubTab === 'cashout' && (
                        filteredCashouts.length === 0 ? (
                            <motion.div variants={item} className="card" style={{ textAlign: 'center', padding: '60px 24px' }}>
                                <h3 style={{ fontSize: '1.125rem', fontWeight: 600, marginBottom: '8px' }}>No cashouts yet</h3>
                                <p style={{ color: 'var(--color-text-tertiary)', fontSize: '0.875rem' }}>Click &quot;Cashout&quot; to record one.</p>
                            </motion.div>
                        ) : (
                            <motion.div variants={item} className="card" style={{ overflow: 'hidden', padding: 0 }}>
                                <div style={{ overflowX: 'auto' }}>
                                    <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: '0.8125rem' }}>
                                        <thead>
                                            <tr style={{ borderBottom: '1px solid var(--color-border-light)' }}>
                                                <th style={{ padding: '10px 16px', textAlign: 'left', fontWeight: 600, color: 'var(--color-text-tertiary)', fontSize: '0.75rem', textTransform: 'uppercase' }}>Date</th>
                                                <th style={{ padding: '10px 16px', textAlign: 'left', fontWeight: 600, color: 'var(--color-text-tertiary)', fontSize: '0.75rem', textTransform: 'uppercase' }}>Account</th>
                                                <th style={{ padding: '10px 16px', textAlign: 'left', fontWeight: 600, color: 'var(--color-text-tertiary)', fontSize: '0.75rem', textTransform: 'uppercase' }}>Destination</th>
                                                <th style={{ padding: '10px 16px', textAlign: 'left', fontWeight: 600, color: 'var(--color-text-tertiary)', fontSize: '0.75rem', textTransform: 'uppercase' }}>Category</th>
                                                <th style={{ padding: '10px 16px', textAlign: 'left', fontWeight: 600, color: 'var(--color-text-tertiary)', fontSize: '0.75rem', textTransform: 'uppercase' }}>By</th>
                                                <th style={{ padding: '10px 16px', textAlign: 'right', fontWeight: 600, color: 'var(--color-text-tertiary)', fontSize: '0.75rem', textTransform: 'uppercase' }}>Amount</th>
                                                <th style={{ padding: '10px 16px', textAlign: 'right', fontWeight: 600, color: 'var(--color-text-tertiary)', fontSize: '0.75rem', textTransform: 'uppercase' }}>Actions</th>
                                            </tr>
                                        </thead>
                                        <tbody>
                                            {filteredCashouts.map((c, idx) => (
                                                <tr key={c.id} style={{ borderBottom: idx < filteredCashouts.length - 1 ? '1px solid var(--color-border-light)' : 'none' }}>
                                                    <td style={{ padding: '10px 16px', color: 'var(--color-text-secondary)' }}>{new Date(c.date + 'T00:00:00').toLocaleDateString('en-US', { month: 'short', day: 'numeric' })}</td>
                                                    <td style={{ padding: '10px 16px', color: colorForGateway(c.account) }}>{c.account}</td>
                                                    <td style={{ padding: '10px 16px', color: colorForGateway(c.destination) }}>{c.destination}</td>
                                                    <td style={{ padding: '10px 16px', color: 'var(--color-text-tertiary)' }}>{c.category || '-'}</td>
                                                    <td style={{ padding: '10px 16px' }}>
                                                        {c.creator?.name ? (
                                                            <span style={{ padding: '2px 8px', borderRadius: '6px', fontSize: '0.6875rem', fontWeight: 500, background: `${userColorMap[c.creator.name] || '#64748B'}1A`, color: userColorMap[c.creator.name] || '#64748B' }}>
                                                                {c.creator.name}
                                                            </span>
                                                        ) : <span style={{ color: 'var(--color-text-tertiary)' }}>-</span>}
                                                    </td>
                                                    <td style={{ padding: '10px 16px', textAlign: 'right', fontWeight: 600, color: '#F59E0B', fontFamily: 'monospace' }}>৳{Number(c.amount).toLocaleString()}</td>
                                                    <td style={{ padding: '10px 16px', textAlign: 'right' }}>
                                                        <button className="btn btn-ghost btn-sm" onClick={() => handleCashoutDelete(c.id)} style={{ padding: '4px', color: '#DC2626' }}>
                                                            <svg width="14" height="14" viewBox="0 0 20 20" fill="currentColor"><path fillRule="evenodd" d="M9 2a1 1 0 00-.894.553L7.382 4H4a1 1 0 000 2v10a2 2 0 002 2h8a2 2 0 002-2V6a1 1 0 100-2h-3.382l-.724-1.447A1 1 0 0011 2H9zM7 8a1 1 0 012 0v6a1 1 0 11-2 0V8zm5-1a1 1 0 00-1 1v6a1 1 0 102 0V8a1 1 0 00-1-1z" clipRule="evenodd" /></svg>
                                                        </button>
                                                    </td>
                                                </tr>
                                            ))}
                                        </tbody>
                                    </table>
                                </div>
                            </motion.div>
                        )
                    )}

                    {/* Transaction Table */}
                    {incomeSubTab === 'transaction' && (
                        filteredTransactions.length === 0 ? (
                            <motion.div variants={item} className="card" style={{ textAlign: 'center', padding: '60px 24px' }}>
                                <h3 style={{ fontSize: '1.125rem', fontWeight: 600, marginBottom: '8px' }}>No transactions yet</h3>
                                <p style={{ color: 'var(--color-text-tertiary)', fontSize: '0.875rem' }}>Click &quot;Transaction&quot; to record one.</p>
                            </motion.div>
                        ) : (
                            <motion.div variants={item} className="card" style={{ overflow: 'hidden', padding: 0 }}>
                                <div style={{ overflowX: 'auto' }}>
                                    <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: '0.8125rem' }}>
                                        <thead>
                                            <tr style={{ borderBottom: '1px solid var(--color-border-light)' }}>
                                                <th style={{ padding: '10px 16px', textAlign: 'left', fontWeight: 600, color: 'var(--color-text-tertiary)', fontSize: '0.75rem', textTransform: 'uppercase' }}>Date</th>
                                                <th style={{ padding: '10px 16px', textAlign: 'left', fontWeight: 600, color: 'var(--color-text-tertiary)', fontSize: '0.75rem', textTransform: 'uppercase' }}>From</th>
                                                <th style={{ padding: '10px 16px', textAlign: 'left', fontWeight: 600, color: 'var(--color-text-tertiary)', fontSize: '0.75rem', textTransform: 'uppercase' }}>To</th>
                                                <th style={{ padding: '10px 16px', textAlign: 'left', fontWeight: 600, color: 'var(--color-text-tertiary)', fontSize: '0.75rem', textTransform: 'uppercase' }}>Note</th>
                                                <th style={{ padding: '10px 16px', textAlign: 'left', fontWeight: 600, color: 'var(--color-text-tertiary)', fontSize: '0.75rem', textTransform: 'uppercase' }}>By</th>
                                                <th style={{ padding: '10px 16px', textAlign: 'right', fontWeight: 600, color: 'var(--color-text-tertiary)', fontSize: '0.75rem', textTransform: 'uppercase' }}>Amount</th>
                                                <th style={{ padding: '10px 16px', textAlign: 'right', fontWeight: 600, color: 'var(--color-text-tertiary)', fontSize: '0.75rem', textTransform: 'uppercase' }}>Actions</th>
                                            </tr>
                                        </thead>
                                        <tbody>
                                            {filteredTransactions.map((t, idx) => (
                                                <tr key={t.id} style={{ borderBottom: idx < filteredTransactions.length - 1 ? '1px solid var(--color-border-light)' : 'none' }}>
                                                    <td style={{ padding: '10px 16px', color: 'var(--color-text-secondary)' }}>{new Date(t.date + 'T00:00:00').toLocaleDateString('en-US', { month: 'short', day: 'numeric' })}</td>
                                                    <td style={{ padding: '10px 16px', color: colorForGateway(t.from_account) }}>{t.from_account}</td>
                                                    <td style={{ padding: '10px 16px', color: colorForGateway(t.to_account) }}>{t.to_account}</td>
                                                    <td style={{ padding: '10px 16px', color: 'var(--color-text-tertiary)' }}>{t.note || '-'}</td>
                                                    <td style={{ padding: '10px 16px' }}>
                                                        {t.creator?.name ? (
                                                            <span style={{ padding: '2px 8px', borderRadius: '6px', fontSize: '0.6875rem', fontWeight: 500, background: `${userColorMap[t.creator.name] || '#64748B'}1A`, color: userColorMap[t.creator.name] || '#64748B' }}>
                                                                {t.creator.name}
                                                            </span>
                                                        ) : <span style={{ color: 'var(--color-text-tertiary)' }}>-</span>}
                                                    </td>
                                                    <td style={{ padding: '10px 16px', textAlign: 'right', fontWeight: 600, color: '#6366F1', fontFamily: 'monospace' }}>৳{Number(t.amount).toLocaleString()}</td>
                                                    <td style={{ padding: '10px 16px', textAlign: 'right' }}>
                                                        <button className="btn btn-ghost btn-sm" onClick={() => handleTransactionDelete(t.id)} style={{ padding: '4px', color: '#DC2626' }}>
                                                            <svg width="14" height="14" viewBox="0 0 20 20" fill="currentColor"><path fillRule="evenodd" d="M9 2a1 1 0 00-.894.553L7.382 4H4a1 1 0 000 2v10a2 2 0 002 2h8a2 2 0 002-2V6a1 1 0 100-2h-3.382l-.724-1.447A1 1 0 0011 2H9zM7 8a1 1 0 012 0v6a1 1 0 11-2 0V8zm5-1a1 1 0 00-1 1v6a1 1 0 102 0V8a1 1 0 00-1-1z" clipRule="evenodd" /></svg>
                                                        </button>
                                                    </td>
                                                </tr>
                                            ))}
                                        </tbody>
                                    </table>
                                </div>
                            </motion.div>
                        )
                    )}

                </>
            )}

            {/* Add Income Modal — page-level (not nested in either tab's fragment) since it's
                triggered from the "Add Income" button on both the Overview sub-tab and the
                Income tab, sharing the one showIncomeModal/incomeForm state either way. */}
            <AnimatePresence>
                {showIncomeModal && (
                    <motion.div className="modal-overlay" initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }} onClick={() => setShowIncomeModal(false)}>
                        <motion.div className="modal" initial={{ opacity: 0, scale: 0.95, y: 20 }} animate={{ opacity: 1, scale: 1, y: 0 }} exit={{ opacity: 0, scale: 0.95, y: 20 }}
                            onClick={e => e.stopPropagation()} style={{ maxWidth: '480px', width: '100%' }}>
                            <div className="modal-header">
                                <h2 className="modal-title" style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
                                    <svg width="20" height="20" viewBox="0 0 20 20" fill="#10B981"><path fillRule="evenodd" d="M10 18a8 8 0 100-16 8 8 0 000 16zm1-11a1 1 0 10-2 0v2H7a1 1 0 100 2h2v2a1 1 0 102 0v-2h2a1 1 0 100-2h-2V7z" clipRule="evenodd" /></svg>
                                    Add Income
                                </h2>
                                <button className="btn btn-ghost btn-sm" onClick={() => setShowIncomeModal(false)}>
                                    <svg width="20" height="20" viewBox="0 0 20 20" fill="currentColor"><path fillRule="evenodd" d="M4.293 4.293a1 1 0 011.414 0L10 8.586l4.293-4.293a1 1 0 111.414 1.414L11.414 10l4.293 4.293a1 1 0 01-1.414 1.414L10 11.414l-4.293 4.293a1 1 0 01-1.414-1.414L8.586 10 4.293 5.707a1 1 0 010-1.414z" clipRule="evenodd" /></svg>
                                </button>
                            </div>
                            <div className="modal-body" style={{ display: 'flex', flexDirection: 'column', gap: '14px' }}>
                                <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '12px' }}>
                                    <div className="form-group">
                                        <label className="form-label">Date *</label>
                                        <ModernDatePicker value={incomeForm.date} onChange={val => setIncomeForm({ ...incomeForm, date: val })} />
                                    </div>
                                    <div className="form-group">
                                        <label className="form-label">Amount (৳) *</label>
                                        <input className="form-input" type="number" value={incomeForm.amount} onChange={e => setIncomeForm({ ...incomeForm, amount: e.target.value })} placeholder="Enter amount" />
                                    </div>
                                </div>
                                <div className="form-group">
                                    <label className="form-label">Description *</label>
                                    <input className="form-input" value={incomeForm.description} onChange={e => setIncomeForm({ ...incomeForm, description: e.target.value })} placeholder="Income source description..." />
                                </div>
                                <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '12px' }}>
                                    <div className="form-group">
                                        <label className="form-label">Source</label>
                                        <input className="form-input" value={incomeForm.source} onChange={e => setIncomeForm({ ...incomeForm, source: e.target.value })} placeholder="e.g. Sales, Investment" />
                                    </div>
                                    <div className="form-group">
                                        <label className="form-label">Fund (Deposit To)</label>
                                        <select className="form-input" value={incomeForm.fund_id} onChange={e => setIncomeForm({ ...incomeForm, fund_id: e.target.value })}>
                                            <option value="">Select Fund...</option>
                                            {funds.map(f => <option key={f.id} value={f.id}>{f.name}</option>)}
                                        </select>
                                    </div>
                                </div>
                                <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '12px' }}>
                                    <div className="form-group">
                                        <label className="form-label">Invoice ID / Transaction ID</label>
                                        <input className="form-input" value={incomeForm.invoice_id} onChange={e => setIncomeForm({ ...incomeForm, invoice_id: e.target.value })} placeholder="Enter invoice ID" />
                                    </div>
                                </div>
                                <div className="form-group">
                                    <label className="form-label">Business / Page</label>
                                    <select className="form-input" value={incomeForm.business_name} onChange={e => setIncomeForm({ ...incomeForm, business_name: e.target.value })}>
                                        <option value="">Select business</option>
                                        <option value="OBM BN">OBM BN</option><option value="OBM EN">OBM EN</option><option value="Adishad">Adishad</option><option value="PGM">PGM</option><option value="Premium Shukti">Premium Shukti</option><option value="Premium Achar">Premium Achar</option>
                                    </select>
                                </div>
                                <div className="form-group">
                                    <label className="form-label">Note</label>
                                    <input className="form-input" value={incomeForm.note} onChange={e => setIncomeForm({ ...incomeForm, note: e.target.value })} placeholder="Additional notes..." />
                                </div>
                            </div>
                            <div className="modal-footer">
                                <button className="btn btn-secondary btn-sm" onClick={() => setShowIncomeModal(false)}>Cancel</button>
                                <button className="btn btn-sm" style={{ background: '#10B981', color: '#fff', border: 'none' }} onClick={handleIncomeSave} disabled={incomeSaving || !incomeForm.amount || !incomeForm.description.trim()}>
                                    {incomeSaving ? 'Saving...' : 'Add Income'}
                                </button>
                            </div>
                        </motion.div>
                    </motion.div>
                )}
            </AnimatePresence>

            {/* Cashout Modal — withdraws from the chosen Account into the acting admin's own
                "Allocated Fund" (set on their Members → Edit → Profile, Super Admin only). */}
            <AnimatePresence>
                {showCashoutModal && (
                    <motion.div className="modal-overlay" initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }} onClick={() => setShowCashoutModal(false)}>
                        <motion.div className="modal" initial={{ opacity: 0, scale: 0.95, y: 20 }} animate={{ opacity: 1, scale: 1, y: 0 }} exit={{ opacity: 0, scale: 0.95, y: 20 }}
                            onClick={e => e.stopPropagation()} style={{ maxWidth: '440px', width: '100%' }}>
                            <div className="modal-header">
                                <h2 className="modal-title" style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
                                    <svg width="20" height="20" viewBox="0 0 20 20" fill="#F59E0B"><path fillRule="evenodd" d="M4 4a2 2 0 00-2 2v1h16V6a2 2 0 00-2-2H4z" /><path fillRule="evenodd" d="M18 9H2v5a2 2 0 002 2h12a2 2 0 002-2V9zM4 13a1 1 0 011-1h3a1 1 0 110 2H5a1 1 0 01-1-1z" clipRule="evenodd" /></svg>
                                    Cashout
                                </h2>
                                <button className="btn btn-ghost btn-sm" onClick={() => setShowCashoutModal(false)}>
                                    <svg width="20" height="20" viewBox="0 0 20 20" fill="currentColor"><path fillRule="evenodd" d="M4.293 4.293a1 1 0 011.414 0L10 8.586l4.293-4.293a1 1 0 111.414 1.414L11.414 10l4.293 4.293a1 1 0 01-1.414 1.414L10 11.414l-4.293 4.293a1 1 0 01-1.414-1.414L8.586 10 4.293 5.707a1 1 0 010-1.414z" clipRule="evenodd" /></svg>
                                </button>
                            </div>
                            <div className="modal-body" style={{ display: 'flex', flexDirection: 'column', gap: '14px' }}>
                                <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '12px' }}>
                                    <div className="form-group">
                                        <label className="form-label">Date *</label>
                                        <ModernDatePicker value={cashoutForm.date} onChange={val => setCashoutForm({ ...cashoutForm, date: val })} />
                                    </div>
                                    <div className="form-group">
                                        <label className="form-label">Amount (৳) *</label>
                                        <input className="form-input" type="number" value={cashoutForm.amount} onChange={e => setCashoutForm({ ...cashoutForm, amount: e.target.value })} placeholder="Enter amount" />
                                    </div>
                                </div>
                                <div className="form-group">
                                    <label className="form-label">Account *</label>
                                    <select className="form-input" value={cashoutForm.account} onChange={e => setCashoutForm({ ...cashoutForm, account: e.target.value })}>
                                        <option value="">Select account...</option>
                                        {accountOptions.map(a => <option key={a} value={a}>{a}</option>)}
                                    </select>
                                </div>
                                <div className="form-group">
                                    <label className="form-label">Category</label>
                                    <select className="form-input" value={cashoutForm.category} onChange={e => setCashoutForm({ ...cashoutForm, category: e.target.value })}>
                                        <option value="">Select category...</option>
                                        {cashoutCategories.map(c => <option key={c} value={c}>{c}</option>)}
                                    </select>
                                </div>
                                <div className="form-group">
                                    <label className="form-label">Note</label>
                                    <input className="form-input" value={cashoutForm.note} onChange={e => setCashoutForm({ ...cashoutForm, note: e.target.value })} placeholder="Additional notes..." />
                                </div>
                                <p style={{ fontSize: '0.75rem', color: 'var(--color-text-tertiary)', lineHeight: 1.5 }}>
                                    This moves the amount out of the selected Account and into your own Allocated Fund. If you don&apos;t have one set, ask a Super Admin to set it in Members → Edit → Profile.
                                </p>
                            </div>
                            <div className="modal-footer">
                                <button className="btn btn-secondary btn-sm" onClick={() => setShowCashoutModal(false)}>Cancel</button>
                                <button className="btn btn-sm" style={{ background: '#F59E0B', color: '#fff', border: 'none' }} onClick={handleCashoutSave} disabled={cashoutSaving || !cashoutForm.amount || !cashoutForm.account}>
                                    {cashoutSaving ? 'Saving...' : 'Cashout'}
                                </button>
                            </div>
                        </motion.div>
                    </motion.div>
                )}
            </AnimatePresence>

            {/* Transaction Modal — moves balance from one Account to another. */}
            <AnimatePresence>
                {showTransactionModal && (
                    <motion.div className="modal-overlay" initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }} onClick={() => setShowTransactionModal(false)}>
                        <motion.div className="modal" initial={{ opacity: 0, scale: 0.95, y: 20 }} animate={{ opacity: 1, scale: 1, y: 0 }} exit={{ opacity: 0, scale: 0.95, y: 20 }}
                            onClick={e => e.stopPropagation()} style={{ maxWidth: '440px', width: '100%' }}>
                            <div className="modal-header">
                                <h2 className="modal-title" style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
                                    <svg width="20" height="20" viewBox="0 0 20 20" fill="#6366F1"><path fillRule="evenodd" d="M12.293 2.293a1 1 0 011.414 0l3 3a1 1 0 010 1.414l-3 3a1 1 0 01-1.414-1.414L13.586 7H3a1 1 0 010-2h10.586l-1.293-1.293a1 1 0 010-1.414zM7.707 10.293a1 1 0 010 1.414L6.414 13H17a1 1 0 110 2H6.414l1.293 1.293a1 1 0 01-1.414 1.414l-3-3a1 1 0 010-1.414l3-3a1 1 0 011.414 0z" clipRule="evenodd" /></svg>
                                    Transaction
                                </h2>
                                <button className="btn btn-ghost btn-sm" onClick={() => setShowTransactionModal(false)}>
                                    <svg width="20" height="20" viewBox="0 0 20 20" fill="currentColor"><path fillRule="evenodd" d="M4.293 4.293a1 1 0 011.414 0L10 8.586l4.293-4.293a1 1 0 111.414 1.414L11.414 10l4.293 4.293a1 1 0 01-1.414 1.414L10 11.414l-4.293 4.293a1 1 0 01-1.414-1.414L8.586 10 4.293 5.707a1 1 0 010-1.414z" clipRule="evenodd" /></svg>
                                </button>
                            </div>
                            <div className="modal-body" style={{ display: 'flex', flexDirection: 'column', gap: '14px' }}>
                                <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '12px' }}>
                                    <div className="form-group">
                                        <label className="form-label">Date *</label>
                                        <ModernDatePicker value={transactionForm.date} onChange={val => setTransactionForm({ ...transactionForm, date: val })} />
                                    </div>
                                    <div className="form-group">
                                        <label className="form-label">Amount (৳) *</label>
                                        <input className="form-input" type="number" value={transactionForm.amount} onChange={e => setTransactionForm({ ...transactionForm, amount: e.target.value })} placeholder="Enter amount" />
                                    </div>
                                </div>
                                <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '12px' }}>
                                    <div className="form-group">
                                        <label className="form-label">From *</label>
                                        <select className="form-input" value={transactionForm.from_account} onChange={e => setTransactionForm({ ...transactionForm, from_account: e.target.value })}>
                                            <option value="">Select account...</option>
                                            {accountOptions.map(a => <option key={a} value={a}>{a}</option>)}
                                        </select>
                                    </div>
                                    <div className="form-group">
                                        <label className="form-label">To *</label>
                                        <select className="form-input" value={transactionForm.to_account} onChange={e => setTransactionForm({ ...transactionForm, to_account: e.target.value })}>
                                            <option value="">Select account...</option>
                                            {accountOptions.map(a => <option key={a} value={a}>{a}</option>)}
                                        </select>
                                    </div>
                                </div>
                                <div className="form-group">
                                    <label className="form-label">Note</label>
                                    <input className="form-input" value={transactionForm.note} onChange={e => setTransactionForm({ ...transactionForm, note: e.target.value })} placeholder="Additional notes..." />
                                </div>
                            </div>
                            <div className="modal-footer">
                                <button className="btn btn-secondary btn-sm" onClick={() => setShowTransactionModal(false)}>Cancel</button>
                                <button className="btn btn-sm" style={{ background: '#6366F1', color: '#fff', border: 'none' }} onClick={handleTransactionSave} disabled={transactionSaving || !transactionForm.amount || !transactionForm.from_account || !transactionForm.to_account}>
                                    {transactionSaving ? 'Saving...' : 'Transfer'}
                                </button>
                            </div>
                        </motion.div>
                    </motion.div>
                )}
            </AnimatePresence>

            {activeTab === 'funds' && (
                <FundsManager />
            )}
        </motion.div>
    )
}
