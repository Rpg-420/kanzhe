ALTER TABLE "User" ADD COLUMN "totpPendingSecret" TEXT,
ADD COLUMN "totpPendingExpiresAt" TIMESTAMP(3);
