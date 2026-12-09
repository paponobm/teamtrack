-- Manager Funds: the owner can set a fund holder's opening balance for a month by hand
-- (e.g. after counting the cash). Every later month carries on from that figure.
CREATE TABLE IF NOT EXISTS "manager_fund_openings" (
    "employee_id" UUID NOT NULL,
    "month" TEXT NOT NULL,
    "amount" DECIMAL(12,2) NOT NULL,
    "set_by" UUID,
    "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT now(),
    PRIMARY KEY ("employee_id", "month")
);
