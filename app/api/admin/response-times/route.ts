import { NextResponse } from 'next/server';
import { requireSession } from '@/lib/auth/session';
import { withErrorHandling } from '@/lib/api/respond';
import { parseDays } from '@/lib/analytics/metrics';
import { windowStart } from '@/lib/analytics/series';
import { responseTimesByAssignee } from '@/lib/metrics/responseTimes';

/** §140 per-user first response for super admin, on the shared human-inbound definition (lib/metrics/responseTimes.ts). */
export const GET = withErrorHandling(async (req) => {
  const session = await requireSession();
  if (session.role !== 'SUPER_ADMIN') {
    return NextResponse.json({ error: 'Super admin only' }, { status: 403 });
  }

  const url = new URL(req.url);
  const days = parseDays(url.searchParams.get('days') ?? undefined, 30);
  const rows = await responseTimesByAssignee({ organizationId: session.organizationId }, { from: windowStart(days) });

  return NextResponse.json({ rows, days });
});
