import { NextResponse } from 'next/server';
import { z } from 'zod';
import { requirePlacementReportsAdmin } from '@/lib/placementReports/access';
import { PlacementReportError, placementReportsRoute } from '@/lib/placementReports/errors';
import { connectSource, disconnectSource, getSource, sheetsAccounts } from '@/lib/placementReports/source';
import { refreshReport } from '@/lib/placementReports/refresh';

export const dynamic = 'force-dynamic';
export const maxDuration = 60;

/** The connected sheet and the Google accounts that could read one. Super Admin only. */
export const GET = placementReportsRoute(async (_req, ctx) => {
  const session = await requirePlacementReportsAdmin();
  return NextResponse.json({ source: await getSource(session.organizationId, ctx.params.slug!), accounts: await sheetsAccounts(session.organizationId) });
});

/** Connect a report to a sheet (a link and a connected Google account) and read it once. Super Admin only, audited. */
export const POST = placementReportsRoute(async (req, ctx) => {
  const session = await requirePlacementReportsAdmin();
  let body: unknown;
  try {
    body = await req.json();
  } catch {
    throw new PlacementReportError('The request body must be JSON.');
  }
  const { url, accountId } = z.object({ url: z.string().min(10), accountId: z.string().min(1) }).parse(body);
  const source = await connectSource(session, ctx.params.slug!, url, accountId);
  const refresh = await refreshReport(session.organizationId, ctx.params.slug!, { force: true });
  return NextResponse.json({ source: (await getSource(session.organizationId, ctx.params.slug!)) ?? source, refresh });
});

/** Disconnect the sheet: the report keeps the data it has and stops refreshing. */
export const DELETE = placementReportsRoute(async (_req, ctx) => {
  const session = await requirePlacementReportsAdmin();
  await disconnectSource(session, ctx.params.slug!);
  return NextResponse.json({ ok: true });
});
