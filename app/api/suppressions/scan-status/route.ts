import { NextResponse } from 'next/server';
import { isSuperAdmin, requireSession } from '@/lib/auth/session';
import { withErrorHandling } from '@/lib/api/respond';
import { scanStatus } from '@/lib/email/bounceScan';

export const dynamic = 'force-dynamic';

/**
 * How well the bounce scan is covering the organisation's mailboxes (shown on the Suppression List page).
 * A super admin also gets one line per mailbox (owner, last synced, notices read, error) and `canSync`.
 * Everyone else sees the organisation's totals and only their OWN mailboxes by address; other people's
 * failing or disconnected mailboxes come as a count (ADM-26: the list used to name every colleague's address).
 */
export const GET = withErrorHandling(async () => {
  const session = await requireSession();
  const admin = isSuperAdmin(session);
  const status = await scanStatus(session.organizationId, Date.now(), { mailboxes: admin, viewerUserId: admin ? undefined : session.userId });
  return NextResponse.json({ ...status, canSync: admin });
});
