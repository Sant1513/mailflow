import { NextResponse } from 'next/server';
import { requirePlacementReports, requirePlacementReportsAdmin } from '@/lib/placementReports/access';
import { PlacementReportError, placementReportsRoute } from '@/lib/placementReports/errors';
import { latestSnapshot, saveSnapshot } from '@/lib/placementReports/snapshot';
import { refreshIfStale } from '@/lib/placementReports/refresh';

export const maxDuration = 60;

export const dynamic = 'force-dynamic';

/** The newest data file of one report, for the report page. Student-level data: only for people with access, never cached by the browser or a proxy. */
export const GET = placementReportsRoute(async (_req, ctx) => {
  const session = await requirePlacementReports();
  await refreshIfStale(session.organizationId, ctx.params.slug!); // a backstop if the schedule has not run for hours; quiet on any problem
  const snap = await latestSnapshot(session.organizationId, ctx.params.slug!);
  if (!snap) throw new PlacementReportError('No data has been uploaded for this report yet.', 404);
  return NextResponse.json(snap.data, { headers: { 'Cache-Control': 'private, no-store' } });
});

/** Upload a new data file for one report (the raw JSON as the body). Super Admin only, audited; becomes what everyone sees at once. */
export const POST = placementReportsRoute(async (req, ctx) => {
  const session = await requirePlacementReportsAdmin();
  const info = await saveSnapshot(session, ctx.params.slug!, await req.text());
  return NextResponse.json(info, { status: 201 });
});
