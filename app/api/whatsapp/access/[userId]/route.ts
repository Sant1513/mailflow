import { NextResponse } from 'next/server';
import { z } from 'zod';
import { Role } from '@prisma/client';
import { requireRole } from '@/lib/auth/session';
import { setWhatsAppAccess } from '@/lib/whatsapp/access';
import { readJson, whatsappRoute } from '@/lib/whatsapp/errors';

export const dynamic = 'force-dynamic';

/** Users page: switch WhatsApp Sender on or off for one Admin or Operator. Super Admin only, audited. */
export const PUT = whatsappRoute(async (req, ctx) => {
  const session = await requireRole([Role.SUPER_ADMIN]);
  const { enabled } = z.object({ enabled: z.boolean() }).parse(await readJson(req));
  return NextResponse.json(await setWhatsAppAccess(session, ctx.params.userId!, enabled));
});
