ALTER TABLE "cashouts" ADD COLUMN "fund_allocation_id" UUID;

ALTER TABLE "cashouts" ADD CONSTRAINT "cashouts_fund_allocation_id_fkey" FOREIGN KEY ("fund_allocation_id") REFERENCES "fund_allocations"("id") ON DELETE SET NULL ON UPDATE NO ACTION;
