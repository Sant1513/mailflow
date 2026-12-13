-- Marks a Recruiter send whose open count includes opens recorded before every hit was kept whole
-- (4 Dec 2026, RecruiterBlastOpenEvent): those counts are upper-bound estimates. A new column with a
-- constant default only (no table rewrite): nothing existing is changed. The flag is set later, once, by
-- scripts/data-corrections/scanner-backfill.ts (package C, item 1.11), which needs the owner's approval.
ALTER TABLE "RecruiterBlast" ADD COLUMN "opensEstimated" BOOLEAN NOT NULL DEFAULT false;
