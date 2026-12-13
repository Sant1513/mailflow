import { NextResponse } from 'next/server';
import { prisma } from '@/lib/db/client';
import { cronAuthorised } from '@/lib/cron/auth';
import { EXCEPTIONS_SPEC } from '@/lib/scheduled/exceptions';
import { runAlert } from '@/lib/scheduled/runAlert';

export const maxDuration = 60;
export const dynamic = 'force-dynamic';

/**
 * The exceptions report (lib/scheduled/exceptions.ts): sends stuck or paused, approvals waiting, mailboxes not read, reports that did not
 * arrive. Sent only when there is something to say. Once per IST day however often it is called; retried on the next call when nothing
 * could be sent (scripts/pg-cron/pkg-e-jobs.sql calls it every 30 minutes through the morning).
 */
export async function GET(req: Request) {
  if (!cronAuthorised(req)) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  const orgs = await prisma.organization.findMany({ select: { id: true } });
  const results = [];
  for (const org of orgs) results.push(await runAlert(EXCEPTIONS_SPEC, org.id));
  return NextResponse.json({ ranAt: new Date(), results });
}
