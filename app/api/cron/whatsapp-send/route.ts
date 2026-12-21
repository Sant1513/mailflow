import { NextResponse } from 'next/server';
import { cronAuthorised } from '@/lib/cron/auth';
import { kickWhatsAppWorker, runWhatsAppWorker } from '@/lib/whatsapp/worker';
import { onLaptopServer } from '@/lib/recruiterSend/worker';

export const maxDuration = 60;
export const dynamic = 'force-dynamic';

/**
 * The WhatsApp sender (lib/whatsapp/worker.ts). Started by a new send, resume and retry, by itself while work remains, and every minute as a
 * backstop by the recruiter-send job (no new timer: laptop-server/schedule.mjs is not touched).
 * A Vercel call has 60 s, so a run there is 45 s with 18 s kept back; the laptop server has no such limit and runs for two minutes.
 */
export async function GET(req: Request) {
  if (!cronAuthorised(req)) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  const result = await runWhatsAppWorker({ budgetMs: onLaptopServer() ? 120_000 : 45_000 });
  // Work is left (a long send, or a message waiting out its retry delay): hand over to a fresh run, as the recruiter worker does.
  if (result.remaining) await kickWhatsAppWorker('continue', { wait: true });
  return NextResponse.json({ ok: true, ...result });
}
