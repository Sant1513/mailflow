import { NextResponse } from 'next/server';
import { requireWhatsAppSetup } from '@/lib/whatsapp/access';
import { listOptOuts, removeOptOut } from '@/lib/whatsapp/sends';
import { whatsappRoute } from '@/lib/whatsapp/errors';

export const dynamic = 'force-dynamic';

/** Takes a number off the opted-out list (people can opt in again). Super Admin only, audited. */
export const DELETE = whatsappRoute(async (_req, ctx) => {
  const session = await requireWhatsAppSetup();
  await removeOptOut(session, ctx.params.id!);
  return NextResponse.json({ optOuts: await listOptOuts(session.organizationId) });
});
