import { NextResponse } from 'next/server';
import { requirePlacementReports } from '@/lib/placementReports/access';
import { placementReportsRoute } from '@/lib/placementReports/errors';
import { refreshReport } from '@/lib/placementReports/refresh';

export const dynamic = 'force-dynamic';
export const maxDuration = 60;

/**
 * Read the sheet again now. Anyone with access may press it; a press within two minutes of the last refresh changes nothing, and two
 * presses at once run one refresh, so it cannot be used to hammer Google. Never changes who can see what.
 */
export const POST = placementReportsRoute(async (_req, ctx) => {
  const session = await requirePlacementReports();
  const result = await refreshReport(session.organizationId, ctx.params.slug!);
  return NextResponse.json(result, { headers: { 'Cache-Control': 'private, no-store' } });
});
