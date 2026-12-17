-- GitHub identity column + TOTP replay step (2026-12-17).
--
-- `User.githubId` lets the GitHub callback match an account by provider subject
-- (pre-hijack guard) before ever looking at email. `User.totpLastStep` records
-- the last accepted TOTP time step so a code cannot be replayed inside its
-- validity window. Both are nullable; existing rows are unaffected.
--
-- Every statement is guarded so this is a no-op over a `prisma db push`
-- baseline, matching the migration convention in 20261129000000_user_identity.

ALTER TABLE "User" ADD COLUMN IF NOT EXISTS "githubId" TEXT;
ALTER TABLE "User" ADD COLUMN IF NOT EXISTS "totpLastStep" INTEGER;

CREATE UNIQUE INDEX IF NOT EXISTS "User_githubId_key" ON "User"("githubId");

-- ROLLBACK: DROP INDEX "User_githubId_key"; ALTER TABLE "User" DROP COLUMN "githubId", DROP COLUMN "totpLastStep";
