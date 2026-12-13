import { NextResponse } from 'next/server';
import { prisma } from '@/lib/db/client';
import { requireSession } from '@/lib/auth/session';
import { withErrorHandling } from '@/lib/api/respond';
import { audit } from '@/lib/audit/log';
import { requireCanWrite } from '@/lib/permissions/workspace';
import { accessFor, atLeast } from '@/lib/conversations/access';

export const DELETE = withErrorHandling(async (_req, { params }: { params: { id: string; noteId: string } }) => {
  const session = await requireSession();
  // Read-only under "view as" (ADM-11): no deleting a note as the workspace owner.
  requireCanWrite(session);

  const note = await prisma.internalNote.findUnique({
    where: { id: params.noteId },
    include: { conversation: { select: { workspaceId: true, ownerId: true, assigneeId: true } } },
  });
  if (!note || !atLeast(await accessFor(session, note.conversation), 'WORK')) {
    return NextResponse.json({ error: 'Not found' }, { status: 404 });
  }
  if (note.authorId !== session.userId && session.role !== 'ADMIN' && session.role !== 'SUPER_ADMIN') {
    return NextResponse.json({ error: 'Only the author or an admin can delete a note.' }, { status: 403 });
  }

  await prisma.internalNote.delete({ where: { id: params.noteId } });
  await audit(session, 'CONVERSATION_NOTE_DELETE', { targetType: 'InternalNote', targetId: params.noteId });

  return NextResponse.json({ ok: true });
});
