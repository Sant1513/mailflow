import { NextResponse } from 'next/server';
import { requireWhatsApp } from '@/lib/whatsapp/access';
import { exportSend } from '@/lib/whatsapp/sends';
import { WhatsAppError, whatsappRoute } from '@/lib/whatsapp/errors';
import { audit } from '@/lib/audit/log';

export const dynamic = 'force-dynamic';

/** The results of one send as a CSV file named after the send. */
export const GET = whatsappRoute(async (_req, ctx) => {
  const session = await requireWhatsApp();
  const file = await exportSend(session, ctx.params.id!);
  if (!file) throw new WhatsAppError('Send not found', 404);
  await audit(session, 'WHATSAPP_SEND_EXPORTED', { targetType: 'WhatsAppSend', targetId: ctx.params.id! }).catch(() => undefined);
  return new NextResponse(file.body, { headers: { 'content-type': 'text/csv; charset=utf-8', 'content-disposition': `attachment; filename="${file.fileName}"`, 'cache-control': 'no-store' } });
});
