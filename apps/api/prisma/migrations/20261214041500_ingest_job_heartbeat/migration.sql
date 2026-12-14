-- The sourcer's stale-run watchdog used createdAt, which never moves during a
-- run: a long, alive crawl looked crashed after 15 minutes. The run now
-- heartbeats this column (Prisma @updatedAt), so the watchdog can tell the two
-- apart. Existing rows start from their createdAt; no DB default afterwards,
-- because Prisma writes the value on every update.
ALTER TABLE "IngestJob" ADD COLUMN "updatedAt" TIMESTAMP(3);
UPDATE "IngestJob" SET "updatedAt" = "createdAt";
ALTER TABLE "IngestJob" ALTER COLUMN "updatedAt" SET NOT NULL;
