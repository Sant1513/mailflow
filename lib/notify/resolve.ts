import { CampaignStatus, Role } from '@prisma/client';
import { prisma } from '@/lib/db/client';
import type { AppSession } from '@/lib/auth/session';
import { reviewScope } from '@/lib/permissions/reviewer';

/**
 * Notifications that stop being true on their own (audit ADM-20): "Approval requested" is only worth an unread
 * badge while something is still waiting for this person. 96 of them stayed unread with 0 requests pending, and the
 * bell sat on "99+". This marks a person's unread APPROVAL_REQUESTED notifications read once nothing is pending in
 * the scope they review. It never touches other kinds, and never marks anything read while a request is waiting.
 * Returns how many it resolved.
 */
export async function resolveStaleApprovalNotifications(session: Pick<AppSession, 'userId' | 'role'> & AppSession): Promise<number> {
  const unread = await prisma.notification.count({ where: { userId: session.userId, read: false, type: 'APPROVAL_REQUESTED' } });
  if (!unread) return 0;
  let pending = 0;
  if (session.role === Role.ADMIN || session.role === Role.SUPER_ADMIN) {
    const scope = await reviewScope(session);
    pending = await prisma.campaign.count({ where: { ...scope, status: CampaignStatus.PENDING_APPROVAL } });
  }
  if (pending > 0) return 0;
  const done = await prisma.notification.updateMany({ where: { userId: session.userId, read: false, type: 'APPROVAL_REQUESTED' }, data: { read: true } });
  return done.count;
}
