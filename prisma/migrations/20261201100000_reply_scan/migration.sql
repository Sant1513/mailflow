-- Reply scan (additive): every connected mailbox is read for replies to MailFlow sends on a schedule, independent of the inbox sync's
-- history cursor, so replies sent to a backup mailbox are never missed because its sync was behind or never started.
ALTER TABLE "EmailProviderAccount" ADD COLUMN "replyScanAt" TIMESTAMP(3);
ALTER TABLE "EmailProviderAccount" ADD COLUMN "replyScanError" TEXT;
