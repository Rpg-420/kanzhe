-- Mail campaigns (/admin/mail): stored campaigns, per-recipient delivery log
-- and one-click unsubscribe list.
CREATE TABLE "MailCampaign" (
    "id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "subject" TEXT NOT NULL,
    "bodyHtml" TEXT NOT NULL,
    "bodyText" TEXT NOT NULL DEFAULT '',
    "audience" TEXT NOT NULL DEFAULT 'verified',
    "status" TEXT NOT NULL DEFAULT 'draft',
    "totalCount" INTEGER NOT NULL DEFAULT 0,
    "sentCount" INTEGER NOT NULL DEFAULT 0,
    "failCount" INTEGER NOT NULL DEFAULT 0,
    "createdBy" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "startedAt" TIMESTAMP(3),
    "finishedAt" TIMESTAMP(3),
    CONSTRAINT "MailCampaign_pkey" PRIMARY KEY ("id")
);
CREATE INDEX "MailCampaign_status_idx" ON "MailCampaign"("status");

CREATE TABLE "MailCampaignRecipient" (
    "id" TEXT NOT NULL,
    "campaignId" TEXT NOT NULL,
    "userId" TEXT,
    "email" TEXT NOT NULL,
    "name" TEXT,
    "status" TEXT NOT NULL DEFAULT 'pending',
    "error" TEXT,
    "sentAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "MailCampaignRecipient_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "MailCampaignRecipient_campaignId_email_key" ON "MailCampaignRecipient"("campaignId", "email");
CREATE INDEX "MailCampaignRecipient_campaignId_status_idx" ON "MailCampaignRecipient"("campaignId", "status");
ALTER TABLE "MailCampaignRecipient" ADD CONSTRAINT "MailCampaignRecipient_campaignId_fkey" FOREIGN KEY ("campaignId") REFERENCES "MailCampaign"("id") ON DELETE CASCADE ON UPDATE CASCADE;

CREATE TABLE "EmailOptOut" (
    "email" TEXT NOT NULL,
    "reason" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "EmailOptOut_pkey" PRIMARY KEY ("email")
);
