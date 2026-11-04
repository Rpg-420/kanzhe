-- Social layer: user follows, collaborative playlists and room chat.

-- Public profiles are opt-in about activity (likes/plays); the profile itself
-- is always visible so a shared link resolves.
ALTER TABLE "User" ADD COLUMN "showActivity" BOOLEAN NOT NULL DEFAULT false;

-- Listener -> listener follows. Composite key makes a duplicate impossible.
CREATE TABLE "UserFollow" (
    "followerId" TEXT NOT NULL,
    "followingId" TEXT NOT NULL,
    "since" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "UserFollow_pkey" PRIMARY KEY ("followerId", "followingId")
);

CREATE INDEX "UserFollow_followingId_idx" ON "UserFollow"("followingId");

ALTER TABLE "UserFollow" ADD CONSTRAINT "UserFollow_followerId_fkey"
    FOREIGN KEY ("followerId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "UserFollow" ADD CONSTRAINT "UserFollow_followingId_fkey"
    FOREIGN KEY ("followingId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- A rotatable invite code opens a playlist to collaborators. Postgres allows
-- several NULLs in a unique index, so playlists without an invite stay fine.
ALTER TABLE "Playlist" ADD COLUMN "inviteCode" TEXT;
ALTER TABLE "Playlist" ADD COLUMN "inviteRole" TEXT NOT NULL DEFAULT 'editor';
CREATE UNIQUE INDEX "Playlist_inviteCode_key" ON "Playlist"("inviteCode");

CREATE TABLE "PlaylistMember" (
    "playlistId" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "role" TEXT NOT NULL DEFAULT 'editor',
    "addedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "PlaylistMember_pkey" PRIMARY KEY ("playlistId", "userId")
);

CREATE INDEX "PlaylistMember_userId_idx" ON "PlaylistMember"("userId");

ALTER TABLE "PlaylistMember" ADD CONSTRAINT "PlaylistMember_playlistId_fkey"
    FOREIGN KEY ("playlistId") REFERENCES "Playlist"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "PlaylistMember" ADD CONSTRAINT "PlaylistMember_userId_fkey"
    FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- Chat history for a listening room. Reading it is member-only in the API.
CREATE TABLE "RoomMessage" (
    "id" TEXT NOT NULL,
    "roomId" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "body" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "RoomMessage_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "RoomMessage_roomId_createdAt_idx" ON "RoomMessage"("roomId", "createdAt");

ALTER TABLE "RoomMessage" ADD CONSTRAINT "RoomMessage_roomId_fkey"
    FOREIGN KEY ("roomId") REFERENCES "Room"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "RoomMessage" ADD CONSTRAINT "RoomMessage_userId_fkey"
    FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
