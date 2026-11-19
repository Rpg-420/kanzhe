-- Phase 6b — owner for auto-playlist rules.
-- A fresh deploy has no rules, so the NOT NULL column is free. A db-pushed
-- baseline can have rules created before ownership existed: add the column
-- nullable, backfill it with a real user, then enforce NOT NULL. Every step is
-- guarded so the migration is a no-op when re-applied.
ALTER TABLE "PlaylistRule" ADD COLUMN IF NOT EXISTS "ownerId" TEXT;

DO $$
DECLARE
  owner TEXT;
BEGIN
  -- Prefer a superadmin, fall back to any user — the FK must resolve to a real
  -- account; never invent a placeholder id.
  SELECT COALESCE(
    (SELECT "id" FROM "User" WHERE "role" = 'superadmin' ORDER BY "createdAt" LIMIT 1),
    (SELECT "id" FROM "User" ORDER BY "createdAt" LIMIT 1)
  ) INTO owner;

  IF owner IS NOT NULL THEN
    UPDATE "PlaylistRule" SET "ownerId" = owner WHERE "ownerId" IS NULL;
  END IF;

  -- With no user at all there is no owner to assign: a rule without one cannot
  -- generate a playlist (which needs an ownerId), so drop those unusable rows.
  -- On a normal deploy there are zero such rows and this is a no-op.
  DELETE FROM "PlaylistRule" WHERE "ownerId" IS NULL;
END $$;

DO $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = current_schema()
      AND table_name = 'PlaylistRule'
      AND column_name = 'ownerId'
      AND is_nullable = 'YES'
  ) THEN
    ALTER TABLE "PlaylistRule" ALTER COLUMN "ownerId" SET NOT NULL;
  END IF;
END $$;

-- CreateIndex
CREATE INDEX IF NOT EXISTS "PlaylistRule_enabled_schedule_idx" ON "PlaylistRule"("enabled", "schedule");

-- CreateIndex
CREATE INDEX IF NOT EXISTS "PlaylistRule_ownerId_idx" ON "PlaylistRule"("ownerId");

-- AddForeignKey — PostgreSQL has no IF NOT EXISTS for ADD CONSTRAINT
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'PlaylistRule_ownerId_fkey' AND conrelid = '"PlaylistRule"'::regclass
  ) THEN
    ALTER TABLE "PlaylistRule" ADD CONSTRAINT "PlaylistRule_ownerId_fkey"
      FOREIGN KEY ("ownerId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
  END IF;
END $$;
