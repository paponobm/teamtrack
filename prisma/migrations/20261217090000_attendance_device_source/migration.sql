-- Marks attendance times saved from the fingerprint device. Adds two empty columns; no existing row changes.
-- Such times can be changed only by a Super Admin (src/lib/zkteco/applyPunches.ts).
ALTER TABLE "attendance" ADD COLUMN "clock_in_source" TEXT;
ALTER TABLE "attendance" ADD COLUMN "clock_out_source" TEXT;
ALTER TABLE "attendance" ADD CONSTRAINT "attendance_device_source_check"
    CHECK (("clock_in_source" IS NULL OR "clock_in_source" = 'device') AND ("clock_out_source" IS NULL OR "clock_out_source" = 'device'));
