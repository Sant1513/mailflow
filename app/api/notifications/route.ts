import { NextResponse } from 'next/server';
import { z } from 'zod';
import { prisma } from '@/lib/db/client';
import { requireSession } from '@/lib/auth/session';
import { withErrorHandling } from '@/lib/api/respond';
import { intParam } from '@/lib/api/paging';
import { resolveStaleApprovalNotifications } from '@/lib/notify/resolve';

/** §87 notification centre: the caller's own notifications, newest first. */
export const GET = withErrorHandling(async (req) => {
  const session = await requireSession({ allowLocked: true }); // the bell stays readable on the lock screen
  const url = new URL(req.url);
  const limit = intParam(url.searchParams.get('limit'), 20, 1, 50);
  // "Approval requested" stops counting as unread once nothing is waiting for this person (ADM-20).
  await resolveStaleApprovalNotifications(session).catch(() => 0);
  const [items, unread, byType] = await Promise.all([
    prisma.notification.findMany({ where: { userId: session.userId }, orderBy: { createdAt: 'desc' }, take: limit }),
    prisma.notification.count({ where: { userId: session.userId, read: false } }),
    // How many unread of each kind, so "mark all of this kind read" can say how many it will clear (ADM-20)
    prisma.notification.groupBy({ by: ['type'], where: { userId: session.userId, read: false }, _count: { _all: true } }),
  ]);
  return NextResponse.json({ notifications: items, unread, unreadByType: Object.fromEntries(byType.map((t) => [t.type, t._count._all])) });
});

const markSchema = z.object({
  ids: z.array(z.string().min(1)).max(200).optional(),
  all: z.boolean().optional(),
  /** Mark every unread notification of this kind read (for example NEW_REPLY): "mark all" per type. */
  type: z.string().min(1).max(60).optional(),
});

/** Mark notifications read — only the caller's own rows can ever be touched. */
export const POST = withErrorHandling(async (req) => {
  const session = await requireSession({ allowLocked: true });
  const body = markSchema.parse(await req.json());
  const result = await prisma.notification.updateMany({
    where: { userId: session.userId, read: false, ...(body.all ? {} : body.type ? { type: body.type } : { id: { in: body.ids ?? [] } }) },
    data: { read: true },
  });
  const unread = await prisma.notification.count({ where: { userId: session.userId, read: false } });
  return NextResponse.json({ marked: result.count, unread });
});
