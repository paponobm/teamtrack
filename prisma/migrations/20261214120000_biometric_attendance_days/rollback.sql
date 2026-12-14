-- Undoes 20261214120000_biometric_attendance_days. Prisma never runs this file; it is run by hand.
-- Removes only the tracking table. Attendance rows the device wrote are kept, but once this is run
-- TeamTrack no longer knows which rows those were.
BEGIN;
DROP TABLE "biometric_attendance_days";
DELETE FROM "_prisma_migrations" WHERE "migration_name" = '20261214120000_biometric_attendance_days';
COMMIT;
