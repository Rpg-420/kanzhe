-- AlterTable
ALTER TABLE "Track" ADD COLUMN     "isrc" TEXT;
ALTER TABLE "RoomMember" ADD COLUMN     "lastSeenAt" TIMESTAMP(3);

-- CreateTable
CREATE TABLE "PodcastShow" (
    "id" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "description" TEXT,
    "coverUrl" TEXT,
    "source" TEXT NOT NULL DEFAULT 'ITUNES',
    "externalId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "PodcastShow_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "PodcastEpisode" (
    "id" TEXT NOT NULL,
    "showId" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "description" TEXT,
    "publishedAt" TIMESTAMP(3),
    "duration" INTEGER,
    "coverUrl" TEXT,
    "streamUrl" TEXT,
    "trackId" TEXT,
    "externalId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "PodcastEpisode_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "PodcastShow_externalId_key" ON "PodcastShow"("externalId");

-- CreateIndex
CREATE INDEX "PodcastShow_source_createdAt_idx" ON "PodcastShow"("source", "createdAt");

-- CreateIndex
CREATE INDEX "PodcastEpisode_showId_publishedAt_idx" ON "PodcastEpisode"("showId", "publishedAt");

-- CreateIndex
CREATE UNIQUE INDEX "PodcastEpisode_showId_externalId_key" ON "PodcastEpisode"("showId", "externalId");

-- AddForeignKey
ALTER TABLE "PodcastEpisode" ADD CONSTRAINT "PodcastEpisode_showId_fkey" FOREIGN KEY ("showId") REFERENCES "PodcastShow"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PodcastEpisode" ADD CONSTRAINT "PodcastEpisode_trackId_fkey" FOREIGN KEY ("trackId") REFERENCES "Track"("id") ON DELETE SET NULL ON UPDATE CASCADE;
