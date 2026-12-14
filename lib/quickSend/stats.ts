import { EmailJobStatus } from '@prisma/client';
import { prisma } from '@/lib/db/client';

/** Marks campaigns created on the Quick Send screen (shown as the campaign's description). */
export const QUICK_SEND_DESCRIPTION = 'Quick Send';
/** Audit action recording that an operator's Quick Send should go out as soon as it is approved. */
export const QUICK_SEND_ON_APPROVAL = 'QUICK_SEND_SEND_ON_APPROVAL';

export interface QuickSendStats {
  campaignId: string;
  name: string;
  status: string;
  createdAt: string;
  scheduledAt: string | null;
  total: number;
  queued: number;
  sent: number;
  failed: number;
  skipped: number;
  opened: number;
  clicked: number;
  replied: number;
  unsubscribed: number;
  bounced: number;
  lastSentAt: string | null;
  batchId: string | null;
  batchStatus: string | null;
}

/** Progress and tracking for one campaign, counted the same way as campaign Analytics (unique people). */
export async function campaignStats(campaignId: string): Promise<QuickSendStats | null> {
  const c = await prisma.campaign.findUnique({
    where: { id: campaignId },
    select: { id: true, name: true, status: true, createdAt: true, scheduledAt: true, workspaceId: true, batches: { orderBy: { createdAt: 'desc' }, take: 1, select: { id: true, status: true } } },
  });
  if (!c) return null;
  // Imported here, not at the top: the metric dictionary reads this file's Quick Send markers, so a top-level import would be a cycle.
  const { campaignEngagementByCampaign } = await import('@/lib/metrics/engagement');
  const [groups, last, engagement] = await Promise.all([
    prisma.emailJob.groupBy({ by: ['status'], where: { campaignId }, _count: { _all: true } }),
    prisma.emailJob.findFirst({ where: { campaignId, status: EmailJobStatus.SENT }, orderBy: { sentAt: 'desc' }, select: { sentAt: true } }),
    campaignEngagementByCampaign([campaignId]),
  ]);
  const n = (s: EmailJobStatus) => groups.find((g) => g.status === s)?._count._all ?? 0;
  // Opened, clicked, replied, bounced and unsubscribed are the metric dictionary's, the same numbers the campaign page shows (lib/metrics/engagement.ts).
  const e = engagement.get(campaignId)!;
  const opened = e.opened, clicked = e.clicked, replied = e.replied, unsubscribed = e.unsubscribed, bounced = e.bounced;
  return {
    campaignId: c.id,
    name: c.name,
    status: c.status,
    createdAt: c.createdAt.toISOString(),
    scheduledAt: c.scheduledAt?.toISOString() ?? null,
    total: groups.reduce((s, g) => s + g._count._all, 0),
    queued: n(EmailJobStatus.QUEUED) + n(EmailJobStatus.SENDING),
    sent: n(EmailJobStatus.SENT),
    failed: n(EmailJobStatus.FAILED),
    skipped: n(EmailJobStatus.SKIPPED) + n(EmailJobStatus.CANCELLED),
    opened,
    clicked,
    replied,
    unsubscribed,
    bounced,
    lastSentAt: last?.sentAt?.toISOString() ?? null,
    batchId: c.batches[0]?.id ?? null,
    batchStatus: c.batches[0]?.status ?? null,
  };
}
