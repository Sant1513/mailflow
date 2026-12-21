import { NextResponse } from 'next/server';
import { requireWhatsAppSetup } from '@/lib/whatsapp/access';
import { checkKey } from '@/lib/whatsapp/keyCheck';
import { whatsappRoute } from '@/lib/whatsapp/errors';
import { allowRequest } from '@/lib/api/throttle';
import { WhatsAppError } from '@/lib/whatsapp/errors';

export const dynamic = 'force-dynamic';

/** "Check key (sends nothing)": asks AiSensy about a campaign that cannot exist. Only when a Super Admin presses the button. */
export const POST = whatsappRoute(async () => {
  const session = await requireWhatsAppSetup();
  if (!allowRequest(`wa-keycheck:${session.userId}`, 6, 60_000)) throw new WhatsAppError('Wait a little before checking again.', 429);
  return NextResponse.json(await checkKey(session.organizationId));
});
