import { NextResponse } from 'next/server';
import { prisma } from '@/lib/db/client';
import { requireSession } from '@/lib/auth/session';
import { withErrorHandling } from '@/lib/api/respond';
import { Role } from '@prisma/client';

/**
 * People for assignee pickers: a Super Admin (who runs the platform) sees everyone; everyone else sees
 * only their own team (OrgUnit). A Neev Labs operator used to get all 27 Masai staff in the list (ADM-13).
 */
export const GET = withErrorHandling(async () => {
  const session = await requireSession();
  const team = session.role === Role.SUPER_ADMIN ? {} : session.orgUnitId ? { orgUnitId: session.orgUnitId } : { id: session.userId };
  const members = await prisma.user.findMany({
    where: { organizationId: session.organizationId, status: 'ACTIVE', ...team },
    select: { id: true, name: true, email: true },
    orderBy: { name: 'asc' },
  });
  return NextResponse.json({ members });
});
