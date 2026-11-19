-- Social layer: user follows, collaborative playlists and room chat.

-- Public profiles are opt-in about activity (likes/plays); the profile itself
-- is always visible so a shared link resolves.
ALTER TABLE "User" ADD COLUMN IF NOT EXISTS "showActivity" BOOLEAN NOT NULL DEFAULT false;

-- Listener -> listener follows. Composite key makes a duplicate impossible.
CREATE TABLE IF NOT EXISTS "UserFollow" (
    "followerId" TEXT NOT NULL,
    "followingId" TEXT NOT NULL,
    "since" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "UserFollow_pkey" PRIMARY KEY ("followerId", "followingId")
);

CREATE INDEX IF NOT EXISTS "UserFollow_followingId_idx" ON "UserFollow"("followingId");

ALTER TABLE "UserFollow" DROP CONSTRAINT IF EXISTS "UserFollow_followerId_fkey";
ALTER TABLE "UserFollow" ADD CONSTRAINT "UserFollow_followerId_fkey"
    FOREIGN KEY ("followerId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "UserFollow" DROP CONSTRAINT IF EXISTS "UserFollow_followingId_fkey";
ALTER TABLE "UserFollow" ADD CONSTRAINT "UserFollow_followingId_fkey"
    FOREIGN KEY ("followingId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- A rotatable invite code opens a playlist to collaborators. Postgres allows
-- several NULLs in a unique index, so playlists without an invite stay fine.
ALTER TABLE "Playlist" ADD COLUMN IF NOT EXISTS "inviteCode" TEXT;
ALTER TABLE "Playlist" ADD COLUMN IF NOT EXISTS "inviteRole" TEXT NOT NULL DEFAULT 'editor';
CREATE UNIQUE INDEX IF NOT EXISTS "Playlist_inviteCode_key" ON "Playlist"("inviteCode");

CREATE TABLE IF NOT EXISTS "PlaylistMember" (
    "playlistId" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "role" TEXT NOT NULL DEFAULT 'editor',
    "addedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "PlaylistMember_pkey" PRIMARY KEY ("playlistId", "userId")
);

CREATE INDEX IF NOT EXISTS "PlaylistMember_userId_idx" ON "PlaylistMember"("userId");

ALTER TABLE "PlaylistMember" DROP CONSTRAINT IF EXISTS "PlaylistMember_playlistId_fkey";
ALTER TABLE "PlaylistMember" ADD CONSTRAINT "PlaylistMember_playlistId_fkey"
    FOREIGN KEY ("playlistId") REFERENCES "Playlist"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "PlaylistMember" DROP CONSTRAINT IF EXISTS "PlaylistMember_userId_fkey";
ALTER TABLE "PlaylistMember" ADD CONSTRAINT "PlaylistMember_userId_fkey"
    FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- Chat history for a listening room. Reading it is member-only in the API.
CREATE TABLE IF NOT EXISTS "RoomMessage" (
    "id" TEXT NOT NULL,
    "roomId" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "body" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "RoomMessage_pkey" PRIMARY KEY ("id")
);

CREATE INDEX IF NOT EXISTS "RoomMessage_roomId_createdAt_idx" ON "RoomMessage"("roomId", "createdAt");

ALTER TABLE "RoomMessage" DROP CONSTRAINT IF EXISTS "RoomMessage_roomId_fkey";
ALTER TABLE "RoomMessage" ADD CONSTRAINT "RoomMessage_roomId_fkey"
    FOREIGN KEY ("roomId") REFERENCES "Room"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "RoomMessage" DROP CONSTRAINT IF EXISTS "RoomMessage_userId_fkey";
ALTER TABLE "RoomMessage" ADD CONSTRAINT "RoomMessage_userId_fkey"
    FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
