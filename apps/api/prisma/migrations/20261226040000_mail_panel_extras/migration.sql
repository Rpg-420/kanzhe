-- Mail panel extras: support tickets keyed by Message-ID, internal notes,
-- canned replies, editable transactional templates, campaign scheduling /
-- welcome drip / A-B subjects and per-recipient open & click tracking.

ALTER TABLE "MailCampaign" ADD COLUMN "subjectB" TEXT;
ALTER TABLE "MailCampaign" ADD COLUMN "kind" TEXT NOT NULL DEFAULT 'broadcast';
ALTER TABLE "MailCampaign" ADD COLUMN "delayDays" INTEGER NOT NULL DEFAULT 0;
ALTER TABLE "MailCampaign" ADD COLUMN "scheduledAt" TIMESTAMP(3);
ALTER TABLE "MailCampaign" ADD COLUMN "track" BOOLEAN NOT NULL DEFAULT true;

ALTER TABLE "MailCampaignRecipient" ADD COLUMN "variant" TEXT NOT NULL DEFAULT 'a';
ALTER TABLE "MailCampaignRecipient" ADD COLUMN "openedAt" TIMESTAMP(3);
ALTER TABLE "MailCampaignRecipient" ADD COLUMN "openCount" INTEGER NOT NULL DEFAULT 0;
ALTER TABLE "MailCampaignRecipient" ADD COLUMN "clickedAt" TIMESTAMP(3);
ALTER TABLE "MailCampaignRecipient" ADD COLUMN "clickCount" INTEGER NOT NULL DEFAULT 0;

CREATE TABLE "MailTicket" (
    "id" TEXT NOT NULL,
    "messageId" TEXT NOT NULL,
    "subject" TEXT NOT NULL,
    "fromEmail" TEXT NOT NULL,
    "fromName" TEXT,
    "status" TEXT NOT NULL DEFAULT 'open',
    "labels" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "MailTicket_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "MailTicket_messageId_key" ON "MailTicket"("messageId");
CREATE INDEX "MailTicket_status_idx" ON "MailTicket"("status");

CREATE TABLE "MailTicketNote" (
    "id" TEXT NOT NULL,
    "ticketId" TEXT NOT NULL,
    "authorId" TEXT,
    "body" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "MailTicketNote_pkey" PRIMARY KEY ("id")
);
CREATE INDEX "MailTicketNote_ticketId_idx" ON "MailTicketNote"("ticketId");
ALTER TABLE "MailTicketNote" ADD CONSTRAINT "MailTicketNote_ticketId_fkey" FOREIGN KEY ("ticketId") REFERENCES "MailTicket"("id") ON DELETE CASCADE ON UPDATE CASCADE;

CREATE TABLE "MailCannedReply" (
    "id" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "body" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "MailCannedReply_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "MailTemplate" (
    "key" TEXT NOT NULL,
    "subject" TEXT NOT NULL,
    "bodyText" TEXT NOT NULL,
    "bodyHtml" TEXT NOT NULL,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "MailTemplate_pkey" PRIMARY KEY ("key")
);
