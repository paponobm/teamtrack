-- Accounts & Transfers: each cash-out / transfer can carry the provider's Trx ID and a fee.
-- The fee is booked as its own paid expense ("Mobile banking fee", paid from the source account);
-- fee_expense_id links to it so deleting the transfer removes the fee expense too.
ALTER TABLE "cashouts" ADD COLUMN IF NOT EXISTS "trx_id" TEXT;
ALTER TABLE "cashouts" ADD COLUMN IF NOT EXISTS "fee" DECIMAL(12,2) NOT NULL DEFAULT 0;
ALTER TABLE "cashouts" ADD COLUMN IF NOT EXISTS "fee_expense_id" UUID;

ALTER TABLE "fund_transactions" ADD COLUMN IF NOT EXISTS "trx_id" TEXT;
ALTER TABLE "fund_transactions" ADD COLUMN IF NOT EXISTS "fee" DECIMAL(12,2) NOT NULL DEFAULT 0;
ALTER TABLE "fund_transactions" ADD COLUMN IF NOT EXISTS "fee_expense_id" UUID;
