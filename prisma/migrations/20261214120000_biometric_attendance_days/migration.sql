-- Remembers what the attendance device last wrote for each employee and day, and from which punches.
-- Adds one new table. No existing table, column or row is changed, and nothing writes to it yet.
--
-- How it is used: if the attendance row no longer matches the written_* values below, or
-- attendance_id has become NULL (the row was deleted), a person changed that day and the device
-- must leave it alone. Each write also gets its own audit_log entry; this table holds the latest.
--
-- An employee or admin named here can't be deleted, so this history can't be erased by accident.
-- TeamTrack only deactivates employees, which still works.
CREATE TABLE "biometric_attendance_days" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "employee_id" UUID NOT NULL,
    "date" DATE NOT NULL,
    "attendance_id" UUID,

    -- 'created' = there was no attendance row; 'updated' = an automatic absent was replaced.
    "action" TEXT NOT NULL,

    -- Exactly what was written to attendance, for comparing later.
    "written_status" TEXT NOT NULL,
    "written_clock_in" TIMESTAMPTZ(6) NOT NULL,
    "written_clock_out" TIMESTAMPTZ(6),

    -- The punches behind it: the two that gave the times, and every punch that was considered.
    "clock_in_punch_id" UUID NOT NULL,
    "clock_out_punch_id" UUID,
    "punch_ids" UUID[] NOT NULL,

    -- Set the first time a manual change is noticed. It stays set, so the day stays protected.
    "manual_change_at" TIMESTAMPTZ(6),

    -- Who pressed Apply; NULL = automatic.
    "applied_by" UUID,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT now(),
    "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT now(),

    CONSTRAINT "biometric_attendance_days_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "biometric_attendance_days_employee_id_fkey" FOREIGN KEY ("employee_id")
        REFERENCES "employees"("id") ON DELETE RESTRICT ON UPDATE NO ACTION,
    CONSTRAINT "biometric_attendance_days_attendance_id_fkey" FOREIGN KEY ("attendance_id")
        REFERENCES "attendance"("id") ON DELETE SET NULL ON UPDATE NO ACTION,
    CONSTRAINT "biometric_attendance_days_clock_in_punch_id_fkey" FOREIGN KEY ("clock_in_punch_id")
        REFERENCES "biometric_punches"("id") ON DELETE RESTRICT ON UPDATE NO ACTION,
    CONSTRAINT "biometric_attendance_days_clock_out_punch_id_fkey" FOREIGN KEY ("clock_out_punch_id")
        REFERENCES "biometric_punches"("id") ON DELETE RESTRICT ON UPDATE NO ACTION,
    CONSTRAINT "biometric_attendance_days_applied_by_fkey" FOREIGN KEY ("applied_by")
        REFERENCES "employees"("id") ON DELETE RESTRICT ON UPDATE NO ACTION,

    CONSTRAINT "biometric_attendance_days_values_check" CHECK (
        "action" IN ('created', 'updated') AND "written_status" IN ('present', 'late')
    ),
    -- Check-in and check-out are on this calendar day in Bangladesh, in the right order.
    CONSTRAINT "biometric_attendance_days_times_check" CHECK (
        ("written_clock_in" AT TIME ZONE 'Asia/Dhaka')::date = "date"
        AND ("written_clock_out" IS NULL OR (
            ("written_clock_out" AT TIME ZONE 'Asia/Dhaka')::date = "date" AND "written_clock_out" > "written_clock_in"
        ))
    ),
    -- A check-out always has its punch (and the other way round), and both are in the list.
    CONSTRAINT "biometric_attendance_days_punches_check" CHECK (
        ("written_clock_out" IS NULL) = ("clock_out_punch_id" IS NULL)
        AND array_position("punch_ids", NULL) IS NULL
        AND "clock_in_punch_id" = ANY ("punch_ids")
        AND ("clock_out_punch_id" IS NULL OR "clock_out_punch_id" = ANY ("punch_ids"))
    )
);

-- One record per employee per day, and one per attendance row.
CREATE UNIQUE INDEX "biometric_attendance_days_employee_id_date_key" ON "biometric_attendance_days"("employee_id", "date");
CREATE UNIQUE INDEX "biometric_attendance_days_attendance_id_key" ON "biometric_attendance_days"("attendance_id");
CREATE INDEX "biometric_attendance_days_date_idx" ON "biometric_attendance_days"("date");
