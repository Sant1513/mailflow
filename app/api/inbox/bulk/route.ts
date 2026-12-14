import { NextResponse } from 'next/server';
import { z } from 'zod';
import { prisma } from '@/lib/db/client';
import { requireSession } from '@/lib/auth/session';
import { withErrorHandling } from '@/lib/api/respond';
import { ConversationStatus } from '@prisma/client';
import { audit } from '@/lib/audit/log';
import { requireCanWrite } from '@/lib/permissions/workspace';
import { teamScope } from '@/lib/conversations/access';
import { RESOLVED_STATUSES, resolvedAtFor } from '@/lib/conversations/resolution';

const bulkSchema = z.object({
  ids: z.array(z.string().cuid()).min(1).max(100),
  action: z.enum(['resolve', 'reopen', 'mark_read', 'mark_unread', 'assign', 'tag', 'untag']),
  assigneeId: z.string().cuid().optional().nullable(),
  tagName: z.string().min(1).max(100).optional(),
});

export const POST = withErrorHandling(async (req) => {
  const session = await requireSession();
  // Resolving, assigning and tagging change conversations: viewers and view-as are read-only.
  requireCanWrite(session);
  if (!session.workspaceId) return NextResponse.json({ error: 'No workspace.' }, { status: 403 });
  const workspaceId = session.workspaceId;
  const body = bulkSchema.parse(await req.json());

  // Own workspace only; admins also resolve / reopen / read / assign the replies of their organisation (not tags: those belong to a workspace).
  const team = teamScope(session);
  const teamActions = ['resolve', 'reopen', 'mark_read', 'mark_unread', 'assign'];
  const allowed = await prisma.conversation.findMany({
    where: { id: { in: body.ids }, ...(team && teamActions.includes(body.action) ? { OR: [{ workspaceId }, team] } : { workspaceId }) },
    select: { id: true },
  });
  const validIds = allowed.map((c) => c.id);
  if (!validIds.length) return NextResponse.json({ error: 'No valid conversations.' }, { status: 404 });

  let updated = 0;

  switch (body.action) {
    case 'resolve': {
      // Only the ones not resolved yet get a new resolvedAt (a CLOSED one stays CLOSED-and-timed as it was).
      const now = new Date();
      await prisma.conversation.updateMany({
        where: { id: { in: validIds }, status: { notIn: RESOLVED_STATUSES } },
        data: { status: ConversationStatus.RESOLVED, unread: false, ...resolvedAtFor(ConversationStatus.RESOLVED, null, now) },
      });
      await prisma.conversation.updateMany({
        where: { id: { in: validIds }, status: { in: RESOLVED_STATUSES } },
        data: { unread: false },
      });
      updated = validIds.length;
      break;
    }

    case 'reopen':
      await prisma.conversation.updateMany({
        where: { id: { in: validIds } },
        data: { status: ConversationStatus.OPEN, ...resolvedAtFor(ConversationStatus.OPEN) },
      });
      updated = validIds.length;
      break;

    case 'mark_read':
      await prisma.conversation.updateMany({
        where: { id: { in: validIds } },
        data: { unread: false },
      });
      updated = validIds.length;
      break;

    case 'mark_unread':
      await prisma.conversation.updateMany({
        where: { id: { in: validIds } },
        data: { unread: true },
      });
      updated = validIds.length;
      break;

    case 'assign':
      await prisma.conversation.updateMany({
        where: { id: { in: validIds } },
        data: { assigneeId: body.assigneeId ?? null },
      });
      updated = validIds.length;
      break;

    case 'tag': {
      if (!body.tagName) return NextResponse.json({ error: 'tagName required.' }, { status: 400 });
      const tag = await prisma.tag.upsert({
        where: { workspaceId_name: { workspaceId, name: body.tagName } },
        create: { workspaceId, name: body.tagName },
        update: {},
      });
      for (const id of validIds) {
        await prisma.conversationTag.upsert({
          where: { conversationId_tagId: { conversationId: id, tagId: tag.id } },
          create: { conversationId: id, tagId: tag.id },
          update: {},
        });
      }
      updated = validIds.length;
      break;
    }

    case 'untag': {
      if (!body.tagName) return NextResponse.json({ error: 'tagName required.' }, { status: 400 });
      const tag = await prisma.tag.findUnique({
        where: { workspaceId_name: { workspaceId, name: body.tagName } },
      });
      if (tag) {
        await prisma.conversationTag.deleteMany({
          where: { tagId: tag.id, conversationId: { in: validIds } },
        });
      }
      updated = validIds.length;
      break;
    }
  }

  await audit(session, 'INBOX_BULK_ACTION', {
    targetType: 'Conversation',
    metadata: { action: body.action, count: updated, ids: validIds },
  });

  return NextResponse.json({ ok: true, updated });
});
