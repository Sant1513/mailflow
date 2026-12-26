-- Recruiter replies: an automatic answer (out of office / auto-reply) is remembered with the day the person is back, so a follow-up
-- can leave out recruiters who are still away. Reply labels: a person's correction of the AI label is stored beside it.
-- Additive only: nullable columns with no default, so nothing is rewritten and no existing row changes.

-- AlterTable
ALTER TABLE "RecruiterBlastRecipient" ADD COLUMN "autoReplyAt" TIMESTAMP(3),
ADD COLUMN "autoReplyKind" TEXT,
ADD COLUMN "awayUntil" TIMESTAMP(3);

-- AlterTable
ALTER TABLE "ConversationMessage" ADD COLUMN "aiIntentFixed" TEXT,
ADD COLUMN "aiIntentFixedById" TEXT,
ADD COLUMN "aiIntentFixedAt" TIMESTAMP(3);
