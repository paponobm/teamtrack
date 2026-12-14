-- ZKTeco attendance device (MB10-VL), RAW mode: stores punches only.
-- Adds three new tables. No existing table, column or row is changed.
-- Never stored here: fingerprint/face templates, photos, passwords or card numbers.

-- Devices allowed to send punches. A device is refused until it is added here with is_active = true.
CREATE TABLE "biometric_devices" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "serial_number" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "is_active" BOOLEAN NOT NULL DEFAULT false,
    "attendance_from" DATE,
    "last_seen_at" TIMESTAMPTZ(6),
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT now(),
    CONSTRAINT "biometric_devices_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "biometric_devices_serial_number_key" ON "biometric_devices"("serial_number");

-- Which employee a device user number belongs to. Not read in RAW mode.
CREATE TABLE "biometric_user_map" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "device_id" UUID NOT NULL,
    "device_user_id" TEXT NOT NULL,
    "employee_id" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT now(),
    CONSTRAINT "biometric_user_map_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "biometric_user_map_device_id_fkey" FOREIGN KEY ("device_id")
        REFERENCES "biometric_devices"("id") ON DELETE CASCADE ON UPDATE NO ACTION,
    CONSTRAINT "biometric_user_map_employee_id_fkey" FOREIGN KEY ("employee_id")
        REFERENCES "employees"("id") ON DELETE CASCADE ON UPDATE NO ACTION
);
CREATE UNIQUE INDEX "biometric_user_map_device_id_device_user_id_key" ON "biometric_user_map"("device_id", "device_user_id");
CREATE INDEX "biometric_user_map_employee_id_idx" ON "biometric_user_map"("employee_id");

-- Every punch as received. A line that could not be read is kept with parse_error set, so it
-- can be reviewed without blocking the device's queue. A device with punches can't be deleted.
CREATE TABLE "biometric_punches" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "device_id" UUID NOT NULL,
    "device_user_id" TEXT,
    "punched_at" TIMESTAMPTZ(6),
    "status_code" INTEGER,
    "verify_code" INTEGER,
    "raw_line" TEXT NOT NULL,
    "parse_error" TEXT,
    "error_line_hash" TEXT,
    "state" TEXT NOT NULL DEFAULT 'raw',
    "received_at" TIMESTAMPTZ(6) NOT NULL DEFAULT now(),
    CONSTRAINT "biometric_punches_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "biometric_punches_device_id_fkey" FOREIGN KEY ("device_id")
        REFERENCES "biometric_devices"("id") ON DELETE RESTRICT ON UPDATE NO ACTION,
    CONSTRAINT "biometric_punches_complete_check" CHECK (
        ("parse_error" IS NULL AND "device_user_id" IS NOT NULL AND "punched_at" IS NOT NULL)
        OR ("parse_error" IS NOT NULL AND "error_line_hash" IS NOT NULL)
    )
);
-- Duplicate protection: one for readable punches, one for unreadable lines.
CREATE UNIQUE INDEX "biometric_punches_device_id_device_user_id_punched_at_key" ON "biometric_punches"("device_id", "device_user_id", "punched_at");
CREATE UNIQUE INDEX "biometric_punches_device_id_error_line_hash_key" ON "biometric_punches"("device_id", "error_line_hash");
CREATE INDEX "biometric_punches_punched_at_idx" ON "biometric_punches"("punched_at");
