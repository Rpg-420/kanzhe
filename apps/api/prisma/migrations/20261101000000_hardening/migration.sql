-- Hardening pass: indexes for the hot read paths and constraints that the
-- application-level races were papering over.

-- "Who liked this track" and duplicate-merge lookups scan by trackId.
CREATE INDEX IF NOT EXISTS "Like_trackId_idx" ON "Like"("trackId");

-- Personal history and Wrapped filter one user's events by date.
CREATE INDEX IF NOT EXISTS "PlayEvent_userId_playedAt_idx" ON "PlayEvent"("userId", "playedAt");

-- API keys can now expire without being revoked.
ALTER TABLE "ApiKey" ADD COLUMN IF NOT EXISTS "expiresAt" TIMESTAMP(3);

-- Late joiners need to know how far into the front track the room is.
ALTER TABLE "RoomQueueItem" ADD COLUMN IF NOT EXISTS "startedAt" TIMESTAMP(3);

-- Exactly one default family profile per account, enforced by the database
-- instead of the lazy-create race in profiles.ts. Existing databases may have
-- accumulated duplicates, so keep the oldest default per account first or the
-- index creation would abort the deploy.
UPDATE "Profile" p
SET "isDefault" = false
WHERE p."isDefault" = true
  AND p."id" <> (
    SELECT d."id"
    FROM "Profile" d
    WHERE d."userId" = p."userId" AND d."isDefault" = true
    ORDER BY d."createdAt" ASC, d."id" ASC
    LIMIT 1
  );

CREATE UNIQUE INDEX IF NOT EXISTS "Profile_one_default_per_user"
  ON "Profile"("userId")
  WHERE "isDefault" = true;
