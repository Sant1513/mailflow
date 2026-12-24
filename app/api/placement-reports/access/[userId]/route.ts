import { NextResponse } from 'next/server';
import { z } from 'zod';
import { Role } from '@prisma/client';
import { requireRole } from '@/lib/auth/session';
import { setPlacementReportsAccess } from '@/lib/placementReports/access';
import { PlacementReportError, placementReportsRoute } from '@/lib/placementReports/errors';

export const dynamic = 'force-dynamic';

/** Users page: switch Placement Reports on or off for one person. Super Admin only, audited. */
export const PUT = placementReportsRoute(async (req, ctx) => {
  const session = await requireRole([Role.SUPER_ADMIN]);
  let body: unknown;
  try {
    body = await req.json();
  } catch {
    throw new PlacementReportError('The request body must be JSON.');
  }
  const { enabled } = z.object({ enabled: z.boolean() }).parse(body);
  return NextResponse.json(await setPlacementReportsAccess(session, ctx.params.userId!, enabled));
});
