-- WhatsApp Sender (docs/whatsapp-sender/DESIGN.md, section 8.1): eight NEW tables and their indexes. Nothing existing is changed or dropped.
-- Generated with prisma migrate diff from the schema before and after; not applied anywhere until the release restart the owner approved.

-- CreateTable
CREATE TABLE "WhatsAppProvider" (
    "id" TEXT NOT NULL,
    "organizationId" TEXT NOT NULL,
    "provider" TEXT NOT NULL DEFAULT 'AISENSY',
    "endpoint" TEXT NOT NULL,
    "apiKeyEnc" TEXT,
    "apiKeyLast4" TEXT,
    "webhookTokenHash" TEXT,
    "ratesInr" JSONB NOT NULL DEFAULT '{}',
    "gstPercent" DECIMAL(5,2) NOT NULL DEFAULT 18,
    "defaultCountry" TEXT NOT NULL DEFAULT 'IN',
    "defaultUserName" TEXT NOT NULL DEFAULT 'Hire From Us',
    "defaultSource" TEXT,
    "messagingTier" INTEGER,
    "dailyCap" INTEGER,
    "sendWindow" JSONB NOT NULL DEFAULT '{}',
    "testNumbers" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "repeatDays" INTEGER NOT NULL DEFAULT 7,
    "connectedAt" TIMESTAMP(3),
    "lastOkAt" TIMESTAMP(3),
    "lastError" TEXT,
    "updatedById" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "WhatsAppProvider_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "WhatsAppCampaign" (
    "id" TEXT NOT NULL,
    "organizationId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "sheetName" TEXT,
    "providerCampaignName" TEXT NOT NULL,
    "providerTemplate" TEXT,
    "category" TEXT NOT NULL,
    "keyMode" TEXT NOT NULL DEFAULT 'DEFAULT',
    "apiKeyEnc" TEXT,
    "apiKeyLast4" TEXT,
    "endpoint" TEXT,
    "userName" TEXT,
    "source" TEXT,
    "tagSend" BOOLEAN NOT NULL DEFAULT false,
    "repeatDays" INTEGER NOT NULL DEFAULT 0,
    "language" TEXT NOT NULL DEFAULT 'en',
    "bodyText" TEXT NOT NULL,
    "header" TEXT,
    "footer" TEXT,
    "buttonText" TEXT,
    "params" JSONB NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'DRAFT',
    "testedAt" TIMESTAMP(3),
    "version" INTEGER NOT NULL DEFAULT 1,
    "createdById" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "WhatsAppCampaign_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "WhatsAppCampaignVersion" (
    "id" TEXT NOT NULL,
    "campaignId" TEXT NOT NULL,
    "version" INTEGER NOT NULL,
    "snapshot" JSONB NOT NULL,
    "summary" TEXT,
    "savedById" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "WhatsAppCampaignVersion_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "WhatsAppSend" (
    "id" TEXT NOT NULL,
    "organizationId" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "createdById" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "nameKey" TEXT NOT NULL,
    "note" TEXT,
    "listLabel" TEXT,
    "fileName" TEXT,
    "campaignId" TEXT,
    "isTest" BOOLEAN NOT NULL DEFAULT false,
    "status" TEXT NOT NULL DEFAULT 'DRAFT',
    "scheduledAt" TIMESTAMP(3),
    "startedAt" TIMESTAMP(3),
    "completedAt" TIMESTAMP(3),
    "banner" TEXT,
    "bannerKind" TEXT,
    "columns" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "total" INTEGER NOT NULL DEFAULT 0,
    "readyCount" INTEGER NOT NULL DEFAULT 0,
    "skippedCount" INTEGER NOT NULL DEFAULT 0,
    "estimatedCostInr" DECIMAL(12,4),
    "actualCostInr" DECIMAL(12,4),
    "deliveryTracking" TEXT NOT NULL DEFAULT 'OFF',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "WhatsAppSend_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "WhatsAppRecipient" (
    "id" TEXT NOT NULL,
    "sendId" TEXT NOT NULL,
    "organizationId" TEXT NOT NULL,
    "rowNo" INTEGER NOT NULL,
    "campaignId" TEXT NOT NULL,
    "campaignVersion" INTEGER NOT NULL DEFAULT 1,
    "phoneRaw" TEXT,
    "phoneE164" TEXT,
    "name" TEXT,
    "data" JSONB NOT NULL,
    "params" JSONB,
    "renderedText" TEXT,
    "textHash" TEXT,
    "consentSource" TEXT,
    "status" TEXT NOT NULL DEFAULT 'QUEUED',
    "reasonCode" TEXT,
    "reason" TEXT,
    "sendKey" TEXT,
    "sendAgain" BOOLEAN NOT NULL DEFAULT false,
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "claimedAt" TIMESTAMP(3),
    "providerMessageId" TEXT,
    "rateInr" DECIMAL(8,4),
    "acceptedAt" TIMESTAMP(3),
    "deliveredAt" TIMESTAMP(3),
    "readAt" TIMESTAMP(3),
    "failedAt" TIMESTAMP(3),
    "repliedAt" TIMESTAMP(3),
    "lastReplyText" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "WhatsAppRecipient_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "WhatsAppEvent" (
    "id" TEXT NOT NULL,
    "organizationId" TEXT NOT NULL,
    "recipientId" TEXT,
    "providerMessageId" TEXT,
    "kind" TEXT NOT NULL,
    "status" TEXT,
    "errorCode" TEXT,
    "occurredAt" TIMESTAMP(3),
    "receivedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "dedupeKey" TEXT NOT NULL,
    "raw" JSONB NOT NULL,

    CONSTRAINT "WhatsAppEvent_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "WhatsAppOptOut" (
    "id" TEXT NOT NULL,
    "organizationId" TEXT NOT NULL,
    "phoneE164" TEXT NOT NULL,
    "reason" TEXT NOT NULL,
    "detail" TEXT,
    "addedById" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "WhatsAppOptOut_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "WhatsAppAccess" (
    "id" TEXT NOT NULL,
    "organizationId" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "grantedById" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "WhatsAppAccess_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "WhatsAppProvider_organizationId_key" ON "WhatsAppProvider"("organizationId");

-- CreateIndex
CREATE INDEX "WhatsAppCampaign_organizationId_status_idx" ON "WhatsAppCampaign"("organizationId", "status");

-- CreateIndex
CREATE UNIQUE INDEX "WhatsAppCampaignVersion_campaignId_version_key" ON "WhatsAppCampaignVersion"("campaignId", "version");

-- CreateIndex
CREATE INDEX "WhatsAppSend_organizationId_createdAt_idx" ON "WhatsAppSend"("organizationId", "createdAt");

-- CreateIndex
CREATE INDEX "WhatsAppSend_status_idx" ON "WhatsAppSend"("status");

-- CreateIndex
CREATE UNIQUE INDEX "WhatsAppSend_organizationId_nameKey_key" ON "WhatsAppSend"("organizationId", "nameKey");

-- CreateIndex
CREATE INDEX "WhatsAppRecipient_sendId_status_idx" ON "WhatsAppRecipient"("sendId", "status");

-- CreateIndex
CREATE INDEX "WhatsAppRecipient_organizationId_phoneE164_textHash_idx" ON "WhatsAppRecipient"("organizationId", "phoneE164", "textHash");

-- CreateIndex
CREATE INDEX "WhatsAppRecipient_organizationId_phoneE164_campaignId_accep_idx" ON "WhatsAppRecipient"("organizationId", "phoneE164", "campaignId", "acceptedAt");

-- CreateIndex
CREATE INDEX "WhatsAppRecipient_providerMessageId_idx" ON "WhatsAppRecipient"("providerMessageId");

-- CreateIndex
CREATE UNIQUE INDEX "WhatsAppRecipient_sendId_sendKey_key" ON "WhatsAppRecipient"("sendId", "sendKey");

-- CreateIndex
CREATE UNIQUE INDEX "WhatsAppEvent_dedupeKey_key" ON "WhatsAppEvent"("dedupeKey");

-- CreateIndex
CREATE INDEX "WhatsAppEvent_recipientId_receivedAt_idx" ON "WhatsAppEvent"("recipientId", "receivedAt");

-- CreateIndex
CREATE INDEX "WhatsAppEvent_organizationId_receivedAt_idx" ON "WhatsAppEvent"("organizationId", "receivedAt");

-- CreateIndex
CREATE INDEX "WhatsAppEvent_providerMessageId_idx" ON "WhatsAppEvent"("providerMessageId");

-- CreateIndex
CREATE UNIQUE INDEX "WhatsAppOptOut_organizationId_phoneE164_key" ON "WhatsAppOptOut"("organizationId", "phoneE164");

-- CreateIndex
CREATE UNIQUE INDEX "WhatsAppAccess_userId_key" ON "WhatsAppAccess"("userId");

-- CreateIndex
CREATE INDEX "WhatsAppAccess_organizationId_idx" ON "WhatsAppAccess"("organizationId");

-- AddForeignKey
ALTER TABLE "WhatsAppCampaignVersion" ADD CONSTRAINT "WhatsAppCampaignVersion_campaignId_fkey" FOREIGN KEY ("campaignId") REFERENCES "WhatsAppCampaign"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "WhatsAppSend" ADD CONSTRAINT "WhatsAppSend_campaignId_fkey" FOREIGN KEY ("campaignId") REFERENCES "WhatsAppCampaign"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "WhatsAppRecipient" ADD CONSTRAINT "WhatsAppRecipient_sendId_fkey" FOREIGN KEY ("sendId") REFERENCES "WhatsAppSend"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- Same as every other table: no access through Supabase's public API (the app's own role bypasses this).
ALTER TABLE "WhatsAppProvider" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "WhatsAppCampaign" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "WhatsAppCampaignVersion" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "WhatsAppSend" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "WhatsAppRecipient" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "WhatsAppEvent" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "WhatsAppOptOut" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "WhatsAppAccess" ENABLE ROW LEVEL SECURITY;
