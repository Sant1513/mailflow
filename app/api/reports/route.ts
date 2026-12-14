import { NextResponse } from 'next/server';
import { istDayEndExclusive, istDayStart } from '@/lib/dates/istRange';
import { prisma } from '@/lib/db/client';
import { requireSession } from '@/lib/auth/session';
import { withErrorHandling } from '@/lib/api/respond';
import { conversationBuckets } from '@/lib/metrics/conversations';
import { deliverabilityByChannel } from '@/lib/metrics/deliverability';
import { campaignEngagement } from '@/lib/metrics/engagement';

/** Returns the Monday (UTC) that starts the ISO week containing `date`. */
function isoWeekStart(date: Date): Date {
  const d = new Date(date);
  d.setUTCHours(0, 0, 0, 0);
  const day = d.getUTCDay(); // 0=Sun … 6=Sat
  const diff = day === 0 ? 6 : day - 1; // days since Monday
  d.setUTCDate(d.getUTCDate() - diff);
  return d;
}

function weekLabel(weekStart: Date): string {
  return weekStart.toLocaleDateString('en-US', {
    month: 'short',
    day: 'numeric',
    timeZone: 'UTC',
  });
}

export const GET = withErrorHandling(async (req) => {
  const session = await requireSession();
  const workspaceId = session.workspaceId;

  if (!workspaceId) {
    return NextResponse.json({ error: 'No workspace attached to your account.' }, { status: 400 });
  }

  const url = new URL(req.url);
  const now = new Date();
  const defaultFrom = new Date(now.getTime() - 30 * 24 * 60 * 60 * 1000);

  // IST days: the To day counts in full (lib/dates/istRange.ts).
  const from = url.searchParams.get('from') ? istDayStart(url.searchParams.get('from')!) : defaultFrom;
  const to = url.searchParams.get('to') ? new Date(istDayEndExclusive(url.searchParams.get('to')!).getTime() - 1) : now;

  // Recruiter Bulk Send is part of the sending numbers for admins only (nobody else can open those sends).
  const canSeeRecruiter = session.role === 'SUPER_ADMIN' || session.role === 'ADMIN';
  const win = { from, to: new Date(to.getTime() + 1) }; // the To day counts in full
  const [signingRequests, campaignCount, emailJobs, byChannel, engagement, buckets] = await Promise.all([
    prisma.signingRequest.findMany({
      where: {
        workspaceId,
        sentAt: { gte: from, lte: to },
      },
      select: {
        status: true,
        sentAt: true,
        signedAt: true,
      },
    }),

    prisma.campaign.count({
      where: { workspaceId, createdAt: { gte: from, lte: to } },
    }),

    // Counted in the database (groupBy), not by loading every row: the report only needs
    // totals, and every row read costs the free plan's monthly data allowance.
    prisma.emailJob.groupBy({
      by: ['status'],
      // A failed email never gets a sentAt, so a sentAt-only window made "failed" structurally 0 (INS-07):
      // failures are dated by their last attempt, as the dashboard and the drill list do.
      where: { campaign: { workspaceId }, OR: [{ sentAt: { gte: from, lte: to } }, { status: 'FAILED', lastAttemptAt: { gte: from, lte: to } }] },
      _count: { _all: true },
    }),

    // Every channel's sends in one place (Campaign, Quick Send, and Recruiter Bulk Send for admins), as the send ledger counts them (lib/metrics/deliverability.ts).
    deliverabilityByChannel({ workspaceId }, win, { includeRecruiter: canSeeRecruiter }),

    // Opened and clicked: one definition everywhere (lib/metrics/engagement.ts), per delivered email.
    campaignEngagement({ workspaceId }, win),

    // Conversations started in the period, in the Inbox's buckets (lib/metrics/conversations.ts).
    conversationBuckets({ workspaceId }, { createdAt: { gte: from, lte: to } }),
  ]);

  // --- Signing metrics ---
  const sent = signingRequests.length;
  const signedReqs = signingRequests.filter((r) => r.status === 'SIGNED');
  const signed = signedReqs.length;
  const signRate = sent > 0 ? Math.round((signed / sent) * 100) : 0;

  const signedWithTimes = signedReqs.filter((r) => r.signedAt && r.sentAt);
  const avgTimeToSignHours =
    signedWithTimes.length > 0
      ? Math.round(
          signedWithTimes.reduce(
            (sum, r) => sum + (r.signedAt!.getTime() - r.sentAt!.getTime()) / (1000 * 60 * 60),
            0,
          ) / signedWithTimes.length,
        )
      : 0;

  const pendingCount = signingRequests.filter(
    (r) => r.status === 'SENT' || r.status === 'VIEWED',
  ).length;
  const expiredCount = signingRequests.filter((r) => r.status === 'EXPIRED').length;

  // --- byWeek: last 8 ISO weeks ending at/including 'to' ---
  const currentWeekStart = isoWeekStart(to);
  const weeks = Array.from({ length: 8 }, (_, i) => {
    const start = new Date(currentWeekStart);
    start.setUTCDate(start.getUTCDate() - (7 - i) * 7);
    const end = new Date(start);
    end.setUTCDate(end.getUTCDate() + 7);
    return { start, end, label: weekLabel(start) };
  });

  const byWeek = weeks.map(({ start, end, label }) => {
    const inWeek = signingRequests.filter(
      (r) => r.sentAt && r.sentAt >= start && r.sentAt < end,
    );
    return {
      week: label,
      sent: inWeek.length,
      signed: inWeek.filter((r) => r.status === 'SIGNED').length,
    };
  });

  // --- Campaign metrics ---
  const countOf = <K extends string>(rows: { _count: { _all: number } }[], key: K, values: string[]) =>
    rows.filter((r) => values.includes((r as unknown as Record<K, string>)[key])).reduce((n, r) => n + r._count._all, 0);
  const emailsFailed = countOf(emailJobs, 'status', ['FAILED']);
  const totalEmails = emailJobs.reduce((n, r) => n + r._count._all, 0);
  // Emails sent = Gmail messages across every channel; Open / Click rate = delivered campaign and Quick Send emails a person opened / clicked ÷ delivered.
  const emailsSent = byChannel.total.messages;
  const rate = (r: { rate: number | null }) => (r.rate === null ? 0 : Math.round(r.rate * 1000) / 10);
  const openRate = rate(engagement.openRate);
  const clickRate = rate(engagement.clickRate);
  const failureRate = totalEmails > 0 ? Math.round((emailsFailed / totalEmails) * 100) : 0;

  // --- Inbox metrics ---
  // Needs reply (the Inbox Open list), Awaiting reply and Resolved are separate; the resolution rate is among conversations a person wrote in.
  const totalConversations = buckets.total;
  const openCount = buckets.needsReply;
  const resolvedCount = buckets.resolved;
  const resolutionRate = buckets.withHumanReply > 0 ? Math.round((buckets.resolvedWithHumanReply / buckets.withHumanReply) * 100) : 0;

  return NextResponse.json({
    period: { from: from.toISOString(), to: to.toISOString() },
    signing: {
      sent,
      signed,
      signRate,
      avgTimeToSignHours,
      pendingCount,
      expiredCount,
      byWeek,
    },
    campaigns: {
      total: campaignCount,
      emailsSent,
      delivered: engagement.delivered,
      openRate,
      clickRate,
      failureRate,
      bounceRate: rate(byChannel.total.bounceRate),
      /** Each channel's messages and the people or addresses they reached (a Recruiter Bcc message reaches many). */
      channels: byChannel.channels.map((c) => ({ channel: c.channel, label: c.label, unit: c.unit, messages: c.messages, sent: c.sent, bounced: c.bounced })),
      /** Campaign emails that failed in the period (dated by their last attempt: a failed email never gets a sentAt). */
      emailsFailed,
    },
    inbox: {
      totalConversations,
      openCount,
      awaitingCount: buckets.awaitingReply,
      resolvedCount,
      resolutionRate,
      withHumanReply: buckets.withHumanReply,
    },
  });
});
