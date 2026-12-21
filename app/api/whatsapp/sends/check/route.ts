import { NextResponse } from 'next/server';
import { requireWhatsApp } from '@/lib/whatsapp/access';
import { checkInputSchema, checkSheet } from '@/lib/whatsapp/sends';
import { readJson, whatsappRoute } from '@/lib/whatsapp/errors';

export const dynamic = 'force-dynamic';
export const maxDuration = 60;

/** The check step: every pasted row as the final message, or why it will not go. Writes nothing and sends nothing. */
export const POST = whatsappRoute(async (req) => {
  const session = await requireWhatsApp();
  const input = checkInputSchema.parse(await readJson(req));
  return NextResponse.json(await checkSheet(session, input));
});
