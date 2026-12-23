-- CreateTable
CREATE TABLE "BandwidthSample" (
    "day" TEXT NOT NULL,
    "route" TEXT NOT NULL,
    "bytes" BIGINT NOT NULL DEFAULT 0,
    "requests" INTEGER NOT NULL DEFAULT 0,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "BandwidthSample_pkey" PRIMARY KEY ("day","route")
);

-- CreateIndex
CREATE INDEX "BandwidthSample_day_idx" ON "BandwidthSample"("day");

