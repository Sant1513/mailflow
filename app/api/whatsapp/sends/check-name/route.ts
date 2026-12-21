import { NextResponse } from 'next/server';
import { requireWhatsApp } from '@/lib/whatsapp/access';
import { checkName } from '@/lib/whatsapp/sends';
import { whatsappRoute } from '@/lib/whatsapp/errors';

export const dynamic = 'force-dynamic';

/** The send-name box, live: free, too short, or already used (and by whom). */
export const GET = whatsappRoute(async (req) => {
  const session = await requireWhatsApp();
  return NextResponse.json(await checkName(session, new URL(req.url).searchParams.get('name') ?? ''));
});
