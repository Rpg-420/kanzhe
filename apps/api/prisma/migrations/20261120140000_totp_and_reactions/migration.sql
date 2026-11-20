-- AlterTable
ALTER TABLE "User" ADD COLUMN     "totpSecret" TEXT,
ADD COLUMN     "totpEnabled" BOOLEAN NOT NULL DEFAULT false;

-- CreateTable
CREATE TABLE "PlaylistReaction" (
    "playlistId" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "kind" TEXT NOT NULL DEFAULT 'heart',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "PlaylistReaction_pkey" PRIMARY KEY ("playlistId","userId")
);

-- CreateIndex
CREATE INDEX "PlaylistReaction_playlistId_kind_idx" ON "PlaylistReaction"("playlistId", "kind");

-- AddForeignKey
ALTER TABLE "PlaylistReaction" ADD CONSTRAINT "PlaylistReaction_playlistId_fkey" FOREIGN KEY ("playlistId") REFERENCES "Playlist"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PlaylistReaction" ADD CONSTRAINT "PlaylistReaction_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
