-- Admin workbench (/admin/tasks) and internal notes on tracks/artists.
-- AdminTask: shared to-dos plus assistant suggestions promoted with a unique
-- sourceKey. ContentNote: polymorphic notes (targetType + targetId).

CREATE TABLE "AdminTask" (
    "id" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "note" TEXT,
    "href" TEXT,
    "module" TEXT,
    "priority" TEXT NOT NULL DEFAULT 'normal',
    "status" TEXT NOT NULL DEFAULT 'open',
    "assigneeId" TEXT,
    "dueAt" TIMESTAMP(3),
    "createdBy" TEXT,
    "sourceKey" TEXT,
    "doneAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "AdminTask_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "AdminTask_sourceKey_key" ON "AdminTask"("sourceKey");
CREATE INDEX "AdminTask_status_dueAt_idx" ON "AdminTask"("status", "dueAt");
CREATE INDEX "AdminTask_assigneeId_idx" ON "AdminTask"("assigneeId");
ALTER TABLE "AdminTask" ADD CONSTRAINT "AdminTask_assigneeId_fkey" FOREIGN KEY ("assigneeId") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

CREATE TABLE "ContentNote" (
    "id" TEXT NOT NULL,
    "targetType" TEXT NOT NULL,
    "targetId" TEXT NOT NULL,
    "authorId" TEXT NOT NULL,
    "body" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "ContentNote_pkey" PRIMARY KEY ("id")
);
CREATE INDEX "ContentNote_targetType_targetId_createdAt_idx" ON "ContentNote"("targetType", "targetId", "createdAt");
ALTER TABLE "ContentNote" ADD CONSTRAINT "ContentNote_authorId_fkey" FOREIGN KEY ("authorId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
