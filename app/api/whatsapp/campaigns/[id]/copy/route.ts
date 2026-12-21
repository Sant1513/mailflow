import { NextResponse } from 'next/server';
import { requireWhatsAppWriter } from '@/lib/whatsapp/access';
import { copyCampaign } from '@/lib/whatsapp/campaigns';
import { whatsappRoute } from '@/lib/whatsapp/errors';

export const dynamic = 'force-dynamic';

/** "Copy of X": a new campaign (Not tested yet) with the same words and mapping; an own key is never copied. */
export const POST = whatsappRoute(async (_req, ctx) => {
  const session = await requireWhatsAppWriter();
  return NextResponse.json({ campaign: await copyCampaign(session, ctx.params.id!) }, { status: 201 });
});
