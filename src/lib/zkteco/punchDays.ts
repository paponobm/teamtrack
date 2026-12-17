import type { PoolClient } from 'pg'
import { isAfterMidnight, planDay } from '@/lib/attendancePunches'

interface PunchDayRow {
    person: string; date: string; times: string[]; devices: string[]; user_id: string; today: string
    employee_id: string | null; name: string | null; code: string | null; is_active: boolean | null
    joining_date: string | null; termination_date: string | null
    duty_start_time: string | null; duty_end_time: string | null
    approved_leave: boolean; salary_paid: boolean
    attendance_id: string | null; status: string | null; clock_in: string | null; clock_out: string | null; touched: boolean
    /** An admin changed this record (Edit, Clock Out, breaks). Clocking in on the website leaves no entry. */
    edited: boolean; has_notes: boolean
    clock_in_source: string | null; clock_out_source: string | null
    restarted: boolean
}

const nextDay = (date: string) => new Date(Date.parse(`${date}T00:00:00Z`) + 86_400_000).toISOString().slice(0, 10)

/**
 * Everything planDay() needs, one row per person per day, for `from` to `to` (YYYY-MM-DD, Bangladesh time). Only reads.
 * Deleting an attendance record starts that day again: punches already received by then are left out, so
 * the next punch is the check-in. It uses received_at because the device clock can be behind the server.
 */
export async function loadPunchDays(client: PoolClient, from: string, to: string) {
    const local = (column: string) => `to_char(${column} AT TIME ZONE 'Asia/Dhaka', 'YYYY-MM-DD HH24:MI:SS')`
    const { rows }: { rows: PunchDayRow[] } = await client.query(
        // One row per person per day. Callers pass one extra day at the end to see punches just after midnight.
        `SELECT x.person, x.date, x.times, x.devices, x.user_id, x.restarted, to_char(now() AT TIME ZONE 'Asia/Dhaka', 'YYYY-MM-DD') AS today,
            e.id AS employee_id, e.name, e.employee_id AS code, e.is_active, e.joining_date, e.termination_date,
            e.duty_start_time, e.duty_end_time,
            EXISTS (SELECT 1 FROM leave_records l WHERE l.employee_id = e.id AND l.leave_date = x.date::date AND l.status = 'approved') AS approved_leave,
            EXISTS (SELECT 1 FROM salary_entries s JOIN salary_sheets h ON h.id = s.salary_sheet_id
                    WHERE s.employee_id = e.id AND h.month = left(x.date, 7) AND s.payment_status = 'Paid') AS salary_paid,
            a.id AS attendance_id, a.status, ${local('a.clock_in')} AS clock_in, ${local('a.clock_out')} AS clock_out,
            (COALESCE(a.notes, '') <> ''
                OR EXISTS (SELECT 1 FROM attendance_breaks b WHERE b.attendance_id = a.id)
                OR EXISTS (SELECT 1 FROM audit_log g WHERE g.module = 'attendance' AND g.target_id = a.id)) AS touched,
            EXISTS (SELECT 1 FROM audit_log g WHERE g.module = 'attendance' AND g.action = 'update' AND g.target_id = a.id) AS edited,
            COALESCE(a.notes, '') <> '' AS has_notes, a.clock_in_source, a.clock_out_source
         FROM (SELECT COALESCE(m.employee_id::text, p.device_id || ':' || p.device_user_id) AS person, m.employee_id,
                    to_char(p.punched_at AT TIME ZONE 'Asia/Dhaka', 'YYYY-MM-DD') AS date, MIN(p.device_user_id) AS user_id,
                    array_agg(to_char(p.punched_at AT TIME ZONE 'Asia/Dhaka', 'HH24:MI:SS') ORDER BY p.punched_at) AS times,
                    array_agg(DISTINCT d.name) AS devices, bool_or(del.deleted_at IS NOT NULL) AS restarted
               FROM biometric_punches p
               JOIN biometric_devices d ON d.id = p.device_id
               LEFT JOIN biometric_user_map m ON m.device_id = p.device_id AND m.device_user_id = p.device_user_id
               LEFT JOIN (SELECT details->>'employee_id' AS employee_id, details->>'date' AS date, MAX(created_at) AS deleted_at
                            FROM audit_log WHERE module = 'attendance' AND action = 'delete' AND details->>'employee_id' IS NOT NULL
                           GROUP BY 1, 2) del
                 ON del.employee_id = m.employee_id::text AND del.date = to_char(p.punched_at AT TIME ZONE 'Asia/Dhaka', 'YYYY-MM-DD')
               WHERE p.parse_error IS NULL
                 AND (del.deleted_at IS NULL OR p.received_at > del.deleted_at)
                 AND p.punched_at >= ($1::date::timestamp AT TIME ZONE 'Asia/Dhaka')
                 AND p.punched_at < (($2::date + interval '1 day') AT TIME ZONE 'Asia/Dhaka')
               GROUP BY 1, 2, 3) x
         LEFT JOIN employees e ON e.id = x.employee_id
         LEFT JOIN attendance a ON a.employee_id = e.id AND a.date = x.date::date
         ORDER BY x.date DESC, e.name NULLS FIRST, x.person`, [from, to]
    )

    const afterMidnight = new Set(rows.filter(r => r.times.some((t: string) => isAfterMidnight(t, r.duty_start_time))).map(r => `${r.person}|${r.date}`))

    return rows.map(r => ({
        ...r,
        input: {
            date: r.date,
            today: r.today,
            punches: r.times,
            punchedAfterMidnightNextDay: afterMidnight.has(`${r.person}|${nextDay(r.date)}`),
            employee: r.employee_id ? {
                is_active: r.is_active !== false, joining_date: r.joining_date, termination_date: r.termination_date,
                duty_start: r.duty_start_time, duty_end: r.duty_end_time,
            } : null,
            restarted: r.restarted,
            approvedLeave: r.approved_leave,
            salaryPaid: r.salary_paid,
            attendance: r.attendance_id ? { status: r.status, clock_in: r.clock_in, clock_out: r.clock_out, touched: r.touched } : null,
        } satisfies Parameters<typeof planDay>[0],
        saved: r.attendance_id ? {
            status: r.status,
            clock_in: r.clock_in?.startsWith(r.date) ? r.clock_in.slice(11, 19) : null,
            clock_out: r.clock_out?.startsWith(r.date) ? r.clock_out.slice(11, 19) : null,
            clock_in_source: r.clock_in_source, clock_out_source: r.clock_out_source,
            edited: r.edited, has_notes: r.has_notes,
        } : null,
    }))
}
