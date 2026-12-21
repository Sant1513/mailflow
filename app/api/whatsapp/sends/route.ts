import { NextResponse } from 'next/server';
import { requireWhatsApp, requireWhatsAppWriter } from '@/lib/whatsapp/access';
import { createSend, listSends } from '@/lib/whatsapp/sends';
import { readJson, whatsappRoute } from '@/lib/whatsapp/errors';
import { allowRequest } from '@/lib/api/throttle';
import { WhatsAppError } from '@/lib/whatsapp/errors';

export const dynamic = 'force-dynamic';
export const maxDuration = 60;

/** WhatsApp Sends: the list (GET: ?q=&campaignId=&status=&tests=show|hide|only&page=&pageSize=) and a new named send (POST). */
export const GET = whatsappRoute(async (req) => {
  const session = await requireWhatsApp();
  const p = new URL(req.url).searchParams;
  const num = (k: string) => (p.get(k) ? Number(p.get(k)) : undefined);
  const data = await listSends(session, {
    q: p.get('q') || undefined,
    campaignId: p.get('campaignId') || undefined,
    status: p.get('status') || undefined,
    tests: p.get('tests') || undefined,
    page: num('page'),
    pageSize: num('pageSize'),
  });
  return NextResponse.json(data);
});

export const POST = whatsappRoute(async (req) => {
  const session = await requireWhatsAppWriter();
  if (!allowRequest(`wa-create:${session.userId}`, 20, 60_000)) throw new WhatsAppError('Too many sends started in a minute. Wait a little.', 429);
  const created = await createSend(session, await readJson(req));
  return NextResponse.json(created, { status: 201 });
});
