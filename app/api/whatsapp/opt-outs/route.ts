import { NextResponse } from 'next/server';
import { z } from 'zod';
import { requireWhatsApp, requireWhatsAppWriter } from '@/lib/whatsapp/access';
import { addOptOut, listOptOuts } from '@/lib/whatsapp/sends';
import { readJson, whatsappRoute } from '@/lib/whatsapp/errors';

export const dynamic = 'force-dynamic';

/** The company-wide opted-out list. Anyone with access can see it and add a number; removing one is for a Super Admin (see [id]). */
export const GET = whatsappRoute(async () => {
  const session = await requireWhatsApp();
  return NextResponse.json({ optOuts: await listOptOuts(session.organizationId) });
});

export const POST = whatsappRoute(async (req) => {
  const session = await requireWhatsAppWriter();
  const { phone, detail } = z.object({ phone: z.string().max(60), detail: z.string().max(200).optional() }).parse(await readJson(req));
  await addOptOut(session, phone, detail);
  return NextResponse.json({ optOuts: await listOptOuts(session.organizationId) }, { status: 201 });
});
