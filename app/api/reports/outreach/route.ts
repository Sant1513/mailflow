import { NextResponse } from 'next/server';
import { Role } from '@prisma/client';
import { requireRole } from '@/lib/auth/session';
import { withErrorHandling } from '@/lib/api/respond';
import { istRange } from '@/lib/dates/istRange';
import { outreachReport } from '@/lib/outreach/report';

/**
 * GET /api/reports/outreach — Campaigns, Quick Send and Recruiter Bulk Send on one set of definitions and the send ledger
 * (lib/outreach/report.ts). Admins and Super Admins only (it names senders and mailboxes).
 *   from=YYYY-MM-DD&to=YYYY-MM-DD  IST days, inclusive (default: the last 30 days)
 *   scope=org                      the whole organisation (Super Admin only); otherwise the person's own workspace
 * The scope comes from the session, never from the request.
 */
export const dynamic = 'force-dynamic';
export const maxDuration = 30;

export const GET = withErrorHandling(async (req) => {
  const session = await requireRole([Role.SUPER_ADMIN, Role.ADMIN]);
  const q = new URL(req.url).searchParams;
  const wantsOrg = q.get('scope') === 'org';
  if (wantsOrg && session.role !== Role.SUPER_ADMIN) return NextResponse.json({ error: 'Only a Super Admin can see the whole organisation.' }, { status: 403 });
  if (!wantsOrg && !session.workspaceId) return NextResponse.json({ error: 'No workspace is attached to your account.' }, { status: 400 });

  const now = new Date();
  const r = istRange(q.get('from'), q.get('to'));
  const to = r.lt ?? now;
  const from = r.gte ?? new Date(to.getTime() - 30 * 86_400_000);
  if (from.getTime() >= to.getTime()) return NextResponse.json({ error: 'The start date is after the end date.' }, { status: 400 });

  const scope = wantsOrg ? { organizationId: session.organizationId } : { organizationId: session.organizationId, workspaceId: session.workspaceId };
  return NextResponse.json({ ...(await outreachReport(scope, { from, to }, now)), canSeeOrganisation: session.role === Role.SUPER_ADMIN });
});
