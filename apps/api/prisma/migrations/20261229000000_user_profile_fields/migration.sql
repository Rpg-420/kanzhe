-- Profile fields on the listener's own account: avatar (also filled from
-- Google's profile photo), birth date (calendar date, stored YYYY-MM-DD) and bio.
ALTER TABLE "User"
  ADD COLUMN IF NOT EXISTS "avatarUrl" TEXT,
  ADD COLUMN IF NOT EXISTS "birthDate" TEXT,
  ADD COLUMN IF NOT EXISTS "bio" TEXT;
