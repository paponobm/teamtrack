// Turns one employee's device punches for one day into an attendance result. Pure rules: no database,
// no imports, nothing is written. Used by the read-only preview (Attendance → Device Punches).
//
// Every shift starts and ends on the same calendar day (Bangladesh time), and each employee has their
// own duty times. There is no default schedule: without one, the day goes to manual review.

/** Same 15-minute grace as web clock-in (src/app/api/attendance/me/route.ts). */
export const LATE_GRACE_SECONDS = 15 * 60
/** A later punch counts as check-out only after this long; sooner is treated as a repeated scan. */
export const MIN_CHECKOUT_GAP_SECONDS = 30 * 60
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
    /** A person deleted this day's record, so the first punch after that is the check-in, however late it is. */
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
    if (!start || !end) review.push('No duty schedule is set for this employee')
    else if (seconds(end) <= seconds(start)) review.push('Duty end is not after duty start: check the schedule')

    const all = [...new Set(day.punches)].sort()
    const usable = all.filter(t => !isAfterMidnight(t, start))
    if (usable.length < all.length) review.push('Punch after midnight: it may be a check-out from the day before')
    if (day.punchedAfterMidnightNextDay) review.push('Punched after midnight the next day: the check-out here may be incomplete')

    let proposed: DayPlan['proposed'] = null
    if (usable.length > 0 && start && end && seconds(end) > seconds(start)) {
        const first = usable[0], last = usable[usable.length - 1]
        proposed = {
            status: seconds(first) - seconds(start) > LATE_GRACE_SECONDS ? 'late' : 'present',
            clock_in: first,
            clock_out: seconds(last) - seconds(first) >= MIN_CHECKOUT_GAP_SECONDS ? last : null,
        }
        // Nearer to duty end than to duty start: more likely a check-out whose check-in was forgotten.
        if (!day.restarted && seconds(first) - seconds(start) > seconds(end) - seconds(first)) review.push('First punch is closer to duty end: the check-in may be missing')
    }

    const notes = proposed && !proposed.clock_out
        ? [date < today ? 'No check-out: someone must enter it' : 'Check-in only so far'] : []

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
