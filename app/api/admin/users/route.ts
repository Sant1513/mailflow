import { NextResponse } from 'next/server';
import { prisma } from '@/lib/db/client';
import { requireRole } from '@/lib/auth/session';
import { withErrorHandling } from '@/lib/api/respond';
import { audit } from '@/lib/audit/log';
import { Role } from '@prisma/client';
import { whatsAppAccessIds } from '@/lib/whatsapp/access';
import { placementReportsAccessIds } from '@/lib/placementReports/access';

export const GET = withErrorHandling(async () => {
  const session = await requireRole([Role.SUPER_ADMIN]);

  const users = await prisma.user.findMany({
    where: { organizationId: session.organizationId },
    orderBy: { createdAt: 'asc' },
    include: {
      orgUnit: { select: { id: true, name: true } },
      ownedWorkspaces: {
        include: { _count: { select: { contacts: true, campaigns: true } } },
      },
    },
  });

  const withWhatsApp = await whatsAppAccessIds(session.organizationId);
  const withReports = await placementReportsAccessIds(session.organizationId);

  await audit(session, 'ADMIN_VIEW', { targetType: 'UserList' });

  return NextResponse.json({
    users: users.map((u) => ({
      id: u.id,
      name: u.name,
      email: u.email,
      role: u.role,
      status: u.status,
      lastLoginAt: u.lastLoginAt,
      slackUserId: u.slackUserId,
      /** WhatsApp Sender: 'always' (Super Admin), 'never' (Viewer), else on/off as switched here. */
      whatsapp: u.role === Role.SUPER_ADMIN ? 'always' : u.role === Role.VIEWER ? 'never' : withWhatsApp.has(u.id) ? 'on' : 'off',
      /** Placement Reports: 'always' (Super Admin), else on/off as switched here (a Viewer can be given it: the reports only read). */
      reports: u.role === Role.SUPER_ADMIN ? 'always' : withReports.has(u.id) ? 'on' : 'off',
      orgUnit: u.orgUnit,
      workspace: u.ownedWorkspaces[0]
        ? {
            id: u.ownedWorkspaces[0].id,
            name: u.ownedWorkspaces[0].name,
            contacts: u.ownedWorkspaces[0]._count.contacts,
            campaigns: u.ownedWorkspaces[0]._count.campaigns,
          }
        : null,
    })),
  });
});
