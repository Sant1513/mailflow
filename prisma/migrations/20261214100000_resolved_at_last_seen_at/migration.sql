-- Two additive columns, both nullable, nothing existing is changed or rewritten (dashboard audit INS-16, ADM-09).
--
-- Conversation.resolvedAt: when the conversation last turned RESOLVED or CLOSED. The daily report's "Closed" counted audit rows
-- (66 rows for 1,119 resolved conversations) and the resolution time was updatedAt - createdAt. Filled by the app from now on
-- (lib/conversations/resolution.ts); conversations resolved earlier stay NULL until scripts/backfill-resolved-at.ts is run (separate OK).
ALTER TABLE "Conversation" ADD COLUMN "resolvedAt" TIMESTAMP(3);

-- User.lastSeenAt: the last authenticated request (lib/auth/lastSeen.ts, at most one write per person every 5 minutes).
-- lastLoginAt is written at sign-in only and sessions last about 30 days, so "Active users" read 0 while people were working.
ALTER TABLE "User" ADD COLUMN "lastSeenAt" TIMESTAMP(3);
