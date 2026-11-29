-- Audit schema fixes (2026-11-23). Hot-path indexes, Room.updatedAt for the
-- empty-room prune, the missing TelegramLinkToken -> User cascade, and the
-- nullable Approval.approvedBy -> User SetNull relation.
--
-- Every statement is guarded (IF NOT EXISTS / catalog lookups in DO $$ blocks),
-- so deploying over a `prisma db push` baseline is a no-op, matching the
-- phase4-7 convention described in apps/api/scripts/migrate.ts.
--
-- ROLLBACK (Prisma generates no down migration for this): drop the two FK
-- constraints by name ("Approval_approvedBy_fkey", "TelegramLinkToken_userId_fkey"),
-- DROP COLUMN "Room"."updatedAt", and DROP INDEX the six indexes created below.
-- Approval.requestedBy is deliberately not altered here (see its schema comment).

-- Track: featured-first / newest-first primary list ordering, plus the
-- createdAt-only ordering used by incremental sync.
CREATE INDEX IF NOT EXISTS "Track_isFeatured_createdAt_idx" ON "Track"("isFeatured", "createdAt");
CREATE INDEX IF NOT EXISTS "Track_createdAt_idx" ON "Track"("createdAt");

-- Playlist: the public discover feed filters on isPublic.
CREATE INDEX IF NOT EXISTS "Playlist_isPublic_idx" ON "Playlist"("isPublic");

-- Room: last-touch timestamp for the hourly empty-room sweep. The datamodel
-- uses @default(now()) (same as Playlist.updatedAt), so existing rows are
-- backfilled with CURRENT_TIMESTAMP by this default.
ALTER TABLE "Room" ADD COLUMN IF NOT EXISTS "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP;

-- RoomQueueItem: lookup index only, NOT unique. appendRoomQueueItem() computes
-- position from unplayed rows, so a played row can legitimately share a
-- position with a newly appended one (see the model comment in schema.prisma).
CREATE INDEX IF NOT EXISTS "RoomQueueItem_roomId_position_idx" ON "RoomQueueItem"("roomId", "position");

-- TelegramLinkToken: a one-time token must never outlive its account.
-- A db-pushed baseline can hold tokens whose user was deleted before the
-- explicit purge existed; those rows are unusable credentials, so drop them
-- before the FK is created (a no-op on a clean deploy).
DELETE FROM "TelegramLinkToken" t
WHERE NOT EXISTS (SELECT 1 FROM "User" u WHERE u."id" = t."userId");

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'TelegramLinkToken_userId_fkey' AND conrelid = '"TelegramLinkToken"'::regclass
  ) THEN
    ALTER TABLE "TelegramLinkToken" ADD CONSTRAINT "TelegramLinkToken_userId_fkey"
      FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
  END IF;
END $$;

-- Approval.approvedBy is already nullable, so SetNull keeps the audit row when
-- the deciding admin is erased. Stale ids from before this FK existed become
-- NULL — the same meaning SetNull gives them going forward.
UPDATE "Approval" a SET "approvedBy" = NULL
WHERE a."approvedBy" IS NOT NULL
  AND NOT EXISTS (SELECT 1 FROM "User" u WHERE u."id" = a."approvedBy");

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'Approval_approvedBy_fkey' AND conrelid = '"Approval"'::regclass
  ) THEN
    ALTER TABLE "Approval" ADD CONSTRAINT "Approval_approvedBy_fkey"
      FOREIGN KEY ("approvedBy") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;
  END IF;
END $$;

-- NULL-tolerant external ids: make the "non-NULL values are unique" rule
-- explicit with partial indexes. These cannot be expressed in Prisma's schema
-- language (no WHERE on @@unique), which is why they live only here; Prisma's
-- migrate diff ignores partial indexes, so parity stays clean. No existing row
-- can violate them: the pre-existing unique constraints already enforced the
-- same rule for every non-NULL externalId. They do NOT stop duplicate NULLs —
-- that limitation is documented on the fields in schema.prisma.
CREATE UNIQUE INDEX IF NOT EXISTS "PodcastEpisode_showId_externalId_notNull_key"
  ON "PodcastEpisode"("showId", "externalId") WHERE "externalId" IS NOT NULL;

CREATE UNIQUE INDEX IF NOT EXISTS "DownloadTask_source_externalId_notNull_key"
  ON "DownloadTask"("source", "externalId") WHERE "externalId" IS NOT NULL;

-- Deliberately no DDL for the plaintext secret fields: User.totpSecret,
-- LastfmLink.sessionKey and Webhook.secret stay plaintext at rest. Encryption
-- needs application code (another agent's scope); the schema comments flag it
-- honestly instead of pretending to encrypt.
