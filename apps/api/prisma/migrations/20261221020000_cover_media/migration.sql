-- AlterTable
ALTER TABLE "Track" ADD COLUMN     "coverMediaObjectId" TEXT;

-- CreateIndex
CREATE INDEX "Track_coverMediaObjectId_idx" ON "Track"("coverMediaObjectId");

-- AddForeignKey
ALTER TABLE "Track" ADD CONSTRAINT "Track_coverMediaObjectId_fkey" FOREIGN KEY ("coverMediaObjectId") REFERENCES "MediaObject"("id") ON DELETE SET NULL ON UPDATE CASCADE;

