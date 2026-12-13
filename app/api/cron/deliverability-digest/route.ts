import { NextResponse } from 'next/server';
import { prisma } from '@/lib/db/client';
import { cronAuthorised } from '@/lib/cron/auth';
import { DELIVERABILITY_SPEC } from '@/lib/scheduled/deliverability';
import { runAlert } from '@/lib/scheduled/runAlert';

export const maxDuration = 60;
export const dynamic = 'force-dynamic';

/**
 * The deliverability digest (lib/scheduled/deliverability.ts): bounces and unsubscribes per channel and mailbox for the last 7 days, sent when
 * a mailbox is over the bounce line (and as a summary on Mondays). Runs once per IST day however often it is called, and tries again on the
 * next call when nothing could be sent, so the timer calls it every 30 minutes through the morning (scripts/pg-cron/pkg-e-jobs.sql).
 */
export async function GET(req: Request) {
  if (!cronAuthorised(req)) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  const orgs = await prisma.organization.findMany({ select: { id: true } });
  const results = [];
  for (const org of orgs) results.push(await runAlert(DELIVERABILITY_SPEC, org.id));
  return NextResponse.json({ ranAt: new Date(), results });
}
