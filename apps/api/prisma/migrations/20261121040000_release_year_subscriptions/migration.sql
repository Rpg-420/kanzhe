-- AlterTable
ALTER TABLE "Track" ADD COLUMN     "releaseYear" INTEGER;

-- CreateTable
CREATE TABLE "PodcastSubscription" (
    "userId" TEXT NOT NULL,
    "showId" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "PodcastSubscription_pkey" PRIMARY KEY ("userId","showId")
);

-- CreateIndex
CREATE INDEX "PodcastSubscription_showId_idx" ON "PodcastSubscription"("showId");

-- AddForeignKey
ALTER TABLE "PodcastSubscription" ADD CONSTRAINT "PodcastSubscription_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PodcastSubscription" ADD CONSTRAINT "PodcastSubscription_showId_fkey" FOREIGN KEY ("showId") REFERENCES "PodcastShow"("id") ON DELETE CASCADE ON UPDATE CASCADE;
