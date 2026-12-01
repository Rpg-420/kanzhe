-- AlterTable
ALTER TABLE "Track" ADD COLUMN "searchFold" TEXT;

-- CreateIndex
CREATE INDEX "Track_searchFold_idx" ON "Track"("searchFold");
