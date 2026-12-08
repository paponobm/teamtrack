-- Expense cost groups (Settings → Expense Categories). Each group is business, owner/family or
-- salary advance; each expense category (matched by name to expenses.category) belongs to one.
-- Defaults are seeded by the app on first use (src/lib/expenseGroups.ts), not here.
CREATE TABLE IF NOT EXISTS "expense_groups" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "name" TEXT NOT NULL,
    "kind" TEXT NOT NULL DEFAULT 'business',
    "color" TEXT NOT NULL DEFAULT '#64748B',
    "sort_order" INTEGER NOT NULL DEFAULT 0,
    "created_at" TIMESTAMPTZ(6) DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "expense_groups_pkey" PRIMARY KEY ("id")
);

CREATE TABLE IF NOT EXISTS "expense_categories" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "name" TEXT NOT NULL,
    "group_id" UUID,
    "monthly_budget" DECIMAL(12,2),
    "is_active" BOOLEAN NOT NULL DEFAULT true,
    "sort_order" INTEGER NOT NULL DEFAULT 0,
    "created_at" TIMESTAMPTZ(6) DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "expense_categories_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX IF NOT EXISTS "expense_categories_name_key" ON "expense_categories"("name");

ALTER TABLE "expense_categories" ADD CONSTRAINT "expense_categories_group_id_fkey"
    FOREIGN KEY ("group_id") REFERENCES "expense_groups"("id") ON DELETE SET NULL ON UPDATE NO ACTION;
