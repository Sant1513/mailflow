import { NextResponse } from 'next/server';
import { cronAuthorised } from '@/lib/cron/auth';
import { bounceScanStale, runBounceScan } from '@/lib/email/bounceScan';

export const maxDuration = 60;
export const dynamic = 'force-dynamic';

/**
 * Searches every connected mailbox for delivery-failure notices and suppresses the addresses (lib/email/bounceScan.ts).
 * Called every 15 minutes by the database timer. When every mailbox was scanned in the last 25 minutes (the laptop's scan runner keeps
 * them current while it is on) there is nothing to do and this answers "skipped" after one tiny query; `?force=1` scans anyway.
 * `?mailbox=a@b.com` scans just that mailbox (for checking one).
 * Safe to call as often as you like: each mailbox remembers how far it has read.
 */
export async function GET(req: Request) {
  if (!cronAuthorised(req)) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  const params = new URL(req.url).searchParams;
  const only = params.get('mailbox') ?? undefined;
  const startedAt = new Date();
  if (!only && params.get('force') !== '1' && !(await bounceScanStale())) {
    return NextResponse.json({ startedAt, skipped: 'Every mailbox was scanned in the last 25 minutes (the laptop is keeping them current); nothing to do.' });
  }
  const summary = await runBounceScan({ budgetMs: 50_000, onlyMailbox: only });
  return NextResponse.json({ startedAt, finishedAt: new Date(), ...summary });
}
