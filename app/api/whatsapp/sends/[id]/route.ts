import { NextResponse } from 'next/server';
import { z } from 'zod';
import { requireWhatsApp, requireWhatsAppWriter } from '@/lib/whatsapp/access';
import { renameSend, sendDetail } from '@/lib/whatsapp/sends';
import { nudgeWhatsAppSend } from '@/lib/whatsapp/worker';
import { WhatsAppError, readJson, whatsappRoute } from '@/lib/whatsapp/errors';

export const dynamic = 'force-dynamic';

/** One send: header facts, the funnel counts, why rows did not go, the money. The detail page polls this while the send runs. */
export const GET = whatsappRoute(async (_req, ctx) => {
  const session = await requireWhatsApp();
  const detail = await sendDetail(session, ctx.params.id!);
  if (!detail) throw new WhatsAppError('Send not found', 404);
  // A running send that nobody is working on gets a fresh run (in the background).
  if (detail.status === 'SENDING') void nudgeWhatsAppSend(detail.id);
  return NextResponse.json(detail);
});

/** Rename (audited). */
export const PATCH = whatsappRoute(async (req, ctx) => {
  const session = await requireWhatsAppWriter();
  const { name } = z.object({ name: z.string().max(200) }).parse(await readJson(req));
  return NextResponse.json({ name: await renameSend(session, ctx.params.id!, name) });
});
