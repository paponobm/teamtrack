-- When an expense was approved/rejected (shown in Manager Funds → Check each expense).
ALTER TABLE "expenses" ADD COLUMN IF NOT EXISTS "approved_at" TIMESTAMPTZ(6);
