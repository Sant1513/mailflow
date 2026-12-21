import { NextResponse } from 'next/server';
import { requireWhatsApp, requireWhatsAppWriter } from '@/lib/whatsapp/access';
import { campaignUsage, listCampaigns, saveCampaign } from '@/lib/whatsapp/campaigns';
import { providerSummary } from '@/lib/whatsapp/providerConfig';
import { readJson, whatsappRoute } from '@/lib/whatsapp/errors';

export const dynamic = 'force-dynamic';

/** WhatsApp Sender → Campaigns: the saved setups (GET) and a new one (POST). Nothing here ever returns a key. */
export const GET = whatsappRoute(async (req) => {
  const session = await requireWhatsApp();
  const includeArchived = new URL(req.url).searchParams.get('archived') === '1';
  const [campaigns, usage, provider] = await Promise.all([listCampaigns(session.organizationId, { includeArchived }), campaignUsage(session.organizationId), providerSummary(session.organizationId)]);
  return NextResponse.json({ campaigns: campaigns.map((c) => ({ ...c, usage: usage.get(c.id) ?? { sends: 0, lastAt: null } })), provider });
});

export const POST = whatsappRoute(async (req) => {
  const session = await requireWhatsAppWriter();
  const campaign = await saveCampaign(session, null, await readJson(req));
  return NextResponse.json({ campaign }, { status: 201 });
});
