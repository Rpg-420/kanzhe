-- AlterTable
ALTER TABLE "Track" ADD COLUMN "hiddenFromPublic" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN "hiddenReason" TEXT;
