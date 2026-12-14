import { NextResponse } from 'next/server';
import { z } from 'zod';
import { prisma } from '@/lib/db/client';
import { requireSession } from '@/lib/auth/session';
import { withErrorHandling } from '@/lib/api/respond';
import { loadConversationForSession } from '@/lib/conversations/access';

const schema = z.object({ read: z.boolean().default(true) });

/**
 * §52 read state. Opening a conversation clears its unread flag and the
 * unreadReply flag on every linked record, so the grid and the inbox badge
 * agree. Not audited — reading is not a state change worth a trail.
 */
export const POST = withErrorHandling(async (req, { params }: { params: { id: string } }) => {
  const session = await requireSession();
  const conversation = await loadConversationForSession(session, params.id);
  if (!conversation) return NextResponse.json({ error: 'Not found' }, { status: 404 });

  // "View as" is read-only (ADM-10): a Super Admin looking at someone's inbox must not clear the
  // owner's unread flags. The page posts this on open, so answer "unchanged" rather than an error.
  if (session.viewingAs) return NextResponse.json({ ok: true, unchanged: true });

  const { read } = schema.parse(await req.json().catch(() => ({})));
  // Read/unread is the owner's inbox state: a teammate only viewing (or working an assigned
  // conversation from another inbox) doesn't clear the owner's unread badge.
  if (conversation.access === 'VIEW' || conversation.access === 'WORK') return NextResponse.json({ ok: true, unchanged: true });

  await prisma.$transaction([
    prisma.conversation.update({ where: { id: conversation.id }, data: { unread: !read } }),
    prisma.conversationMessage.updateMany({
      where: { conversationId: conversation.id, direction: 'INBOUND' },
      data: { isRead: read },
    }),
    prisma.record.updateMany({
      where: { contactId: conversation.contactId },
      data: { unreadReply: !read },
    }),
  ]);

  return NextResponse.json({ ok: true, unread: !read });
});
