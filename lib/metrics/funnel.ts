import { Prisma } from '@prisma/client';
import { prisma } from '@/lib/db/client';
import { campaignEngagement, engagementCohortSql, type Engagement, type EngagementFilter, type EngagementOutcome } from '@/lib/metrics/engagement';
import type { MetricScope, MetricWindow } from '@/lib/metrics/types';
import { n } from '@/lib/metrics/sql';

/**
 * The delivery funnel that replaced the "Email outcomes" donut (DASH-06).
 *
 * Every email SENT in the window sits in exactly ONE slice, its highest step:
 *   Bounced            the address bounced after the send
 *   Replied            a person replied (a delivered email, so never a bounced one)
 *   Opened, no reply   opened by a person, nobody replied
 *   Delivered only     delivered, not opened, not replied
 * The slices add up to `sent`, so the centre of the ring is a real number that a drill list reproduces.
 * Failed and Queued are not slices: they never left (or have not left yet), so they are shown beside the ring.
 */
export type FunnelKey = 'bounced' | 'replied' | 'opened' | 'delivered';

export interface FunnelSlice {
  key: FunnelKey;
  label: string;
  value: number;
  /** The drill outcome that lists exactly these emails. */
  outcome: EngagementOutcome;
}

export interface DeliveryFunnel {
  sent: number;
  slices: FunnelSlice[];
  /** The cohort's running totals (delivered, opened, replied…) and their rates, for the "x of y" lines. */
  engagement: Engagement;
}

export const FUNNEL_LABELS: Record<FunnelKey, string> = {
  bounced: 'Bounced',
  replied: 'Replied',
  opened: 'Opened, no reply',
  delivered: 'Delivered, not opened',
};

/** The slice arithmetic, pure: bounced + replied + opened-without-reply + delivered-only = sent. */
export function funnelSlices(c: { sent: number; bounced: number; replied: number; openedNoReply: number }): FunnelSlice[] {
  const deliveredOnly = Math.max(0, c.sent - c.bounced - c.replied - c.openedNoReply);
  return [
    { key: 'bounced', label: FUNNEL_LABELS.bounced, value: c.bounced, outcome: 'stage:bounced' },
    { key: 'replied', label: FUNNEL_LABELS.replied, value: c.replied, outcome: 'stage:replied' },
    { key: 'opened', label: FUNNEL_LABELS.opened, value: c.openedNoReply, outcome: 'stage:opened' },
    { key: 'delivered', label: FUNNEL_LABELS.delivered, value: deliveredOnly, outcome: 'stage:delivered' },
  ];
}

/** The funnel of the campaign and Quick Send emails sent in the window. */
export async function campaignFunnel(scope: MetricScope, win: MetricWindow = {}, filter: EngagementFilter = {}): Promise<DeliveryFunnel> {
  const [rows, engagement] = await Promise.all([
    prisma.$queryRaw<Record<string, unknown>[]>`
      ${engagementCohortSql(scope, win, filter)}
      SELECT count(*)::int AS sent,
             count(*) FILTER (WHERE g.bounced)::int AS bounced,
             count(*) FILTER (WHERE g.replied)::int AS replied,
             count(*) FILTER (WHERE g.opened AND NOT g.replied)::int AS opened_no_reply
      FROM g`,
    campaignEngagement(scope, win, filter),
  ]);
  const r = rows[0];
  const sent = n(r?.sent);
  return { sent, engagement, slices: funnelSlices({ sent, bounced: n(r?.bounced), replied: n(r?.replied), openedNoReply: n(r?.opened_no_reply) }) };
}
