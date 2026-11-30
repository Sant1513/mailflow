import { NextResponse } from 'next/server';
import { cronAuthorised } from '@/lib/cron/auth';
import { prisma } from '@/lib/db/client';
import { gmailSyncStale, runGmailSync, type MailboxSyncResult } from '@/lib/gmail/syncAll';
import { ensureWatch, pushEnabled, watchDue } from '@/lib/gmail/watch';
import { refreshDuePhotos } from '@/lib/profilePhotos/sync';
import { fillMissingNames } from '@/lib/contacts/names';

export const maxDuration = 60;

/**
 * §104 scheduled sync for every connected mailbox (every 30 min from the database timer; also GitHub Actions, the laptop when it is
 * the active server, and once a day as a Vercel cron backstop). Same code path as Sync Now, so student replies AND the team's own
 * Gmail replies land in MailFlow without anyone pressing a button. Push delivery (Pub/Sub) remains the faster path when configured.
 *
 * When every mailbox was synced in the last 40 minutes (the laptop's scan runner, laptop-server/scan-runner.ts, keeps them current
 * while it is on) there is nothing to do and the sync itself is skipped after one tiny query. `?force=1` syncs anyway.
 * The mailbox order and the parallelism are in lib/gmail/syncAll.ts.
 */
/** Shared header-only, constant-time check (lib/cron/auth.ts). */
const authorised = cronAuthorised;

export async function GET(req: Request) {
  if (!authorised(req)) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  const startedAt = new Date();
  const force = new URL(req.url).searchParams.get('force') === '1';
  let accounts: Awaited<ReturnType<typeof runGmailSync>>['accounts'] = [];
  let results: MailboxSyncResult[] = [];
  let skipped: string | undefined;
  let deadline = Date.now() + 50_000;
  if (force || (await gmailSyncStale())) {
    const run = await runGmailSync({ budgetMs: 50_000 });
    ({ accounts, results, deadline } = run);
  } else {
    skipped = 'Every mailbox was read in the last 40 minutes (the laptop is keeping them current); nothing to do.';
  }
  // Gmail push (lib/gmail/watch.ts): start or renew each mailbox's watch when it is due. Cheap
  // when nothing is due (no Gmail call); does nothing until GMAIL_PUBSUB_TOPIC is set.
  const watches: { email: string; until?: string; error?: string }[] = [];
  if (pushEnabled()) {
    if (!accounts.length) accounts = await prisma.emailProviderAccount.findMany({ where: { status: 'CONNECTED', refreshTokenEnc: { not: null } }, take: 200 });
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
  return NextResponse.json({ startedAt, finishedAt: new Date(), accounts: accounts.length, skipped, results, push: pushEnabled() ? { renewed: watches } : 'off', photos, names });
}
