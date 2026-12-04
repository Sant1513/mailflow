-- Every hit on a Recruiter send's open pixel is kept whole (when, address, browser, counted or not, why),
-- so the open rule can be checked against evidence. A new table only: nothing existing is changed.
CREATE TABLE "RecruiterBlastOpenEvent" (
    "id" TEXT NOT NULL,
    "blastId" TEXT NOT NULL,
    "groupId" TEXT NOT NULL,
    "at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "ip" TEXT,
    "userAgent" TEXT,
    "counted" BOOLEAN NOT NULL,
    "reason" TEXT,

    CONSTRAINT "RecruiterBlastOpenEvent_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "RecruiterBlastOpenEvent_groupId_at_idx" ON "RecruiterBlastOpenEvent"("groupId", "at");

CREATE INDEX "RecruiterBlastOpenEvent_blastId_at_idx" ON "RecruiterBlastOpenEvent"("blastId", "at");

ALTER TABLE "RecruiterBlastOpenEvent" ADD CONSTRAINT "RecruiterBlastOpenEvent_groupId_fkey" FOREIGN KEY ("groupId") REFERENCES "RecruiterBlastGroup"("id") ON DELETE CASCADE ON UPDATE CASCADE;
