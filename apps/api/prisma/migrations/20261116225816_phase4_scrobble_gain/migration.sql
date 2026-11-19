-- Phase 4 — ReplayGain + Last.fm scrobbling.
-- Every statement is guarded: deploying this over a schema that predates the
-- migration but already got these objects from `prisma db push` is a no-op.

-- AlterTable
ALTER TABLE "Track"
  ADD COLUMN IF NOT EXISTS "gainDb" DOUBLE PRECISION,
  ADD COLUMN IF NOT EXISTS "peak" DOUBLE PRECISION;

-- CreateTable
CREATE TABLE IF NOT EXISTS "Scrobble" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "trackId" TEXT NOT NULL,
    "playedAt" TIMESTAMP(3) NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'pending',
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "nextAttemptAt" TIMESTAMP(3),
    "lastError" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "Scrobble_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE IF NOT EXISTS "LastfmLink" (
    "userId" TEXT NOT NULL,
    "username" TEXT NOT NULL,
    "sessionKey" TEXT NOT NULL,
    "enabled" BOOLEAN NOT NULL DEFAULT true,
    "lastError" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "LastfmLink_pkey" PRIMARY KEY ("userId")
);

-- CreateIndex
CREATE INDEX IF NOT EXISTS "Scrobble_status_nextAttemptAt_idx" ON "Scrobble"("status", "nextAttemptAt");

-- CreateIndex
CREATE INDEX IF NOT EXISTS "Scrobble_userId_playedAt_idx" ON "Scrobble"("userId", "playedAt");

-- AddForeignKey — PostgreSQL has no IF NOT EXISTS for ADD CONSTRAINT, so guard
-- with a catalog lookup. Scoped by table so a same-named constraint elsewhere
-- cannot suppress the real one.
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'Scrobble_userId_fkey' AND conrelid = '"Scrobble"'::regclass
  ) THEN
    ALTER TABLE "Scrobble" ADD CONSTRAINT "Scrobble_userId_fkey"
      FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'Scrobble_trackId_fkey' AND conrelid = '"Scrobble"'::regclass
  ) THEN
    ALTER TABLE "Scrobble" ADD CONSTRAINT "Scrobble_trackId_fkey"
      FOREIGN KEY ("trackId") REFERENCES "Track"("id") ON DELETE CASCADE ON UPDATE CASCADE;
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'LastfmLink_userId_fkey' AND conrelid = '"LastfmLink"'::regclass
  ) THEN
    ALTER TABLE "LastfmLink" ADD CONSTRAINT "LastfmLink_userId_fkey"
      FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
  END IF;
END $$;
