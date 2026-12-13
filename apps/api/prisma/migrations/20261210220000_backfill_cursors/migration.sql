-- Rotation cursors so the backfill jobs advance instead of re-scanning the newest
-- window on every run (covers, lyrics, warm, artist refresh).
ALTER TABLE "Track" ADD COLUMN "backfillAt" TIMESTAMP(3);
ALTER TABLE "Artist" ADD COLUMN "checkedAt" TIMESTAMP(3);
CREATE INDEX "Track_backfillAt_idx" ON "Track"("backfillAt");
CREATE INDEX "Artist_checkedAt_idx" ON "Artist"("checkedAt");
