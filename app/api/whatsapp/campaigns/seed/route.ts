import { NextResponse } from 'next/server';
import { requireWhatsAppWriter } from '@/lib/whatsapp/access';
import { seedApprovedCampaigns } from '@/lib/whatsapp/campaigns';
import { whatsappRoute } from '@/lib/whatsapp/errors';

export const dynamic = 'force-dynamic';

/** One click on an empty Campaigns page: adds the three approved campaigns (Opt in, Prep call, Interview scheduled), Not tested yet. */
export const POST = whatsappRoute(async () => {
  const session = await requireWhatsAppWriter();
  const campaigns = await seedApprovedCampaigns(session);
  return NextResponse.json({ campaigns }, { status: 201 });
});
