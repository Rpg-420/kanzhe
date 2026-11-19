-- Phase 6 — timed comments + auto-playlist rules. All objects are guarded so
-- re-applying over a db-pushed schema does nothing.

-- CreateTable
CREATE TABLE IF NOT EXISTS "TrackComment" (
    "id" TEXT NOT NULL,
    "trackId" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "atSeconds" INTEGER NOT NULL,
    "body" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "TrackComment_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE IF NOT EXISTS "PlaylistRule" (
    "id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "rule" JSONB NOT NULL,
    "schedule" TEXT NOT NULL DEFAULT 'daily',
    "enabled" BOOLEAN NOT NULL DEFAULT true,
    "lastRunAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "PlaylistRule_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX IF NOT EXISTS "TrackComment_trackId_atSeconds_idx" ON "TrackComment"("trackId", "atSeconds");

-- CreateIndex
CREATE INDEX IF NOT EXISTS "TrackComment_userId_createdAt_idx" ON "TrackComment"("userId", "createdAt");

-- CreateIndex
CREATE UNIQUE INDEX IF NOT EXISTS "PlaylistRule_name_key" ON "PlaylistRule"("name");

-- AddForeignKey — PostgreSQL has no IF NOT EXISTS for ADD CONSTRAINT
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'TrackComment_trackId_fkey' AND conrelid = '"TrackComment"'::regclass
  ) THEN
    ALTER TABLE "TrackComment" ADD CONSTRAINT "TrackComment_trackId_fkey"
      FOREIGN KEY ("trackId") REFERENCES "Track"("id") ON DELETE CASCADE ON UPDATE CASCADE;
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'TrackComment_userId_fkey' AND conrelid = '"TrackComment"'::regclass
  ) THEN
    ALTER TABLE "TrackComment" ADD CONSTRAINT "TrackComment_userId_fkey"
      FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
  END IF;
END $$;
