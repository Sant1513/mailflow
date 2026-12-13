import { NextResponse } from 'next/server';
import { Role } from '@prisma/client';
import { requireRole } from '@/lib/auth/session';
import { withErrorHandling } from '@/lib/api/respond';
import { scheduledOverview } from '@/lib/scheduled/overview';

/**
 * Super Admin → Scheduled reports (dashboard audit INS-10): is each scheduled report and alert doing its job, the latest runs
 * (one row per report and day, retries update the row), and any report that is on with nobody to send it to.
 */
export const dynamic = 'force-dynamic';

export const GET = withErrorHandling(async () => {
  const session = await requireRole([Role.SUPER_ADMIN]);
  return NextResponse.json(await scheduledOverview(session.organizationId));
});
