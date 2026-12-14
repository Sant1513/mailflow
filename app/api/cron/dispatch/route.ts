import { NextResponse } from 'next/server';
import { BatchStatus, EmailJobStatus } from '@prisma/client';
import { prisma } from '@/lib/db/client';
import { cronAuthorised } from '@/lib/cron/auth';
import { handOverToSendWorker, runSendWorker } from '@/lib/queue/sendWorker';
import { kickRecruiterWorker, takeOverSilentLaptopSends } from '@/lib/recruiterSend/worker';
import { dueReportDay } from '@/lib/digest/dailyActivity';
import { dispatchDailyReportRecorded as dispatchDailyReport } from '@/lib/scheduled/instrument';
import { controlDb } from '@/lib/system/serverState';
import { bounceScanStale, runBounceScan } from '@/lib/email/bounceScan';
import { replyScanStale, runReplyScan } from '@/lib/gmail/replyScan';

export const maxDuration = 60;
export const dynamic = 'force-dynamic';

/**
 * The 15-minute backstop for both senders, in one cheap call (GitHub Actions): it only starts
 * the campaign sender or the recruiter sender when they have something to send, so idle hours
 * cost one small function call instead of two full sender runs (Vercel Hobby CPU limits).
 * After 8 PM IST on working days it also sends the daily report if it hasn't gone out yet.
 */
export async function GET(req: Request) {
  if (!cronAuthorised(req)) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  const now = new Date();
  // "The timer is alive" for the laptop's watch (start.mjs warns when this is hours old).
  // Raw so SystemState.updatedAt, which marks real switch changes, is left alone.
  await controlDb().$executeRaw`UPDATE "SystemState" SET "lastDispatchAt" = now() WHERE "id" = 'main'`.catch((err: unknown) => console.error('[dispatch] lastDispatchAt', err));
  // Sends running on the laptop are left to it, unless it has gone quiet: then they move to
  // the cloud here and count below.
  await takeOverSilentLaptopSends(now).catch((err: unknown) => console.error('[dispatch] laptop take-over', err));
  const [campaignEmails, recruiterSends] = await Promise.all([
    prisma.emailJob.count({ where: { status: EmailJobStatus.QUEUED, batch: { status: { in: [BatchStatus.PREPARING, BatchStatus.QUEUED, BatchStatus.RUNNING] } } } }),
    prisma.recruiterBlast.count({ where: { runOn: { not: 'laptop' }, OR: [{ status: 'SENDING' }, { status: 'SCHEDULED', scheduledAt: { lte: now } }] } }),
  ]);
  if (recruiterSends > 0) await kickRecruiterWorker('dispatch', { wait: true });
  // The campaign sender is run right here, not handed to another function: a hand-over from this
  // backstop was found not to start anything on 25 Nov and the queue sat idle for 45 minutes. It
  // steps aside by itself if another sender is already working, and continues itself afterwards.
  let campaignRun: unknown = null;
  if (campaignEmails > 0) {
    try {
      const r = await runSendWorker({ budgetMs: 35_000 });
      campaignRun = { sent: r.sent, failed: r.failed, remaining: r.remaining, busy: !!r.busy, held: !!r.held };
      if (!r.busy && !r.held && r.remaining > 0) await handOverToSendWorker('dispatch-continue', { continuation: true });
    } catch (err) {
      console.error('[dispatch] campaign sender failed', (err as Error).message);
      campaignRun = { error: (err as Error).message.slice(0, 120) };
      await handOverToSendWorker('dispatch-after-error', { continuation: true });
    }
  }
  // The bounce scan (lib/email/bounceScan.ts) is meant to run every 15 minutes, but it was only on the GitHub schedule, which fires a
  // few times a day: 25 mailboxes went 1 to 5 days unscanned and their bounces were not suppressed (found 2026-12-01). This call
  // already arrives every 15 minutes from the database timer, so the scan rides along, in whatever time the senders left. Each
  // mailbox remembers how far it has read and the longest-waiting goes first, so a short run still moves every mailbox forward.
  let bounceScan: unknown = null;
  const spentMs = Date.now() - now.getTime();
  if (spentMs < 25_000) {
    try {
      if (await bounceScanStale()) {
        const s = await runBounceScan({ budgetMs: Math.min(20_000, 55_000 - spentMs) });
        bounceScan = { mailboxes: s.mailboxes.length, notices: s.notices, suppressed: s.suppressed, notReached: s.notReached.length, errors: s.errors };
      }
    } catch (err) {
      console.error('[dispatch] bounce scan failed', (err as Error).message);
      bounceScan = { error: (err as Error).message.slice(0, 120) };
    }
  }
  // The reply scan (lib/gmail/replyScan.ts) has its own 10-minute timer; this is the fallback: if some mailbox has not been
  // reply-scanned for 30 minutes (the timer is down), the heartbeat reads them itself, in what time is left.
  let replyScan: unknown = null;
  const spentAfterBounce = Date.now() - now.getTime();
  if (spentAfterBounce < 35_000) {
    try {
      if (await replyScanStale()) {
        const s = await runReplyScan({ budgetMs: Math.min(25_000, 56_000 - spentAfterBounce) });
        replyScan = { mailboxes: s.mailboxes.length, stored: s.stored, notReached: s.notReached.length, errors: s.errors };
      }
    } catch (err) {
      console.error('[dispatch] reply scan failed', (err as Error).message);
      replyScan = { error: (err as Error).message.slice(0, 120) };
    }
  }
  // The daily report: only looked at once a report is due (8 PM–8 AM, Monday to Friday).
  let dailyReport: unknown = null;
  if (dueReportDay(now)) {
    const orgs = await prisma.organization.findMany({ select: { id: true } });
    dailyReport = await Promise.all(orgs.map((o) => dispatchDailyReport(o.id, { now }).catch((err: Error) => ({ organizationId: o.id, sent: false, reason: `error: ${err.message}` }))));
  }
  return NextResponse.json({ campaignEmails, recruiterSends, startedCampaignSender: campaignEmails > 0, startedRecruiterSender: recruiterSends > 0, campaignRun, bounceScan, replyScan, dailyReport });
}
