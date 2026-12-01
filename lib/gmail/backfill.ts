import type { EmailProviderAccount } from '@prisma/client';
import { prisma } from '@/lib/db/client';
import { GmailHistoryGone, gmailSourceFor, syncAccount, type GmailSource, type PreviewRow, type SyncResult } from '@/lib/gmail/sync';

/**
 * Brings in replies that were never read: a mailbox whose inbox sync did not run (it was never reached by the
 * scheduled sync, or sat unsynced for longer than Gmail keeps history) has replies to MailFlow sends sitting in
 * Gmail that MailFlow never saw. This reads the INBOX from `sinceMs` and runs every message through the same
 * triage and storing as live sync (lib/gmail/sync.ts → ingestInboundMessage), so what is brought in is exactly
 * what live sync would have stored: replies to a Recruiter send / campaign / Quick Send, bounce notices (acted on,
 * never shown), unsubscribe emails. Everything else in the mailbox is left alone. Safe to re-run: stored messages
 * are skipped by id.
 *
 * It does not touch a working history cursor. When the mailbox has none (never synced, or the history is gone),
 * the profile's history id, read BEFORE listing, becomes the cursor once the backfill has finished, so live sync
 * continues from exactly where the backfill's view of the mailbox ends.
 */
export interface BackfillOptions {
  sinceMs: number;
  /** Only mail before this moment (a slice of a very large mailbox). A slice moves no mark and no cursor: those belong to the run that reads up to now. */
  untilMs?: number;
  /** Read and classify only: store nothing, move no cursor (result.preview lists what would be stored). */
  dryRun?: boolean;
  /** Most messages read (newest first). */
  maxMessages?: number;
  source?: GmailSource;
  /** Messages per window; each window is triaged and stored before the next is read. */
  windowSize?: number;
  onProgress?: (done: number, total: number) => void;
}

export interface BackfillResult {
  email: string;
  listed: number;
  fetched: number;
  stored: number;
  duplicates: number;
  ignored: number;
  outbound: number;
  errors: string[];
  preview: PreviewRow[];
  /** The mailbox got a history cursor (it had none, or its history was gone). */
  cursorSet: boolean;
  /** More mail than maxMessages in this period: the oldest was not read. Run again in smaller date slices (untilMs). */
  capped: boolean;
}

export async function backfillMailbox(account: EmailProviderAccount, opts: BackfillOptions): Promise<BackfillResult> {
  const source = opts.source ?? gmailSourceFor(account);
  const windowSize = opts.windowSize ?? 200;
  const out: BackfillResult = { email: account.emailAddress, listed: 0, fetched: 0, stored: 0, duplicates: 0, ignored: 0, outbound: 0, errors: [], preview: [], cursorSet: false, capped: false };

  // Before listing: what arrives while we read is then covered by the history that starts here.
  const listedAt = Date.now();
  const profileHistoryId = await source.getProfileHistoryId();
  const max = opts.maxMessages ?? 20_000;
  const entries = await source.listInboxSince(opts.sinceMs, max, opts.untilMs);
  out.listed = entries.length;
  out.capped = entries.length >= max;

  for (let i = 0; i < entries.length; i += windowSize) {
    const part = entries.slice(i, i + windowSize);
    const r: SyncResult = await syncAccount(account, source, {
      entries: part,
      dryRun: opts.dryRun,
      quiet: true,
      budgetMs: 15 * 60_000,
      maxMessages: part.length + 1,
    });
    out.fetched += r.fetched;
    out.stored += r.stored;
    out.duplicates += r.duplicates;
    out.ignored += r.ignored;
    out.outbound += r.outbound;
    out.errors.push(...r.errors);
    if (r.preview) out.preview.push(...r.preview);
    opts.onProgress?.(Math.min(entries.length, i + part.length), entries.length);
  }

  // The reply scan (lib/gmail/replyScan.ts) continues from the moment this backfill listed: nothing between is read twice or missed.
  const toNow = !opts.untilMs;
  if (!opts.dryRun && toNow && out.errors.length === 0) {
    await prisma.emailProviderAccount.update({ where: { id: account.id }, data: { replyScanAt: new Date(listedAt), replyScanError: null } });
  }
  if (!opts.dryRun && toNow && profileHistoryId && out.errors.length === 0) {
    let needsCursor = !account.gmailHistoryId;
    if (!needsCursor) {
      try {
        await source.listHistory(account.gmailHistoryId!, 1);
      } catch (err) {
        if (err instanceof GmailHistoryGone) needsCursor = true;
        else out.errors.push(`history check: ${(err as Error).message}`);
      }
    }
    if (needsCursor && out.errors.length === 0) {
      await prisma.emailProviderAccount.update({ where: { id: account.id }, data: { gmailHistoryId: profileHistoryId, lastVerifiedAt: new Date(), lastSyncAt: new Date(), syncStuckSince: null } });
      out.cursorSet = true;
    }
  }
  return out;
}
