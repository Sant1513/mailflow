import { NextResponse } from 'next/server';
import { prisma } from '@/lib/db/client';
import { requireSession } from '@/lib/auth/session';
import { withErrorHandling } from '@/lib/api/respond';
import { VISIBLE_CONVERSATION } from '@/lib/metrics/conversations';
import { inboxScope } from '@/lib/inbox/scope';

/**
 * Sender suggestions for the Inbox's sender filter: the people (addresses) the conversations in view are with, most conversations
 * first, narrowed by what has been typed. The same scope as the list (lib/inbox/scope.ts), so a suggestion always leads to rows.
 * One grouped query and one for the names, at most 15 rows back.
 */
export const GET = withErrorHandling(async (req) => {
  const session = await requireSession();
  const url = new URL(req.url);
  const { where: scopeWhere } = await inboxScope(session, url);
  const q = (url.searchParams.get('q') ?? '').trim().slice(0, 120);
  const has = q ? { contains: q, mode: 'insensitive' as const } : null;

  const groups = await prisma.conversation.groupBy({
    by: ['recipientEmail'],
    where: { AND: [scopeWhere, VISIBLE_CONVERSATION, ...(has ? [{ OR: [{ recipientEmail: has }, { contact: { name: has } }] }] : [])] },
    _count: { _all: true },
    orderBy: [{ _count: { recipientEmail: 'desc' } }, { recipientEmail: 'asc' }],
    take: 15,
  });
  const emails = groups.map((g) => g.recipientEmail);
  // The contact's name, when there is one (one row per address is enough).
  const named = emails.length
    ? await prisma.conversation.findMany({
        where: { AND: [scopeWhere, { recipientEmail: { in: emails } }, { contact: { name: { not: null } } }] },
        distinct: ['recipientEmail'],
        select: { recipientEmail: true, contact: { select: { name: true } } },
      })
    : [];
  const nameOf = new Map(named.map((r) => [r.recipientEmail, r.contact?.name ?? null]));
  return NextResponse.json({ senders: groups.map((g) => ({ email: g.recipientEmail, name: nameOf.get(g.recipientEmail) ?? null, count: g._count._all })) });
});
