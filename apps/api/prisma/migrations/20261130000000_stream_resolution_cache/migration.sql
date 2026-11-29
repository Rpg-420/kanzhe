-- Stream resolution cache: one row per lower-cased query, so a restart (or a
-- second replica) does not pay the 3-8s yt-dlp resolve again. Written with
-- IF NOT EXISTS and a matching ROLLBACK so it is safe to re-run on a database
-- that was migrated by hand (the repo's convention for new tables).
CREATE TABLE IF NOT EXISTS "StreamResolution" (
    "query" TEXT NOT NULL,
    "streamUrl" TEXT NOT NULL,
    "source" TEXT NOT NULL,
    "failures" INTEGER NOT NULL DEFAULT 0,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "StreamResolution_pkey" PRIMARY KEY ("query")
);

CREATE INDEX IF NOT EXISTS "StreamResolution_expiresAt_idx" ON "StreamResolution"("expiresAt");

-- ROLLBACK
-- DROP INDEX IF EXISTS "StreamResolution_expiresAt_idx";
-- DROP TABLE IF EXISTS "StreamResolution";
