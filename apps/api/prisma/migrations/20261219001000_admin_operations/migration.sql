-- Trackable background operations + pointer from a ScheduledJob to its latest operation.
CREATE TABLE "AdminOperation" (
    "id" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "resourceId" TEXT,
    "status" TEXT NOT NULL DEFAULT 'RUNNING',
    "progress" INTEGER NOT NULL DEFAULT 0,
    "total" INTEGER,
    "message" TEXT,
    "result" JSONB,
    "requestedBy" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "AdminOperation_pkey" PRIMARY KEY ("id")
);
CREATE INDEX "AdminOperation_status_createdAt_idx" ON "AdminOperation"("status", "createdAt");
CREATE INDEX "AdminOperation_resourceId_createdAt_idx" ON "AdminOperation"("resourceId", "createdAt");
ALTER TABLE "ScheduledJob" ADD COLUMN "lastOperationId" TEXT;
