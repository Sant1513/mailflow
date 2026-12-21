import { NextResponse } from 'next/server';
import { organizationForWebhookToken } from '@/lib/whatsapp/providerConfig';
import { captureWebhook, MAX_WEBHOOK_BYTES } from '@/lib/whatsapp/webhook';
import { allowRequest } from '@/lib/api/throttle';

export const dynamic = 'force-dynamic';

/**
 * Delivery status from AiSensy (docs/whatsapp-sender/DESIGN.md, 6.4). CAPTURE ONLY: the body is stored untouched in WhatsAppEvent and nothing
 * else happens, so the real payload can be read before any status logic is written. The address carries a long secret token; the route checks it
 * in constant time (hash lookup), limits the size, accepts JSON only, and answers 200 for a repeat. It never sends a message or changes a send.
 */
export async function POST(req: Request) {
  const org = await organizationForWebhookToken(new URL(req.url).searchParams.get('token'));
  if (!org) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  if (!allowRequest(`wa-hook:${org}`, 1200, 60_000)) return NextResponse.json({ error: 'Slow down' }, { status: 429 });

  const declared = Number(req.headers.get('content-length') ?? 0);
  if (declared > MAX_WEBHOOK_BYTES) return NextResponse.json({ error: 'Too large' }, { status: 413 });
  const text = await req.text();
  if (text.length > MAX_WEBHOOK_BYTES) return NextResponse.json({ error: 'Too large' }, { status: 413 });
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return NextResponse.json({ error: 'JSON only' }, { status: 400 });
  }
  const { stored } = await captureWebhook(org, text, parsed);
  return NextResponse.json({ ok: true, stored });
}

/** Some providers check the address with a GET before saving it: a valid token answers 200 and does nothing. */
export async function GET(req: Request) {
  const org = await organizationForWebhookToken(new URL(req.url).searchParams.get('token'));
  return org ? NextResponse.json({ ok: true }) : NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
}
