import { NextResponse } from 'next/server';
import { cronAuthorised } from '@/lib/cron/auth';
import { laptopStaggerMs, onLaptopServer, runRecruiterWorker } from '@/lib/recruiterSend/worker';
import { kickWhatsAppIfWork } from '@/lib/whatsapp/worker';

export const maxDuration = 60;
export const dynamic = 'force-dynamic';

/**
 * Recruiter Bulk Send sender (lib/recruiterSend/worker.ts). Started by every send, resume and
 * by itself while work remains; every 15 minutes by GitHub Actions / the laptop as a backstop.
 */
/** Shared header-only, constant-time check (lib/cron/auth.ts). */
const authorised = cronAuthorised;

/**
 * Run length. Vercel stops a function at 60 s, so a run there is 45 s with 18 s kept back (the cloud hands over to a
 * fresh run). The laptop server has no such limit: it runs for two minutes with 25 s kept back and as many messages
 * out at once as there are mailboxes (the same numbers as laptop-server/recruiter-runner.ts), instead of ending
 * after ~12 s and waiting for the next minute's timer. Its job timer starts the next run as soon as this one ends.
 */
const LAPTOP_RUN = { budgetMs: 120_000, reserveMs: 25_000, maxParallel: 50, staggerMs: laptopStaggerMs } as const;

export async function GET(req: Request) {
  if (!authorised(req)) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  const result = await runRecruiterWorker(onLaptopServer() ? LAPTOP_RUN : { budgetMs: 45_000 });
  // WhatsApp Sender backstop (no timer of its own): after the recruiter run, so it can never delay it. One cheap count when idle; never throws.
  await kickWhatsAppIfWork();
  return NextResponse.json({ ok: true, ...result });
}
