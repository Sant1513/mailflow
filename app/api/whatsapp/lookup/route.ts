import { NextResponse } from 'next/server';
import { requireWhatsApp } from '@/lib/whatsapp/access';
import { lookupPhone } from '@/lib/whatsapp/sends';
import { whatsappRoute } from '@/lib/whatsapp/errors';

export const dynamic = 'force-dynamic';

/** "Look up a person": every WhatsApp message ever sent to one number, from which send, and what happened. */
export const GET = whatsappRoute(async (req) => {
  const session = await requireWhatsApp();
  return NextResponse.json(await lookupPhone(session, new URL(req.url).searchParams.get('phone') ?? ''));
});
