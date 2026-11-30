import { prisma } from '@/lib/db/client';
import { syncAccountToCompletion } from '@/lib/gmail/sync';

/**
 * The scheduled inbox sync of every connected mailbox (the history path of lib/gmail/sync.ts), used by /api/cron/gmail-sync and by the
 * laptop's scan runner (laptop-server/scan-runner.ts), so both do exactly the same.
 *
 * Longest-unsynced first, three at a time: a fixed order in a short run meant the same few mailboxes used all of it while 20+ others (the
 * backup mailboxes Recruiter sends go out from) were never reached, and their replies were never read (found 2026-12-01).
 */
export interface MailboxSyncResult {
  accountId: string;
  email: string;
  path?: string;
  listed?: number;
  stored?: number;
  fetched?: number;
  remaining?: number;
  elapsedMs?: number;
  errors: number;
  error?: string;
}

export async function runGmailSync(opts: { budgetMs?: number; concurrency?: number; stop?: () => boolean } = {}) {
  const deadline = Date.now() + (opts.budgetMs ?? 50_000);
  const connected = await prisma.emailProviderAccount.findMany({ where: { status: 'CONNECTED', refreshTokenEnc: { not: null } }, take: 200 });
  const accounts = connected.sort((x, y) => (x.lastSyncAt?.getTime() ?? 0) - (y.lastSyncAt?.getTime() ?? 0) || x.id.localeCompare(y.id));
  const results: MailboxSyncResult[] = [];
  const queue = [...accounts];
  const worker = async () => {
    for (let account = queue.shift(); account; account = queue.shift()) {
      const left = deadline - Date.now();
      if (left < 5_000 || opts.stop?.()) {
        results.push({ accountId: account.id, email: account.emailAddress, errors: 0, error: 'Skipped: out of time this run; it goes first next run.' });
        continue;
      }
      try {
        const r = await syncAccountToCompletion(account, { totalBudgetMs: Math.min(40_000, left - 2_000) });
        results.push({ accountId: account.id, email: account.emailAddress, path: r.path, listed: r.listed, stored: r.stored, fetched: r.fetched, remaining: r.remaining, elapsedMs: r.elapsedMs, errors: r.errors.length, ...(r.errors.length ? { error: r.errors[0]!.slice(0, 200) } : {}) });
      } catch (err) {
        results.push({ accountId: account.id, email: account.emailAddress, errors: 1, error: ((err as Error).message ?? 'unknown').slice(0, 200) });
      }
    }
  };
  // A few mailboxes at a time: each is a different Google account, so there is no shared rate limit to protect.
  await Promise.all(Array.from({ length: opts.concurrency ?? 3 }, worker));
  return { accounts, results, deadline };
}

/**
 * True when some connected mailbox has been neither synced nor touched by any reader for `staleMs`. The cloud's timer calls the
 * scheduled endpoints on their own cadence, but when the laptop (or an earlier call) is keeping every mailbox current there is nothing
 * for the cloud to do, and it answers "skipped" after one tiny query instead of reading mailboxes. When the laptop is off the mailboxes
 * go stale and the cloud takes over by itself, with no switch to flip.
 * (`updatedAt` counts as "touched": a mailbox that keeps failing records its error on every attempt, so it is not retried by two readers.)
 */
export async function gmailSyncStale(staleMs = 40 * 60_000, now = Date.now()): Promise<boolean> {
  const cutoff = new Date(now - staleMs);
  const one = await prisma.emailProviderAccount.findFirst({
    where: { status: 'CONNECTED', refreshTokenEnc: { not: null }, updatedAt: { lt: cutoff }, OR: [{ lastSyncAt: null }, { lastSyncAt: { lt: cutoff } }] },
    select: { id: true },
  });
  return !!one;
}
