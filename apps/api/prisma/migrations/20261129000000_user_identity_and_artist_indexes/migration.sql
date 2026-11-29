-- User identity columns + Track artist indexes (2026-11-29).
--
-- schema.prisma gained three optional identity columns on User (the `username`
-- handle used by username-or-email login, and the `googleId` / `telegramId`
-- provider links) plus the two artist-ordering indexes on Track. None of them
-- had a migration, so `prisma migrate deploy` left a database that Prisma still
-- selects from: register, login-by-username and both OAuth links died with
-- P2022 (Prisma sends the column list for every default select) and every
-- artist page scanned without an index. CI's parity job caught it; a fresh
-- install did not, because it only fails at runtime.
--
-- Every statement is guarded (IF NOT EXISTS), so deploying over a `prisma db
-- push` baseline is a no-op, matching the phase4-7 convention described in
-- apps/api/scripts/migrate.ts.
--
-- ROLLBACK (Prisma generates no down migration for this): DROP INDEX the five
-- indexes created below, then DROP COLUMN "User"."username", "User"."googleId"
-- and "User"."telegramId".

-- Partial-identity columns. All three are nullable: a local-only account has no
-- username or provider id, and a unique index over NULLs still permits that.
ALTER TABLE "User" ADD COLUMN IF NOT EXISTS "username" TEXT;
ALTER TABLE "User" ADD COLUMN IF NOT EXISTS "googleId" TEXT;
ALTER TABLE "User" ADD COLUMN IF NOT EXISTS "telegramId" TEXT;

-- One account per handle / per provider subject. Prisma expects these exact
-- names, and they are what makes the lookup in the OAuth callbacks safe.
CREATE UNIQUE INDEX IF NOT EXISTS "User_username_key" ON "User"("username");
CREATE UNIQUE INDEX IF NOT EXISTS "User_googleId_key" ON "User"("googleId");
CREATE UNIQUE INDEX IF NOT EXISTS "User_telegramId_key" ON "User"("telegramId");

-- Track: artist page ordering (artistId) and its newest-first variant, which is
-- what /artists/by-slug, the archive facets and DeviceSync hydration read.
CREATE INDEX IF NOT EXISTS "Track_artistId_idx" ON "Track"("artistId");
CREATE INDEX IF NOT EXISTS "Track_artistId_createdAt_idx" ON "Track"("artistId", "createdAt");
