-- AlterTable
ALTER TABLE "Artist" ADD COLUMN "bio" TEXT,
ADD COLUMN "bannerUrl" TEXT,
ADD COLUMN "verified" BOOLEAN NOT NULL DEFAULT false;

-- AlterTable
ALTER TABLE "Track" ADD COLUMN "trackNumber" INTEGER,
ADD COLUMN "discNumber" INTEGER;
