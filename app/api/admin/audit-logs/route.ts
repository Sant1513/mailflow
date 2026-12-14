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

  // Every filter narrows the others (ADM-16): the workspace filter used to overwrite the actor filter,
  // so "actor X in workspace W" showed all of W. Dates are India days with the To day in full; `setHours`
  // on the server's own clock gave a different window on Vercel (UTC) and the laptop (IST).
  const and: any[] = [];
  const range = istRange(from, to);
  if (range.gte || range.lt) and.push({ createdAt: range });
  if (actorId === 'system') and.push({ actorId: null });
  else if (actorId) and.push({ actorId });
  if (action) and.push({ action: { contains: action, mode: 'insensitive' } });
  if (targetType) and.push({ targetType: { contains: targetType, mode: 'insensitive' } });
  // Workspace filter: logs whose actor belongs to that workspace (of this organisation).
  if (workspaceId) {
    const members = await prisma.workspaceMember.findMany({
      where: { workspaceId, workspace: { organizationId: session.organizationId } },
      select: { userId: true },
    });
    and.push({ actorId: { in: members.map((m) => m.userId) } });
  }
  const where: any = { organizationId: session.organizationId, ...(and.length ? { AND: and } : {}) };
  // Choosing or typing an action shows exactly that action, even a housekeeping one; otherwise the view decides (ADM-17).
  if (!action) { const f = actionFilter(view); if (f) where.action = f; }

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

  // Distinct action types, users and workspaces for the filter dropdowns: the page asks for them once
  // (meta=0 on later pages), not on every page turn.
  if (url.searchParams.get('meta') === '0') {
    return NextResponse.json({ logs, total, hidden, page, pageSize });
  }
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
