-- Manager Funds: the owner's per-expense check (OK / Ask / Reject), separate from payment_status.
ALTER TABLE "expenses" ADD COLUMN IF NOT EXISTS "owner_check" TEXT;
ALTER TABLE "expenses" ADD COLUMN IF NOT EXISTS "owner_check_note" TEXT;
ALTER TABLE "expenses" ADD COLUMN IF NOT EXISTS "owner_checked_at" TIMESTAMPTZ(6);
