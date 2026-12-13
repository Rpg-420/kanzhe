-- One rotation cursor per backfill pass. A single shared "backfillAt" column was
-- rewritten by every pass (covers, lyrics, warm), so each run reset the other
-- two passes' position and a large catalogue rotated in circles instead of
-- advancing. Existing values are copied into all three so nothing restarts.
ALTER TABLE "Track" ADD COLUMN "coverCheckedAt" TIMESTAMP(3);
ALTER TABLE "Track" ADD COLUMN "lyricsCheckedAt" TIMESTAMP(3);
ALTER TABLE "Track" ADD COLUMN "warmCheckedAt" TIMESTAMP(3);
UPDATE "Track" SET
  "coverCheckedAt" = "backfillAt",
  "lyricsCheckedAt" = "backfillAt",
  "warmCheckedAt" = "backfillAt";
DROP INDEX "Track_backfillAt_idx";
ALTER TABLE "Track" DROP COLUMN "backfillAt";
CREATE INDEX "Track_coverCheckedAt_idx" ON "Track"("coverCheckedAt");
CREATE INDEX "Track_lyricsCheckedAt_idx" ON "Track"("lyricsCheckedAt");
CREATE INDEX "Track_warmCheckedAt_idx" ON "Track"("warmCheckedAt");
