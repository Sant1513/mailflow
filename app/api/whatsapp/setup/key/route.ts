import { NextResponse } from 'next/server';
import { z } from 'zod';
import { requireWhatsAppSetup } from '@/lib/whatsapp/access';
import { providerSummary, saveProviderKey } from '@/lib/whatsapp/providerConfig';
import { readJson, whatsappRoute } from '@/lib/whatsapp/errors';

export const dynamic = 'force-dynamic';

/** Saves or replaces the AiSensy key (write-only: the answer says "connected, ends in ...", never the key). Super Admin only. */
export const POST = whatsappRoute(async (req) => {
  const session = await requireWhatsAppSetup();
  const { key } = z.object({ key: z.string().max(4000) }).parse(await readJson(req));
  await saveProviderKey(session.organizationId, session.userId, key);
  return NextResponse.json({ provider: await providerSummary(session.organizationId) });
});
