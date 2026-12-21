import { NextResponse } from 'next/server';
import { z } from 'zod';
import { requireWhatsAppWriter } from '@/lib/whatsapp/access';
import { cancelSend, pauseSendByPerson, resumeSend, retryFailed, sendAgainUncertain } from '@/lib/whatsapp/sends';
import { readJson, whatsappRoute } from '@/lib/whatsapp/errors';

export const dynamic = 'force-dynamic';

const bodySchema = z.object({
  action: z.enum(['pause', 'resume', 'cancel', 'retry-failed', 'send-again']),
  /** For send-again: only these rows ("Check needed"); absent = all of them. */
  rowIds: z.array(z.string()).max(500).optional(),
});

/** Pause, resume, cancel, retry the failed ones, or send the "Check needed" ones again (after looking in the AiSensy report). */
export const POST = whatsappRoute(async (req, ctx) => {
  const session = await requireWhatsAppWriter();
  const { action, rowIds } = bodySchema.parse(await readJson(req));
  const id = ctx.params.id!;
  let changed: number | undefined;
  if (action === 'pause') await pauseSendByPerson(session, id);
  else if (action === 'resume') await resumeSend(session, id);
  else if (action === 'cancel') await cancelSend(session, id);
  else if (action === 'retry-failed') changed = await retryFailed(session, id);
  else changed = await sendAgainUncertain(session, id, rowIds);
  return NextResponse.json({ ok: true, ...(changed !== undefined ? { rows: changed } : {}) });
});
