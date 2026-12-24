import { Role } from '@prisma/client';
import { prisma } from '@/lib/db/client';
import { ForbiddenError, requireSession, type AppSession } from '@/lib/auth/session';
import { audit } from '@/lib/audit/log';
import { PlacementReportError } from '@/lib/placementReports/errors';

/**
 * Who may open Placement Reports: a Super Admin always; anyone else (Admin, Operator or Viewer) only when a Super Admin switched it on for them
 * on the Users page (PlacementReportAccess). Off by default, so nobody sees student-level placement data by accident. The reports only read,
 * so a Viewer can be given them too. Every page and API route asks here: a hidden menu is not protection.
 */
export async function hasPlacementReportsAccess(user: { userId: string; role: string; status?: string }): Promise<boolean> {
  if (user.status && user.status !== 'ACTIVE') return false;
  if (user.role === Role.SUPER_ADMIN) return true;
  const row = await prisma.placementReportAccess.findUnique({ where: { userId: user.userId }, select: { id: true } });
  return !!row;
}

/** Reading a report and its data: anyone with access, also while a Super Admin views another workspace. */
export async function requirePlacementReports(): Promise<AppSession> {
  const session = await requireSession();
  if (!(await hasPlacementReportsAccess(session))) throw new ForbiddenError('Placement Reports is not switched on for you. Ask a Super Admin.');
  return session;
}

/** Uploading a report's data: Super Admin only, and not while viewing as another user. */
export async function requirePlacementReportsAdmin(): Promise<AppSession> {
  const session = await requireSession();
  if (session.role !== Role.SUPER_ADMIN) throw new ForbiddenError('Only a Super Admin can upload report data.');
  if (session.viewingAs) throw new ForbiddenError('Read-only while viewing as another user.');
  return session;
}

/** Super Admin's switch on the Users page: gives one person Placement Reports, or takes it away. Audited. A Super Admin always has it. */
export async function setPlacementReportsAccess(session: AppSession, userId: string, enabled: boolean): Promise<{ enabled: boolean }> {
  const target = await prisma.user.findUnique({ where: { id: userId }, select: { id: true, organizationId: true, role: true } });
  if (!target || target.organizationId !== session.organizationId) throw new PlacementReportError('Not found', 404);
  if (target.role === Role.SUPER_ADMIN) throw new PlacementReportError('A Super Admin always has Placement Reports.', 409);
  if (enabled) {
    await prisma.placementReportAccess.upsert({ where: { userId }, update: {}, create: { organizationId: session.organizationId, userId, grantedById: session.userId } });
  } else {
    await prisma.placementReportAccess.deleteMany({ where: { userId } });
  }
  await audit(session, enabled ? 'PLACEMENT_REPORTS_ACCESS_GRANTED' : 'PLACEMENT_REPORTS_ACCESS_REVOKED', { targetType: 'User', targetId: userId, metadata: { role: target.role } });
  return { enabled };
}

/** Who has it switched on, for the Users page. */
export async function placementReportsAccessIds(organizationId: string): Promise<Set<string>> {
  const rows = await prisma.placementReportAccess.findMany({ where: { organizationId }, select: { userId: true } });
  return new Set(rows.map((r) => r.userId));
}
