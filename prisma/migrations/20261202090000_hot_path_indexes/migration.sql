-- Two indexes for queries that run constantly (additive, no data changes).
-- 1. Recruiter Bulk Send list / progress: "how many recruiters opened" counted every recipient of 25 sends (186,000 rows) and took over a minute while the sender was busy.
CREATE INDEX IF NOT EXISTS "RecruiterBlastRecipient_blastId_openCount_idx" ON "RecruiterBlastRecipient" ("blastId", "openCount");
-- 2. The suppression check of every batch (lib/email/suppressedKeys.ts) matches lower(email) inside one workspace's 22,000 rows; without this it read them all each time.
--    (An expression index: it cannot be written in schema.prisma, only here.)
CREATE INDEX IF NOT EXISTS "EmailSuppression_lower_email_idx" ON "EmailSuppression" (lower("email"));
