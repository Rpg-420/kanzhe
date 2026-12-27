-- In-panel admin announcements shown on the profile page (/admin/notices).
-- Nothing is sent outside the app; displayed for a date window and audience.
CREATE TABLE "AdminNotice" (
    "id" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "body" TEXT NOT NULL,
    "href" TEXT,
    "tone" TEXT NOT NULL DEFAULT 'info',
    "audience" TEXT NOT NULL DEFAULT 'all',
    "startsAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "endsAt" TIMESTAMP(3),
    "active" BOOLEAN NOT NULL DEFAULT true,
    "createdBy" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "AdminNotice_pkey" PRIMARY KEY ("id")
);
CREATE INDEX "AdminNotice_active_startsAt_endsAt_idx" ON "AdminNotice"("active", "startsAt", "endsAt");
CREATE INDEX "AdminNotice_audience_idx" ON "AdminNotice"("audience");
