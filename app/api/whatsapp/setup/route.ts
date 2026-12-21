import { NextResponse } from 'next/server';
import { z } from 'zod';
import { requireWhatsAppSetup } from '@/lib/whatsapp/access';
import { providerSummary, updateProviderSettings } from '@/lib/whatsapp/providerConfig';
import { listOptOuts } from '@/lib/whatsapp/sends';
import { webhookStats } from '@/lib/whatsapp/webhook';
import { readJson, whatsappRoute } from '@/lib/whatsapp/errors';

export const dynamic = 'force-dynamic';

/** WhatsApp Setup (Super Admin): the connection, rates and defaults, the webhook state, the company-wide opted-out list. Never returns the key. */
export const GET = whatsappRoute(async () => {
  const session = await requireWhatsAppSetup();
  const [provider, hook, optOuts] = await Promise.all([providerSummary(session.organizationId), webhookStats(session.organizationId), listOptOuts(session.organizationId)]);
  return NextResponse.json({ provider, webhook: hook, optOuts });
});

const rate = z.number().min(0).max(1000);
const settingsSchema = z.object({
  endpoint: z.string().trim().url().max(300).refine((u) => u.startsWith('https://'), 'The address must start with https://').optional(),
  defaultUserName: z.string().trim().min(1).max(60).optional(),
  defaultSource: z.string().trim().max(80).nullable().optional(),
  rates: z.object({ MARKETING: rate.optional(), UTILITY: rate.optional(), AUTHENTICATION: rate.optional() }).optional(),
  gstPercent: z.number().min(0).max(50).optional(),
  repeatDays: z.number().int().min(0).max(90).optional(),
});

export const PUT = whatsappRoute(async (req) => {
  const session = await requireWhatsAppSetup();
  const patch = settingsSchema.parse(await readJson(req));
  return NextResponse.json({ provider: await updateProviderSettings(session.organizationId, session.userId, patch) });
});
