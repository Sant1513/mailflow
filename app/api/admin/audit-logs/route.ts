import { NextResponse } from 'next/server';
import { prisma } from '@/lib/db/client';
import { requireRole } from '@/lib/auth/session';
import { withErrorHandling } from '@/lib/api/respond';
import { Role } from '@prisma/client';
import { intParam } from '@/lib/api/paging';
import { istRange } from '@/lib/dates/istRange';
import { actionFilter, HOUSEKEEPING_ACTIONS } from '@/lib/audit/actions';

export const GET = withErrorHandling(async (req) => {
  const session = await requireRole([Role.SUPER_ADMIN]);
  const url = new URL(req.url);
  const page = intParam(url.searchParams.get('page'), 1);
  const pageSize = 50;

  // Filters
  const from       = url.searchParams.get('from');
  const to         = url.searchParams.get('to');
  const actorId    = url.searchParams.get('actorId');
  const action     = url.searchParams.get('action');
  const targetType = url.searchParams.get('targetType');
  const workspaceId = url.searchParams.get('workspaceId');
  // important (default) hides the automatic housekeeping rows, all shows everything, or one group (lib/audit/actions.ts)
  const view = url.searchParams.get('view');

  const where: any = { organizationId: session.organizationId };
  // India days, the To day in full (it used the server's own midnight before)
  if (from || to) where.createdAt = istRange(from, to);
  if (actorId === 'system') where.actorId = null;
  else if (actorId) where.actorId = actorId;
  // Choosing or typing an action shows exactly that action, even a housekeeping one; otherwise the view decides.
  if (action) where.action = { contains: action, mode: 'insensitive' };
  else { const f = actionFilter(view); if (f) where.action = f; }
  if (targetType) where.targetType = { contains: targetType, mode: 'insensitive' };
  // Workspace filter: scope to logs whose actor belongs to that workspace
  if (workspaceId) {
    const members = await prisma.workspaceMember.findMany({
      where: { workspaceId },
      select: { userId: true },
    });
    const ids = members.map((m) => m.userId);
    where.actorId = { in: ids };
  }

  // How many rows the default view leaves out (same filters), so the page can say so and offer them.
  const hiddenWhere = !action && (!view || view === 'important') ? { ...where, action: { in: HOUSEKEEPING_ACTIONS } } : null;
  const [logs, total, hidden] = await Promise.all([
    prisma.auditLog.findMany({
      where,
      orderBy: { createdAt: 'desc' },
      skip: (page - 1) * pageSize,
      take: pageSize,
      include: { actor: { select: { name: true, email: true } } },
    }),
    prisma.auditLog.count({ where }),
    hiddenWhere ? prisma.auditLog.count({ where: hiddenWhere }) : Promise.resolve(0),
  ]);

  // Also return distinct action types and users for filter dropdowns
  const [actions, users, workspaces] = await Promise.all([
    // grouped in SQL (Prisma's `distinct` would read every audit row into memory)
    prisma.auditLog.groupBy({ by: ['action'], where: { organizationId: session.organizationId }, orderBy: { action: 'asc' } }),
    prisma.user.findMany({
      where: { organizationId: session.organizationId },
      select: { id: true, name: true, email: true },
      orderBy: { name: 'asc' },
    }),
    prisma.workspace.findMany({
      where: { organizationId: session.organizationId },
      select: { id: true, name: true },
      orderBy: { name: 'asc' },
    }),
  ]);

  return NextResponse.json({
    logs,
    total,
    hidden,
    page,
    pageSize,
    meta: {
      actions: actions.map((a) => a.action),
      users,
      workspaces,
    },
  });
});
