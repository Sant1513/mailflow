import { Prisma } from '@prisma/client';
import { prisma } from '@/lib/db/client';
import { campaignEngagement } from '@/lib/metrics/engagement';
import { isWorkspaceScope, n, windowSql } from '@/lib/metrics/sql';
import { rated, type MetricScope, type MetricWindow, type Rated } from '@/lib/metrics/types';

/**
 * Bounce and unsubscribe rate per channel, on the same cohort (INS-01, INS-02, INS-06).
 *
 * The Deliverability page divided every bounce and every unsubscribe of the organisation by the campaign emails alone: 464 ÷ 5,084 = 9.1%
 * and 332 ÷ 5,084 = 6.5%, while the Recruiter Bulk Send, 97% of what is sent, had 24,565 bounces of 165,567 (14.8%) and was in neither number.
 * Now each channel has its own cohort (what was sent through it in the window), and a bounce or an unsubscribe is counted
 * against the cohort it belongs to:
 *
 *   Campaign / Quick Send   emails sent in the window (EmailJob SENT by sentAt), as lib/metrics/engagement.ts
 *   Recruiter Bulk Send     recruiters whose Gmail message was sent in the window (group sentAt), accepted = delivered so far + bounced
 *
 *   bounce rate         bounced ÷ sent          (sent = what Gmail accepted; a bounce arrives after acceptance)
 *   unsubscribe rate    unsubscribed ÷ delivered (delivered = sent − bounced), unsubscribed = the address opted out, in that workspace, at or after the send
 *
 * `messages` is the Gmail message count (what the send ledger counts); `sent` is the people or addresses reached. For a campaign they are the
 * same unless an email has cc/bcc addresses; for the Recruiter Bulk Send one message carries many recruiters (a Bcc group), so the two differ and
 * both are shown with their unit. Recruiter Bulk Send is for admins only (nobody else can open those sends).
 */
export type DeliverabilityChannel = 'campaign' | 'quick-send' | 'recruiter';

export interface ChannelDeliverability {
  channel: DeliverabilityChannel;
  label: string;
  /** What `sent` counts: emails to one address each, or recruiters (people) reached by Bcc groups and individual copies. */
  unit: 'emails' | 'recruiters';
  /** Gmail messages sent in the window: the send ledger's count for this channel. */
  messages: number;
  sent: number;
  delivered: number;
  bounced: number;
  unsubscribed: number;
  bounceRate: Rated;
  unsubscribeRate: Rated;
  /** Opened as defined in lib/metrics/engagement.ts, of delivered emails. Null for the Recruiter Bulk Send: a Bcc group cannot say who opened. */
  opened: Rated | null;
}

export interface DeliverabilityTotal {
  messages: number;
  sent: number;
  delivered: number;
  bounced: number;
  unsubscribed: number;
  bounceRate: Rated;
  unsubscribeRate: Rated;
}

export interface DeliverabilityByChannel {
  channels: ChannelDeliverability[];
  /** All channels in one cohort: emails and recruiters added up, never averaged. */
  total: DeliverabilityTotal;
}

const LABELS: Record<DeliverabilityChannel, string> = { campaign: 'Campaigns', 'quick-send': 'Quick Send', recruiter: 'Recruiter Bulk Send' };

/** The Recruiter Bulk Send cohort: recruiters whose message was sent in the window (one row per recruiter, the ledger's group-sentAt rule). */
export function recruiterSentFilter(scope: MetricScope, win: MetricWindow = {}): Prisma.Sql {
  return Prisma.join(
    [
      isWorkspaceScope(scope) ? Prisma.sql`bx."workspaceId" = ${scope.workspaceId}` : Prisma.sql`bx."organizationId" = ${scope.organizationId}`,
      Prisma.sql`g."status" = 'SENT'`,
      Prisma.sql`g."recipientCount" > 0`,
      windowSql(Prisma.sql`g."sentAt"`, win),
      Prisma.sql`r."status" IN ('SENT', 'BOUNCED')`,
    ],
    ' AND ',
  );
}

async function recruiterChannel(scope: MetricScope, win: MetricWindow): Promise<ChannelDeliverability> {
  const filter = recruiterSentFilter(scope, win);
  const unsubWs = isWorkspaceScope(scope) ? Prisma.sql`u."workspaceId" = ${scope.workspaceId}` : Prisma.sql`u."workspaceId" IN (SELECT "id" FROM "Workspace" WHERE "organizationId" = ${scope.organizationId})`;
  const [row] = await prisma.$queryRaw<{ messages: number; sent: number; bounced: number; unsubscribed: number }[]>`
    WITH unsub AS (
      SELECT u."workspaceId", lower(btrim(u."email")) AS email, MIN(u."createdAt") AS at
      FROM "EmailSuppression" u WHERE u."reason" = 'UNSUBSCRIBED' AND ${unsubWs} GROUP BY 1, 2
    )
    SELECT count(DISTINCT g."id")::int AS messages,
           count(*)::int AS sent,
           count(*) FILTER (WHERE r."status" = 'BOUNCED')::int AS bounced,
           count(*) FILTER (WHERE r."status" = 'SENT' AND un.at IS NOT NULL AND un.at >= g."sentAt")::int AS unsubscribed
    FROM "RecruiterBlastRecipient" r
    JOIN "RecruiterBlastGroup" g ON g."id" = r."groupId"
    JOIN "RecruiterBlast" bx ON bx."id" = g."blastId"
    LEFT JOIN unsub un ON un."workspaceId" = bx."workspaceId" AND un.email = lower(btrim(r."email"))
    WHERE ${filter}`;
  const sent = n(row?.sent), bounced = n(row?.bounced), unsubscribed = n(row?.unsubscribed);
  const delivered = sent - bounced;
  return {
    channel: 'recruiter', label: LABELS.recruiter, unit: 'recruiters', messages: n(row?.messages), sent, delivered, bounced, unsubscribed,
    bounceRate: rated(bounced, sent), unsubscribeRate: rated(unsubscribed, delivered), opened: null,
  };
}

async function campaignChannel(scope: MetricScope, win: MetricWindow, channel: 'campaign' | 'quick-send'): Promise<ChannelDeliverability> {
  const e = await campaignEngagement(scope, win, { channels: [channel === 'quick-send' ? 'QUICK_SEND' : 'CAMPAIGN'] });
  return {
    channel, label: LABELS[channel], unit: 'emails', messages: e.sent, sent: e.sent, delivered: e.delivered, bounced: e.bounced, unsubscribed: e.unsubscribed,
    bounceRate: e.bounceRate, unsubscribeRate: e.unsubscribeRate, opened: e.openRate,
  };
}

/** Bounce and unsubscribe rate per channel and in total. Quick Send and Campaign always; Recruiter Bulk Send only when asked (admins). */
export async function deliverabilityByChannel(scope: MetricScope, win: MetricWindow = {}, opts: { includeRecruiter?: boolean } = {}): Promise<DeliverabilityByChannel> {
  const [campaign, quick, recruiter] = await Promise.all([
    campaignChannel(scope, win, 'campaign'),
    campaignChannel(scope, win, 'quick-send'),
    opts.includeRecruiter ? recruiterChannel(scope, win) : Promise.resolve(null),
  ]);
  const channels = [campaign, quick, ...(recruiter ? [recruiter] : [])];
  const sum = (k: 'messages' | 'sent' | 'delivered' | 'bounced' | 'unsubscribed') => channels.reduce((t, c) => t + c[k], 0);
  const sent = sum('sent'), bounced = sum('bounced'), delivered = sum('delivered'), unsubscribed = sum('unsubscribed');
  return {
    channels,
    total: { messages: sum('messages'), sent, delivered, bounced, unsubscribed, bounceRate: rated(bounced, sent), unsubscribeRate: rated(unsubscribed, delivered) },
  };
}
