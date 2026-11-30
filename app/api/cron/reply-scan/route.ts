import { NextResponse } from 'next/server';
import { cronAuthorised } from '@/lib/cron/auth';
import { replyScanStale, runReplyScan } from '@/lib/gmail/replyScan';

export const maxDuration = 60;
export const dynamic = 'force-dynamic';

/**
 * Reads every connected mailbox's received mail for replies to MailFlow sends, whether or not the inbox sync works for that
 * mailbox (lib/gmail/replyScan.ts): the safety net that makes sure no reply to a backup mailbox is missed. Called every 10 minutes
 * by the database timer (and the laptop, and the scheduled-jobs workflow); also by the 15-minute heartbeat when it has gone stale.
 * When every mailbox was read in the last 25 minutes (the laptop's scan runner keeps them current while it is on) there is nothing to do
 * and this answers "skipped" after one tiny query; `?force=1` scans anyway. `?mailbox=a@b.com` scans just that mailbox.
 * Safe to call as often as you like: each mailbox remembers how far it has read.
 */
export async function GET(req: Request) {
  if (!cronAuthorised(req)) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  const params = new URL(req.url).searchParams;
  const only = params.get('mailbox') ?? undefined;
  const startedAt = new Date();
  if (!only && params.get('force') !== '1' && !(await replyScanStale())) {
    return NextResponse.json({ startedAt, skipped: 'Every mailbox was read in the last 25 minutes (the laptop is keeping them current); nothing to do.' });
  }
  const summary = await runReplyScan({ budgetMs: 50_000, onlyMailbox: only });
  return NextResponse.json({ startedAt, finishedAt: new Date(), ...summary });
}
