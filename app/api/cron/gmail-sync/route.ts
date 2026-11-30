import { NextResponse } from 'next/server';
import { cronAuthorised } from '@/lib/cron/auth';
import { prisma } from '@/lib/db/client';
import { syncAccountToCompletion } from '@/lib/gmail/sync';
import { ensureWatch, pushEnabled, watchDue } from '@/lib/gmail/watch';
import { refreshDuePhotos } from '@/lib/profilePhotos/sync';
import { fillMissingNames } from '@/lib/contacts/names';

export const maxDuration = 60;

/**
 * §104 scheduled sync for every connected mailbox (every 15 min via GitHub
 * Actions, daily backstop via vercel.json). Same code path as Sync Now, so
 * student replies AND the team's own Gmail replies land in MailFlow without
 * anyone pressing a button. Push delivery (Pub/Sub) remains the faster path
 * when configured.
 */
/** Shared header-only, constant-time check (lib/cron/auth.ts). */
const authorised = cronAuthorised;

export async function GET(req: Request) {
  if (!authorised(req)) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  const startedAt = new Date();
  const connected = await prisma.emailProviderAccount.findMany({ where: { status: 'CONNECTED', refreshTokenEnc: { not: null } }, take: 200 });
  // Longest-unsynced first (never synced = first). The run is short, and a fixed order meant the same few mailboxes used all of
  // it every time while 20+ others (the backup mailboxes Recruiter sends go out from) were never reached: their replies were
  // never read. Now each run continues where the last one ran out of time, the way the bounce scan does.
  const accounts = connected.sort((x, y) => (x.lastSyncAt?.getTime() ?? 0) - (y.lastSyncAt?.getTime() ?? 0) || x.id.localeCompare(y.id));
  const results: { accountId: string; email: string; path?: string; listed?: number; stored?: number; fetched?: number; remaining?: number; elapsedMs?: number; errors: number; error?: string }[] = [];
  const deadline = Date.now() + 50_000;
  const queue = [...accounts];
  const worker = async () => {
    for (let account = queue.shift(); account; account = queue.shift()) {
      const left = deadline - Date.now();
      if (left < 5_000) {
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
  await Promise.all(Array.from({ length: 3 }, worker));
  // Gmail push (lib/gmail/watch.ts): start or renew each mailbox's watch when it is due. Cheap
  // when nothing is due (no Gmail call); does nothing until GMAIL_PUBSUB_TOPIC is set.
  const watches: { email: string; until?: string; error?: string }[] = [];
  if (pushEnabled()) {
    for (const account of accounts) {
      if (!watchDue(account) || Date.now() > deadline + 5_000) continue;
      try {
        const until = await ensureWatch(account);
        if (until) watches.push({ email: account.emailAddress, until: until.toISOString() });
      } catch (err) {
        watches.push({ email: account.emailAddress, error: ((err as Error).message ?? 'unknown').slice(0, 200) });
      }
    }
  }
  // Profile photos (lib/profilePhotos): weekly per mailbox that allowed them, in the time left.
  const photoBudget = deadline + 5_000 - Date.now();
  const photos = photoBudget > 8_000 ? await refreshDuePhotos(photoBudget - 3_000).catch((err) => [{ account: '-', contacts: 0, photos: 0, error: String(err) }]) : [];
  // Empty contact names, from their lists and replies (lib/contacts/names.ts): cheap, two queries.
  const names: { organizationId: string; filled?: number; error?: string }[] = [];
  if (deadline + 5_000 - Date.now() > 4_000) {
    for (const org of await prisma.organization.findMany({ select: { id: true }, take: 20 })) {
      const r = await fillMissingNames({ organizationId: org.id }).catch((err) => ({ error: String(err).slice(0, 200) }));
      names.push('error' in r ? { organizationId: org.id, error: r.error } : { organizationId: org.id, filled: r.fromLists + r.fromReplies });
    }
  }
  return NextResponse.json({ startedAt, finishedAt: new Date(), accounts: accounts.length, results, push: pushEnabled() ? { renewed: watches } : 'off', photos, names });
}
