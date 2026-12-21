import { NextResponse } from 'next/server';
import { requireWhatsAppWriter } from '@/lib/whatsapp/access';
import { sendTestMessage } from '@/lib/whatsapp/sends';
import { readJson, whatsappRoute } from '@/lib/whatsapp/errors';
import { allowRequest } from '@/lib/api/throttle';
import { WhatsAppError } from '@/lib/whatsapp/errors';

export const dynamic = 'force-dynamic';
export const maxDuration = 60;

/**
 * "Test it": one real message to a number the person types. A real send, at the normal rate, marked Test. If AiSensy accepts it, the campaign
 * becomes Ready. A person may send at most 10 tests a minute.
 */
export const POST = whatsappRoute(async (req, ctx) => {
  const session = await requireWhatsAppWriter();
  if (!allowRequest(`wa-test:${session.userId}`, 10, 60_000)) throw new WhatsAppError('Too many tests in a minute. Wait a little.', 429);
  const body = (await readJson(req)) as Record<string, unknown>;
  const result = await sendTestMessage(session, { ...body, campaignId: ctx.params.id });
  return NextResponse.json(result, { status: result.ok ? 200 : 422 });
});
