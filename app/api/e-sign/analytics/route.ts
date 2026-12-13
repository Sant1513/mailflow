import { NextResponse } from 'next/server';
import { prisma } from '@/lib/db/client';
import { requireSession } from '@/lib/auth/session';
import { withErrorHandling } from '@/lib/api/respond';
import { SIGNING_DEFINITION_CHANGED_ON, signRatePct, signingTotals, signingTrend, timeToSign } from '@/lib/signing/analytics';

const TREND_DAYS = 30;

/** GET /api/e-sign/analytics — signing analytics for the current workspace. */
export const GET = withErrorHandling(async () => {
  const session = await requireSession();
  if (!session.workspaceId) {
    return NextResponse.json({ error: 'No workspace.' }, { status: 403 });
  }
  const workspaceId = session.workspaceId;

  const now = new Date();

  const [allRequests, recentActivity] = await Promise.all([
    prisma.signingRequest.findMany({
      where: { workspaceId },
      select: { status: true, sentAt: true, viewedAt: true, signedAt: true },
    }),
    prisma.signingRequest.findMany({
      where: { workspaceId },
      orderBy: { createdAt: 'desc' },
      take: 10,
      select: {
        id: true,
        title: true,
        recipientName: true,
        recipientEmail: true,
        status: true,
        signedAt: true,
        sentAt: true,
      },
    }),
  ]);

  // What each tile counts, and the 30-day trend in India days including today, are defined once in
  // lib/signing/analytics.ts (the list behind each tile uses the same predicates).
  const totals = signingTotals(allRequests);
  const signRate = signRatePct(totals);
  const time = timeToSign(allRequests);
  const trend = signingTrend(allRequests, TREND_DAYS, now);

  return NextResponse.json({
    totals,
    signRate,
    // Median is the headline (a few slow signers should not move it); the mean stays for reference.
    // avgTimeToSignHours is the old field, kept so nothing that reads it breaks.
    medianTimeToSignMs: time.medianMs,
    avgTimeToSignMs: time.avgMs,
    timeToSignSample: time.sample,
    avgTimeToSignHours: time.avgMs === null ? 0 : Math.round((time.avgMs / 3_600_000) * 10) / 10,
    trend,
    trendFrom: trend[0]?.day ?? null,
    trendTo: trend[trend.length - 1]?.day ?? null,
    definitionChangedOn: SIGNING_DEFINITION_CHANGED_ON,
    recentActivity,
  });
});
