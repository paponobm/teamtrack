-- Memories: the app saves a date, several photos/videos and the author. Additive only; existing rows are kept.
ALTER TABLE "memories" ALTER COLUMN "image_url" DROP NOT NULL;
ALTER TABLE "memories" ADD COLUMN "memory_date" DATE NOT NULL DEFAULT CURRENT_DATE;
ALTER TABLE "memories" ADD COLUMN "images" TEXT[] DEFAULT ARRAY[]::TEXT[];
ALTER TABLE "memories" ADD COLUMN "created_by" UUID;

-- Existing memories keep their photo, author and day
UPDATE "memories" SET
    "images" = CASE WHEN "image_url" IS NOT NULL AND "image_url" <> '' THEN ARRAY["image_url"] ELSE ARRAY[]::TEXT[] END,
    "created_by" = "uploaded_by",
    "memory_date" = COALESCE(("created_at" AT TIME ZONE 'Asia/Dhaka')::date, CURRENT_DATE);

ALTER TABLE "memories" ADD CONSTRAINT "memories_created_by_fkey" FOREIGN KEY ("created_by") REFERENCES "employees"("id") ON DELETE SET NULL ON UPDATE NO ACTION;
