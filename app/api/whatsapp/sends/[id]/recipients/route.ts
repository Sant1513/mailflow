import { NextResponse } from 'next/server';
import { requireWhatsApp } from '@/lib/whatsapp/access';
import { listRecipients } from '@/lib/whatsapp/sends';
import { WhatsAppError, whatsappRoute } from '@/lib/whatsapp/errors';

export const dynamic = 'force-dynamic';

/** The People table of one send (?filter=all|waiting|handed|failed|skipped|check|attention&q=&page=&pageSize=). */
export const GET = whatsappRoute(async (req, ctx) => {
  const session = await requireWhatsApp();
  const p = new URL(req.url).searchParams;
  const num = (k: string) => (p.get(k) ? Number(p.get(k)) : undefined);
  const data = await listRecipients(session, ctx.params.id!, { filter: p.get('filter') || undefined, q: p.get('q') || undefined, page: num('page'), pageSize: num('pageSize') });
  if (!data) throw new WhatsAppError('Send not found', 404);
  return NextResponse.json(data);
});
