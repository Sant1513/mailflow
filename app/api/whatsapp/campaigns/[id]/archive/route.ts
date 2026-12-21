import { NextResponse } from 'next/server';
import { requireWhatsAppWriter } from '@/lib/whatsapp/access';
import { archiveCampaign, restoreCampaign } from '@/lib/whatsapp/campaigns';
import { whatsappRoute } from '@/lib/whatsapp/errors';

export const dynamic = 'force-dynamic';

/** Used campaigns are archived, never deleted, so old sends keep their meaning. `?restore=1` brings one back. */
export const POST = whatsappRoute(async (req, ctx) => {
  const session = await requireWhatsAppWriter();
  if (new URL(req.url).searchParams.get('restore') === '1') await restoreCampaign(session, ctx.params.id!);
  else await archiveCampaign(session, ctx.params.id!);
  return NextResponse.json({ ok: true });
});
