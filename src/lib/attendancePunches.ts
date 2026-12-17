// Turns one employee's device punches for one day into an attendance result. Pure rules: no database,
// no imports, nothing is written. Used by the read-only preview (Attendance → Device Punches).
//
// Every shift starts and ends on the same calendar day (Bangladesh time), and each employee has their
// own duty times. Duty times only decide Present or Late: the first punch is always the check-in and any
// later punch the check-out, whatever the schedule. Without a duty start the day counts as Present.

/** Same 15-minute grace as web clock-in (src/app/api/attendance/me/route.ts). */
export const LATE_GRACE_SECONDS = 15 * 60
/** Any punch after the check-in counts as the check-out (no minimum gap). */
export const MIN_CHECKOUT_GAP_SECONDS = 1
/** Older punches need a person to look at them. */
export const MAX_AGE_DAYS = 3

export type PunchAction = 'create' | 'update' | 'skip' | 'review'

export interface DayInput {
    /** YYYY-MM-DD, Bangladesh time. */
    date: string
    today: string
    /** HH:MM:SS on `date`, any order, repeats allowed. */
    punches: string[]
    /** The same person punched shortly after midnight on the following day. */
    punchedAfterMidnightNextDay: boolean
    /** Null when the device user is not linked to an employee. */
    employee: {
        is_active: boolean; joining_date: string | null; termination_date: string | null
        duty_start: string | null; duty_end: string | null
    } | null
    /** A person deleted this day's record; only punches after that are given (the first one is the check-in). */
    restarted?: boolean
    approvedLeave: boolean
    /** This month's salary is marked Paid. A partial payment doesn't count: payroll keeps that month open. */
    salaryPaid: boolean
    /** The current row, if any. Times are "YYYY-MM-DD HH:MM:SS". */
    attendance: {
        status: string | null; clock_in: string | null; clock_out: string | null
        /** Has a note, a break or an edit-log entry, so a person has worked on it. */
        touched: boolean
    } | null
}

export interface DayPlan {
    action: PunchAction
    /** What attendance would say. Also given for review rows when it can be worked out. */
    proposed: { status: 'present' | 'late'; clock_in: string; clock_out: string | null } | null
    reasons: string[]
}

const seconds = (t: string) => {
    const [h, m, s = 0] = t.split(':').map(Number)
    return h * 3600 + m * 60 + s
}
const addDays = (date: string, days: number) => new Date(Date.parse(`${date}T00:00:00Z`) + days * 86_400_000).toISOString().slice(0, 10)

/**
 * A punch between midnight and 5 AM can be a forgotten check-out from the day before, so it is never
 * used automatically. Someone whose duty starts early may punch from 2 hours before it.
 */
export function isAfterMidnight(time: string, dutyStart: string | null) {
    const limit = dutyStart ? Math.min(5 * 3600, seconds(dutyStart) - 2 * 3600) : 5 * 3600
    return seconds(time) < limit
}

export function planDay(day: DayInput): DayPlan {
    const { employee, attendance, date, today } = day
    const review: string[] = []
    if (!employee) return { action: 'review', proposed: null, reasons: ['Device user is not linked to an employee'] }

    if (employee.joining_date && date < employee.joining_date) review.push('Before the joining date')
    if (employee.termination_date ? date > employee.termination_date : !employee.is_active) review.push('Employee is no longer active')

    const { duty_start: start, duty_end: end } = employee
    // Only a note: check-in and check-out never depend on the duty times.
    const scheduleNotes: string[] = []
    if (!start) scheduleNotes.push('No duty start is set: counted as present')
    else if (!end || seconds(end) <= seconds(start)) scheduleNotes.push('Duty end is not after duty start: check the schedule')

    const all = [...new Set(day.punches)].sort()
    const usable = all.filter(t => !isAfterMidnight(t, start))
    if (usable.length < all.length) review.push('Punch after midnight: it may be a check-out from the day before')
    if (day.punchedAfterMidnightNextDay) review.push('Punched after midnight the next day: the check-out here may be incomplete')

    let proposed: DayPlan['proposed'] = null
    if (usable.length > 0) {
        const first = usable[0], last = usable[usable.length - 1]
        proposed = {
            status: start && seconds(first) - seconds(start) > LATE_GRACE_SECONDS ? 'late' : 'present',
            clock_in: first,
            clock_out: seconds(last) - seconds(first) >= MIN_CHECKOUT_GAP_SECONDS ? last : null,
        }
    }

    const notes = [...(proposed && !proposed.clock_out
        ? [date < today ? 'No check-out: someone must enter it' : 'Check-in only so far'] : []), ...scheduleNotes]

    // Nothing to do when attendance already says the same. Manual edits have no seconds, so compare minutes.
    const minute = (t: string | null) => (t ? `${date} ${t}`.slice(0, 16) : null)
    if (proposed && attendance?.clock_in && attendance.status === proposed.status
        && attendance.clock_in.slice(0, 16) === minute(proposed.clock_in)
        && (attendance.clock_out?.slice(0, 16) ?? null) === minute(proposed.clock_out)) {
        return { action: 'skip', proposed, reasons: ['Attendance already matches', ...notes] }
    }

    if (day.approvedLeave || attendance?.status === 'leave') review.push('On leave that day: the leave is kept')
    else if (attendance) {
        if (attendance.clock_in || attendance.clock_out) review.push('Attendance was already entered and is different: it is kept')
        else if (attendance.status !== 'absent' || attendance.touched) review.push('Attendance was set by a person: it is kept')
    }

    if (date > today) review.push('Date is in the future: check the device clock')
    else if (date.slice(0, 7) !== today.slice(0, 7)) review.push('From an earlier month')
    else if (date < addDays(today, -MAX_AGE_DAYS)) review.push(`More than ${MAX_AGE_DAYS} days old`)
    if (day.salaryPaid) review.push('Salary for this month has already been paid')

    if (review.length > 0 || !proposed) return { action: 'review', proposed, reasons: [...review, ...notes] }
    return attendance
        ? { action: 'update', proposed, reasons: ['Replaces the automatic absent', ...notes] }
        : { action: 'create', proposed, reasons: ['No attendance yet', ...notes] }
}

/** The saved attendance row for that day, as the device writer sees it. Times are HH:MM:SS on that day. */
export interface SavedDay {
    status: string | null
    clock_in: string | null
    clock_out: string | null
    clock_in_source: string | null
    clock_out_source: string | null
    /** An admin changed its times or status (Edit, Clock Out, Leave). Clocking in on the website leaves no entry. */
    edited: boolean
    has_notes: boolean
}

export type DeviceWrite =
    | { kind: 'insert'; status: 'present' | 'late'; clock_in: string; clock_out: string | null }
    | { kind: 'update'; status?: 'present' | 'late'; clock_in?: string; clock_out?: string }

/**
 * What the device saves to attendance for one day. Rules:
 * - No record, or the automatic absent: first punch is the check-in, the last later punch the check-out.
 * - A record the device made: kept up to date as more punches arrive.
 * - Checked in another way (website or an admin): the device only gives the check-out, from a punch after that check-in.
 * - Leave, a record an admin changed, a paid month and anything planDay() sends to review are never written.
 */
export function planDeviceWrite(day: DayInput, saved: SavedDay | null): { write: DeviceWrite | null; reason: string | null } {
    const none = (reason: string | null) => ({ write: null, reason })
    if (saved?.status === 'leave' || (!saved && day.approvedLeave)) return none('On leave that day: the leave is kept')
    // A record an admin changed is kept, except its check-out: still filled in (and moved) by later punches unless a person entered it.
    if (saved?.edited && (!saved.clock_in || (saved.clock_out && saved.clock_out_source !== 'device'))) return none('Changed by an admin: it is kept')

    const fromDevice = saved?.clock_in_source === 'device'
    const otherCheckIn = saved?.clock_in && (!fromDevice || saved.edited) ? saved.clock_in : null
    const plan = planDay({ ...day, attendance: null })
    if (plan.action !== 'create' || !plan.proposed) return none(plan.reasons[0] ?? null)
    const p = plan.proposed

    if (otherCheckIn) {
        if (saved!.clock_out && saved!.clock_out_source !== 'device') return none(null)
        const later = [...new Set(day.punches)].sort().filter(t => !isAfterMidnight(t, day.employee?.duty_start ?? null)
            && seconds(t) - seconds(otherCheckIn) >= MIN_CHECKOUT_GAP_SECONDS)
        const out = later[later.length - 1]
        if (!out || out === saved!.clock_out) return none(null)
        return { write: { kind: 'update', clock_out: out }, reason: null }
    }

    if (!saved) return { write: { kind: 'insert', ...p }, reason: null }
    const automaticAbsent = saved.status === 'absent' && !saved.clock_in && !saved.has_notes
    if (!fromDevice && !automaticAbsent) return none('Attendance was set by a person: it is kept')

    const update: Extract<DeviceWrite, { kind: 'update' }> = { kind: 'update' }
    if (saved.status !== p.status) update.status = p.status
    if (saved.clock_in !== p.clock_in) update.clock_in = p.clock_in
    // A check-out entered by a person stays.
    if (p.clock_out && p.clock_out !== saved.clock_out && (!saved.clock_out || saved.clock_out_source === 'device')) update.clock_out = p.clock_out
    return Object.keys(update).length > 1 ? { write: update, reason: null } : none(null)
}
