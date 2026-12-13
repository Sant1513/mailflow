import { NextResponse } from 'next/server';
import { Prisma } from '@prisma/client';
import { prisma } from '@/lib/db/client';
import { requireSession } from '@/lib/auth/session';
import { withErrorHandling } from '@/lib/api/respond';
import { QUICK_SEND_DESCRIPTION } from '@/lib/quickSend/stats';
import { campaignEngagementByCampaign } from '@/lib/metrics/engagement';

/**
 * Quick Send Follow-up tab. GET: your finished Quick Sends (any round) that can be followed up,
 * with sent / replied / opened counts, and the follow-ups made so far. The follow-up itself is
 * composed on the Quick Send screen (see /quick-send-follow-up/new) and sent through POST
 * /api/quick-send like any Quick Send.
 */
export const dynamic = 'force-dynamic';

const FINISHED = ['COMPLETED', 'PARTIALLY_FAILED'] as const;

export const GET = withErrorHandling(async () => {
  const session = await requireSession();
  if (!session.workspaceId) return NextResponse.json({ sources: [], followUps: [] });
  const where = { workspaceId: session.workspaceId, description: QUICK_SEND_DESCRIPTION };
  const [finished, followUps, finishedTotal, followUpsTotal] = await Promise.all([
    prisma.campaign.findMany({
      where: { ...where, status: { in: [...FINISHED] } },
      orderBy: [{ updatedAt: 'desc' }, { id: 'asc' }],
      take: 100,
      select: { id: true, name: true, status: true, round: true, rootCampaignId: true, createdAt: true, updatedAt: true, templateVersion: { select: { subject: true } } },
    }),
    prisma.campaign.findMany({
      where: { ...where, parentCampaignId: { not: null } },
      orderBy: [{ createdAt: 'desc' }, { id: 'asc' }],
      take: 100,
      select: { id: true, name: true, status: true, round: true, parentCampaignId: true, followUpAudience: true, createdAt: true, scheduledAt: true, templateVersion: { select: { subject: true } } },
    }),
    // The lists are capped at 100; the totals let the page say so instead of older rows silently vanishing (CAMP-17)
    prisma.campaign.count({ where: { ...where, status: { in: [...FINISHED] } } }),
    prisma.campaign.count({ where: { ...where, parentCampaignId: { not: null } } }),
  ]);
  const ids = [...new Set([...finished.map((c) => c.id), ...followUps.map((c) => c.id)])];
  const parentIds = [...new Set(followUps.map((f) => f.parentCampaignId!))];
  const asCounts = (rows: { campaignId: string; n: bigint | number }[]) => new Map(rows.map((r) => [r.campaignId, Number(r.n)]));
  // Opened and replied are the metric dictionary's (lib/metrics/engagement.ts): per delivered email, no scanner hit in the first minute, and a reply is a person
  // writing in the email's own thread, the same numbers the campaign page and Quick Send show.
  const [sentRows, engagement, childRows, parents] = ids.length
    ? await Promise.all([
        prisma.$queryRaw<{ campaignId: string; n: bigint }[]>(Prisma.sql`SELECT "campaignId", COUNT(*) AS n FROM "EmailJob" WHERE "campaignId" = ANY(${ids}::text[]) AND "status" = 'SENT' GROUP BY "campaignId"`),
        campaignEngagementByCampaign(ids),
        prisma.campaign.groupBy({ by: ['parentCampaignId'], where: { parentCampaignId: { in: ids } }, _count: { _all: true } }),
        prisma.campaign.findMany({ where: { id: { in: parentIds } }, select: { id: true, name: true } }),
      ])
    : [[], new Map<string, { opened: number; replied: number }>(), [], []];
  const sent = asCounts(sentRows as never);
  const stats = (id: string) => ({ sent: sent.get(id) ?? 0, opened: engagement.get(id)?.opened ?? 0, replied: engagement.get(id)?.replied ?? 0 });
  return NextResponse.json({
    totals: { sources: finishedTotal, followUps: followUpsTotal, cap: 100 },
    sources: finished
      .map((c) => ({ id: c.id, name: c.name, subject: c.templateVersion.subject, round: c.round, status: c.status, finishedAt: c.updatedAt, ...stats(c.id), followUps: childRows.find((r) => r.parentCampaignId === c.id)?._count._all ?? 0 }))
      .filter((c) => c.sent > 0),
    followUps: followUps.map((f) => ({ id: f.id, name: f.name, subject: f.templateVersion.subject, round: f.round, status: f.status, followUpAudience: f.followUpAudience, createdAt: f.createdAt, scheduledAt: f.scheduledAt, parentName: parents.find((p) => p.id === f.parentCampaignId)?.name ?? null, ...stats(f.id) })),
  });
});
