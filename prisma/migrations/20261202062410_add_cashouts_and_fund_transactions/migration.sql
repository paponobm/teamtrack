ALTER TABLE "employees" ADD COLUMN "allocated_fund" TEXT;

CREATE TABLE "cashouts" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "date" DATE NOT NULL DEFAULT CURRENT_DATE,
    "amount" DECIMAL(12,2) NOT NULL,
    "account" TEXT NOT NULL,
    "destination" TEXT NOT NULL,
    "category" TEXT,
    "note" TEXT,
    "created_by" UUID,
    "created_at" TIMESTAMPTZ(6) DEFAULT now(),

    CONSTRAINT "cashouts_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "fund_transactions" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "date" DATE NOT NULL DEFAULT CURRENT_DATE,
    "amount" DECIMAL(12,2) NOT NULL,
    "from_account" TEXT NOT NULL,
    "to_account" TEXT NOT NULL,
    "note" TEXT,
    "created_by" UUID,
    "created_at" TIMESTAMPTZ(6) DEFAULT now(),

    CONSTRAINT "fund_transactions_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "idx_cashouts_created_at" ON "cashouts" ("created_at" DESC);
CREATE INDEX "idx_cashouts_date" ON "cashouts" ("date");
CREATE INDEX "idx_fund_transactions_created_at" ON "fund_transactions" ("created_at" DESC);
CREATE INDEX "idx_fund_transactions_date" ON "fund_transactions" ("date");

ALTER TABLE "cashouts" ADD CONSTRAINT "cashouts_created_by_fkey" FOREIGN KEY ("created_by") REFERENCES "employees"("id") ON DELETE NO ACTION ON UPDATE NO ACTION;
ALTER TABLE "fund_transactions" ADD CONSTRAINT "fund_transactions_created_by_fkey" FOREIGN KEY ("created_by") REFERENCES "employees"("id") ON DELETE NO ACTION ON UPDATE NO ACTION;
