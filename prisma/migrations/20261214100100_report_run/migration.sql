-- Run history of the scheduled reports and alerts (dashboard audit INS-10, INS-11, INS-28). A new table only: nothing existing is changed.
-- Written best-effort by lib/scheduled/runHistory.ts (a failed write never stops a report) and shown on Super Admin -> Scheduled reports.
CREATE TABLE "ReportRun" (
    "id" TEXT NOT NULL,
    "organizationId" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "period" TEXT NOT NULL,
    "status" TEXT NOT NULL,
    "attempts" INTEGER NOT NULL DEFAULT 1,
    "startedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "finishedAt" TIMESTAMP(3),
    "items" INTEGER,
    "emailOutcome" TEXT,
    "slackOutcome" TEXT,
    "error" TEXT,
    "noticeAt" TIMESTAMP(3),

    CONSTRAINT "ReportRun_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "ReportRun_organizationId_kind_period_key" ON "ReportRun"("organizationId", "kind", "period");

CREATE INDEX "ReportRun_organizationId_kind_startedAt_idx" ON "ReportRun"("organizationId", "kind", "startedAt");

CREATE INDEX "ReportRun_organizationId_startedAt_idx" ON "ReportRun"("organizationId", "startedAt");
