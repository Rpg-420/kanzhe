-- AlterTable
ALTER TABLE "Track" ADD COLUMN     "mediaObjectId" TEXT;

-- AlterTable
ALTER TABLE "TrackVariant" ADD COLUMN     "mediaObjectId" TEXT;

-- CreateTable
CREATE TABLE "MediaObject" (
    "id" TEXT NOT NULL,
    "sha256" TEXT NOT NULL,
    "sizeBytes" BIGINT NOT NULL,
    "mimeType" TEXT NOT NULL,
    "kind" TEXT NOT NULL DEFAULT 'audio',
    "ext" TEXT NOT NULL,
    "bitrate" INTEGER,
    "durationMs" INTEGER,
    "sourceObjectId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "MediaObject_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "MediaReplica" (
    "id" TEXT NOT NULL,
    "objectId" TEXT NOT NULL,
    "backend" TEXT NOT NULL,
    "bucket" TEXT NOT NULL DEFAULT '',
    "key" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'PENDING',
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "nextAttemptAt" TIMESTAMP(3),
    "lastError" TEXT,
    "leaseUntil" TIMESTAMP(3),
    "verifiedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "MediaReplica_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "MediaObject_sha256_key" ON "MediaObject"("sha256");

-- CreateIndex
CREATE INDEX "MediaReplica_objectId_status_idx" ON "MediaReplica"("objectId", "status");

-- CreateIndex
CREATE INDEX "MediaReplica_status_nextAttemptAt_idx" ON "MediaReplica"("status", "nextAttemptAt");

-- CreateIndex
CREATE UNIQUE INDEX "MediaReplica_backend_bucket_key_key" ON "MediaReplica"("backend", "bucket", "key");

-- CreateIndex
CREATE INDEX "Track_mediaObjectId_idx" ON "Track"("mediaObjectId");

-- CreateIndex
CREATE INDEX "TrackVariant_mediaObjectId_idx" ON "TrackVariant"("mediaObjectId");

-- AddForeignKey
ALTER TABLE "Track" ADD CONSTRAINT "Track_mediaObjectId_fkey" FOREIGN KEY ("mediaObjectId") REFERENCES "MediaObject"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "TrackVariant" ADD CONSTRAINT "TrackVariant_mediaObjectId_fkey" FOREIGN KEY ("mediaObjectId") REFERENCES "MediaObject"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "MediaObject" ADD CONSTRAINT "MediaObject_sourceObjectId_fkey" FOREIGN KEY ("sourceObjectId") REFERENCES "MediaObject"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "MediaReplica" ADD CONSTRAINT "MediaReplica_objectId_fkey" FOREIGN KEY ("objectId") REFERENCES "MediaObject"("id") ON DELETE CASCADE ON UPDATE CASCADE;

