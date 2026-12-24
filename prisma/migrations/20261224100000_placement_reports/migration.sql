-- CreateTable
CREATE TABLE "PlacementReportAccess" (
    "id" TEXT NOT NULL,
    "organizationId" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "grantedById" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "PlacementReportAccess_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "PlacementReportSnapshot" (
    "id" TEXT NOT NULL,
    "organizationId" TEXT NOT NULL,
    "report" TEXT NOT NULL,
    "asOf" TEXT NOT NULL,
    "rows" INTEGER NOT NULL,
    "sizeBytes" INTEGER NOT NULL,
    "data" JSONB NOT NULL,
    "uploadedById" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "PlacementReportSnapshot_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "PlacementReportSource" (
    "id" TEXT NOT NULL,
    "organizationId" TEXT NOT NULL,
    "report" TEXT NOT NULL,
    "spreadsheetId" TEXT NOT NULL,
    "spreadsheetTitle" TEXT NOT NULL DEFAULT '',
    "accountId" TEXT NOT NULL,
    "connectedById" TEXT,
    "connectedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "lastRefreshAt" TIMESTAMP(3),
    "lastError" TEXT,
    "refreshingAt" TIMESTAMP(3),
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "PlacementReportSource_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "PlacementReportDay" (
    "id" TEXT NOT NULL,
    "organizationId" TEXT NOT NULL,
    "report" TEXT NOT NULL,
    "day" TEXT NOT NULL,
    "data" JSONB NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "PlacementReportDay_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "PlacementReportAccess_userId_key" ON "PlacementReportAccess"("userId");

-- CreateIndex
CREATE INDEX "PlacementReportAccess_organizationId_idx" ON "PlacementReportAccess"("organizationId");

-- CreateIndex
CREATE INDEX "PlacementReportSnapshot_organizationId_report_createdAt_idx" ON "PlacementReportSnapshot"("organizationId", "report", "createdAt");

-- CreateIndex
CREATE UNIQUE INDEX "PlacementReportSource_organizationId_report_key" ON "PlacementReportSource"("organizationId", "report");

-- CreateIndex
CREATE UNIQUE INDEX "PlacementReportDay_organizationId_report_day_key" ON "PlacementReportDay"("organizationId", "report", "day");

