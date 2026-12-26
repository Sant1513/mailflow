import { NextResponse } from 'next/server';
import { z } from 'zod';
import { prisma } from '@/lib/db/client';
import { requireSession } from '@/lib/auth/session';
import { withErrorHandling } from '@/lib/api/respond';
import { requireCanWrite } from '@/lib/permissions/workspace';
import { audit } from '@/lib/audit/log';
import { loadConversationForSession } from '@/lib/conversations/access';
import { isReplyIntent } from '@/lib/ai/intentFix';

/**
 * A person's check of the AI's label on a reply: "right" (the same label) or "wrong, it is this" (another label), or `null` to take the
 * check back. The AI's own label stays in aiIntent; the person's goes in aiIntentFixed (lib/ai/intentFix.ts), so how often the AI is wrong
 * can be counted. It only fixes the record: nothing is reopened, reassigned, tagged or answered.
 */
const bodySchema = z.object({ messageId: z.string().min(1).max(60), intent: z.string().max(40).nullable() });

export const POST = withErrorHandling(async (req, { params }: { params: { id: string } }) => {
  const session = await requireSession();
  requireCanWrite(session);
  const conversation = await loadConversationForSession(session, params.id, 'WORK');
  if (!conversation) return NextResponse.json({ error: 'Not found' }, { status: 404 });
  const { messageId, intent } = bodySchema.parse(await req.json());
  if (intent !== null && !isReplyIntent(intent)) return NextResponse.json({ error: 'That is not one of the reply labels.' }, { status: 400 });

  const message = await prisma.conversationMessage.findFirst({
    where: { id: messageId, conversationId: conversation.id, direction: 'INBOUND' },
    select: { id: true, aiIntent: true, aiIntentFixed: true },
  });
  if (!message) return NextResponse.json({ error: 'Not found' }, { status: 404 });

  await prisma.conversationMessage.update({
    where: { id: message.id },
    data: intent === null ? { aiIntentFixed: null, aiIntentFixedById: null, aiIntentFixedAt: null } : { aiIntentFixed: intent, aiIntentFixedById: session.userId, aiIntentFixedAt: new Date() },
  });
  await audit(session, 'REPLY_LABEL_CHECK', {
    targetType: 'ConversationMessage',
    targetId: message.id,
    metadata: { ai: message.aiIntent, was: message.aiIntentFixed, now: intent, verdict: intent === null ? 'cleared' : intent === message.aiIntent ? 'right' : 'wrong' },
  });
  return NextResponse.json({ ok: true, intent });
});
