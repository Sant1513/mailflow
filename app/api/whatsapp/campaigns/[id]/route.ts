import { NextResponse } from 'next/server';
import { requireWhatsApp, requireWhatsAppWriter } from '@/lib/whatsapp/access';
import { campaignHistory, getCampaignRow, saveCampaign, toView } from '@/lib/whatsapp/campaigns';
import { providerSummary } from '@/lib/whatsapp/providerConfig';
import { WhatsAppError, readJson, whatsappRoute } from '@/lib/whatsapp/errors';

export const dynamic = 'force-dynamic';

/** One campaign for the editor, with its History (every save). */
export const GET = whatsappRoute(async (_req, ctx) => {
  const session = await requireWhatsApp();
  const row = await getCampaignRow(session.organizationId, ctx.params.id!);
  if (!row) throw new WhatsAppError('Campaign not found', 404);
  const [history, provider] = await Promise.all([campaignHistory(session.organizationId, row.id), providerSummary(session.organizationId)]);
  return NextResponse.json({ campaign: toView(row), history: history ?? [], provider });
});

export const PUT = whatsappRoute(async (req, ctx) => {
  const session = await requireWhatsAppWriter();
  const campaign = await saveCampaign(session, ctx.params.id!, await readJson(req));
  return NextResponse.json({ campaign });
});
