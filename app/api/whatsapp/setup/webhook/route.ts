import { NextResponse } from 'next/server';
import { requireWhatsAppSetup } from '@/lib/whatsapp/access';
import { rotateWebhookToken } from '@/lib/whatsapp/providerConfig';
import { whatsappRoute } from '@/lib/whatsapp/errors';
import { appBaseUrl } from '@/lib/app-url';

export const dynamic = 'force-dynamic';

/**
 * Makes a new delivery-status address (the old one stops working). The address, with its secret token, is shown ONCE in the answer and is kept
 * only as a hash: paste it into AiSensy's webhook settings straight away.
 */
export const POST = whatsappRoute(async () => {
  const session = await requireWhatsAppSetup();
  const token = await rotateWebhookToken(session.organizationId, session.userId);
  return NextResponse.json({ url: `${appBaseUrl().replace(/\/+$/, '')}/api/webhooks/whatsapp?token=${token}` });
});
