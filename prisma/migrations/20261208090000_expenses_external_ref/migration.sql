-- Links an expense to a record in another system, so it's posted once and kept in sync.
-- B2B vendor purchase orders (OBM sourcing app) use 'b2b:<invoice id>'.
ALTER TABLE "expenses" ADD COLUMN IF NOT EXISTS "external_ref" TEXT;
CREATE UNIQUE INDEX IF NOT EXISTS "expenses_external_ref_key" ON "expenses"("external_ref");
