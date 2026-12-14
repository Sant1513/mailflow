import { Prisma } from '@prisma/client';
import { prisma } from '@/lib/db/client';
import { utcTimestamp } from '@/lib/db/utcTimestamp';
import { OPEN_TOO_FAST_MS } from '@/lib/email/botDetect';
import { engagementCohortSql } from '@/lib/metrics/engagement';
import { windowSql } from '@/lib/metrics/sql';
import { recruiterRepliedSql, recruiterSentFilter, type RecruiterAliases } from '@/lib/metrics/recruiter';
import type { MetricScope, MetricWindow } from '@/lib/metrics/types';
import { ledgerSql, type LedgerSource } from '@/lib/analytics/sendLedger';

/**
 * THE ADAPTER of the Outreach report (dashboard audit, Package E, items 2.4 / 2.5 / 2.6): the one file that says
 * where the Outreach numbers come from. Everything else in lib/outreach and lib/scheduled reads this file, so
 * switching to another definition is a change here and nowhere else.
 *
 *   Campaign and Quick Send   package B's engagement cohort (lib/metrics/engagement.ts): emails SENT in the window,
 *                             bounced / delivered / opened (a person, ≥ 60 s after the send) / replied (a person wrote in the thread).
 *   Recruiter Bulk Send       one row per recruiter of the Gmail messages SENT in the window, from the metric dictionary's one
 *                             Recruiter cohort (lib/metrics/recruiter.ts `recruiterSentFilter`): accepted = status SENT or BOUNCED in a
 *                             SENT message; delivered = SENT; bounced = BOUNCED; opened = lib/recruiterSend/opens.ts countedOpens() > 0
 *                             on an individual copy; replied = `recruiterRepliedSql`, a delivered recruiter whose own address wrote back
 *                             (owner decision "per recruiter": a reply from a colleague's address is not counted, and the Recruiter
 *                             pages, Home and this report all use that same condition, so one send gives one number).
 *   Emails, people, failed    the send ledger (lib/analytics/sendLedger.ts), the one list of everything that left, so a
 *                             total here is the total of the Organization page.
 *
 * Units, said in every table header: "Emails" are messages (a Bcc message to 40 recruiters is 1 email), "People" are the
 * addresses on them (To + Cc + Bcc), and the funnel counts one row per recipient (a campaign email has one recipient, so
 * for Campaign and Quick Send they are the same number; for Recruiter Bulk Send it is recruiters).
 */

export type OutreachChannel = 'CAMPAIGN' | 'QUICK_SEND' | 'RECRUITER';
export const OUTREACH_CHANNELS: OutreachChannel[] = ['CAMPAIGN', 'QUICK_SEND', 'RECRUITER'];
export const CHANNEL_LABEL: Record<OutreachChannel | 'INBOX_REPLY', string> = {
  CAMPAIGN: 'Campaigns',
  QUICK_SEND: 'Quick Send',
  RECRUITER: 'Recruiter Bulk Send',
  INBOX_REPLY: 'Inbox replies',
};

/** Where the report's scope comes from: always the session, never the browser. */
export interface OutreachScope {
  organizationId: string;
  /** Set = one workspace; absent = the whole organisation (Super Admin only). */
  workspaceId?: string | null;
}

/** The facets that narrow every level (also the drill's URL parameters). */
export interface OutreachFilter {
  channels?: OutreachChannel[];
  /** One campaign / Quick Send / Recruiter send. */
  refId?: string;
  accountId?: string;
  workspaceId?: string;
  userId?: string;
  /** Recipient domain (lower case). */
  domain?: string;
  /** One India-time day, YYYY-MM-DD. */
  day?: string;
}

/** What a number counts, as a filter on the cohort. */
export type OutreachOutcome = 'sent' | 'delivered' | 'bounced' | 'opened' | 'unopened' | 'replied' | 'unsubscribed';
export const OUTREACH_OUTCOMES: OutreachOutcome[] = ['sent', 'delivered', 'bounced', 'opened', 'unopened', 'replied', 'unsubscribed'];
export const OUTCOME_LABEL: Record<OutreachOutcome, string> = {
  sent: 'Sent',
  delivered: 'Delivered',
  bounced: 'Bounced',
  opened: 'Opened',
  unopened: 'Delivered, not opened',
  replied: 'Replied',
  unsubscribed: 'Unsubscribed',
};

export interface FunnelCounts {
  sent: number;
  delivered: number;
  bounced: number;
  opened: number;
  replied: number;
  unsubscribed: number;
}
export const EMPTY_FUNNEL: FunnelCounts = { sent: 0, delivered: 0, bounced: 0, opened: 0, replied: 0, unsubscribed: 0 };

const n = (v: unknown): number => Number(v ?? 0);
export const metricScopeOf = (s: OutreachScope): MetricScope => (s.workspaceId ? { workspaceId: s.workspaceId } : { organizationId: s.organizationId });
const wantsChannel = (f: OutreachFilter, c: OutreachChannel) => !f.channels?.length || f.channels.includes(c);

const OPEN_MIN_SECONDS = Prisma.raw(String(OPEN_TOO_FAST_MS / 1000));

/** The unified column list every part of the cohort selects (so the two sources can be UNIONed). */
const EMPTY_PART = Prisma.sql`SELECT NULL::text AS channel, NULL::text AS id, NULL::text AS ref_id, NULL::text AS ws, NULL::text AS launched_by, NULL::timestamp AS sent_at,
  NULL::text AS email, NULL::text AS account_id, NULL::boolean AS bounced, NULL::boolean AS delivered, NULL::boolean AS opened, NULL::boolean AS replied, NULL::boolean AS unsubscribed WHERE FALSE`;

/**
 * The cohort as SQL: `WITH … oc AS (…)`, one row per recipient of an email SENT in the window, with the yes/no columns
 * bounced, delivered, opened, replied, unsubscribed. Append `SELECT … FROM oc`. Every filter of `filter` is already applied
 * (the window and scope inside the parts, the rest on `oc` by `ocFilter`).
 */
export function outreachCohortSql(scope: OutreachScope, win: MetricWindow, filter: OutreachFilter = {}): Prisma.Sql {
  const wantCampaign = wantsChannel(filter, 'CAMPAIGN');
  const wantQuick = wantsChannel(filter, 'QUICK_SEND');
  const wantRecruiter = wantsChannel(filter, 'RECRUITER');
  // A workspace facet inside an organisation view narrows the scope itself (cheaper than filtering afterwards).
  // A person already limited to a workspace stays there whatever the facet says (a facet can narrow a scope, never widen it).
  const effective: OutreachScope = !scope.workspaceId && filter.workspaceId ? { organizationId: scope.organizationId, workspaceId: filter.workspaceId } : scope;
  const mscope = metricScopeOf(effective);

  const parts: Prisma.Sql[] = [];
  let head: Prisma.Sql | null = null;
  if (wantCampaign || wantQuick) {
    // Package B's cohort handles one channel at a time; both = no channel condition (the `quick` flag tells them apart).
    const channels = wantCampaign && wantQuick ? undefined : wantQuick ? (['QUICK_SEND'] as const) : (['CAMPAIGN'] as const);
    head = engagementCohortSql(mscope, win, { ...(channels ? { channels: [...channels] } : {}), ...(filter.accountId ? { accountId: filter.accountId } : {}), ...(filter.userId ? { userId: filter.userId } : {}) });
    parts.push(Prisma.sql`oc_c AS (
      SELECT CASE WHEN g.quick THEN 'QUICK_SEND' ELSE 'CAMPAIGN' END AS channel, g."id", g."campaignId" AS ref_id, g."workspaceId" AS ws, g."createdById" AS launched_by, g."sentAt" AS sent_at,
             g.email, g.account_id, g.bounced, g.delivered, g.opened, g.replied, g.unsubscribed
      FROM g)`);
  } else {
    parts.push(Prisma.sql`oc_c AS (${EMPTY_PART})`);
  }

  if (wantRecruiter) {
    const alias: RecruiterAliases = { blast: 'rb', group: 'rg', recipient: 'rr' };
    const extra: Prisma.Sql[] = [];
    if (filter.accountId) extra.push(Prisma.sql`rg."accountId" = ${filter.accountId}`);
    if (filter.userId) extra.push(Prisma.sql`rb."createdById" = ${filter.userId}`);
    parts.push(Prisma.sql`oc_r AS (
      SELECT 'RECRUITER'::text AS channel, rr."id", rb."id" AS ref_id, rb."workspaceId" AS ws, rb."createdById" AS launched_by, rg."sentAt" AS sent_at,
             lower(btrim(rr."email")) AS email, rg."accountId" AS account_id,
             (rr."status" = 'BOUNCED') AS bounced,
             (rr."status" = 'SENT') AS delivered,
             -- opens.ts countedOpens() > 0: delivered, an individual copy, not only a scanner in the first minute
             (rr."status" = 'SENT' AND rb."mode" = 'INDIVIDUAL' AND rr."openCount" > 0 AND NOT (
               COALESCE(rr."sentAt", rg."sentAt") IS NOT NULL AND COALESCE(rr."openedAt", rg."lastOpenedAt") IS NOT NULL AND COALESCE(rg."lastOpenedAt", rr."openedAt") IS NOT NULL
               AND COALESCE(rg."lastOpenedAt", rr."openedAt") < COALESCE(rr."sentAt", rg."sentAt") + make_interval(secs => ${OPEN_MIN_SECONDS}))) AS opened,
             (${recruiterRepliedSql(alias)}) AS replied,
             FALSE AS unsubscribed
      FROM "RecruiterBlastRecipient" rr
      JOIN "RecruiterBlastGroup" rg ON rg."id" = rr."groupId"
      JOIN "RecruiterBlast" rb ON rb."id" = rg."blastId"
      WHERE ${recruiterSentFilter(mscope, win, alias)}${extra.length ? Prisma.sql` AND ${Prisma.join(extra, ' AND ')}` : Prisma.empty})`);
  } else {
    parts.push(Prisma.sql`oc_r AS (${EMPTY_PART})`);
  }

  const union = Prisma.sql`oc AS (SELECT * FROM oc_c UNION ALL SELECT * FROM oc_r)`;
  const ctes = Prisma.join([...parts, union], ', ');
  return head ? Prisma.sql`${head}, ${ctes}` : Prisma.sql`WITH ${ctes}`;
}

/** The facet conditions on `oc` (applied after the cohort is built). TRUE when none are set. */
export function ocFilter(filter: OutreachFilter): Prisma.Sql {
  const conds: Prisma.Sql[] = [];
  if (filter.channels?.length) conds.push(Prisma.sql`oc.channel = ANY(${filter.channels}::text[])`);
  if (filter.refId) conds.push(Prisma.sql`oc.ref_id = ${filter.refId}`);
  if (filter.accountId) conds.push(Prisma.sql`oc.account_id = ${filter.accountId}`);
  if (filter.workspaceId) conds.push(Prisma.sql`oc.ws = ${filter.workspaceId}`);
  if (filter.userId) conds.push(Prisma.sql`oc.launched_by = ${filter.userId}`);
  if (filter.domain) conds.push(Prisma.sql`split_part(oc.email, '@', 2) = ${filter.domain.toLowerCase()}`);
  if (filter.day) conds.push(Prisma.sql`${DAY_EXPR} = ${filter.day}`);
  return conds.length ? Prisma.join(conds, ' AND ') : Prisma.sql`TRUE`;
}

/** The India-time day of the send, YYYY-MM-DD (the columns hold UTC wall-clock). */
export const DAY_EXPR = Prisma.raw(`to_char((oc.sent_at AT TIME ZONE 'UTC') AT TIME ZONE 'Asia/Kolkata', 'YYYY-MM-DD')`);

/** The yes/no an outcome selects, over `oc`. */
export function outcomeSql(outcome: OutreachOutcome | 'all'): Prisma.Sql {
  switch (outcome) {
    case 'all': case 'sent': return Prisma.sql`TRUE`;
    case 'delivered': return Prisma.sql`oc.delivered`;
    case 'bounced': return Prisma.sql`oc.bounced`;
    case 'opened': return Prisma.sql`oc.opened`;
    case 'unopened': return Prisma.sql`(oc.delivered AND NOT oc.opened)`;
    case 'replied': return Prisma.sql`oc.replied`;
    case 'unsubscribed': return Prisma.sql`oc.unsubscribed`;
  }
}

/** The aggregate columns every funnel query selects (over `oc`). */
export const FUNNEL_AGGREGATES = Prisma.sql`
  count(*)::int AS sent,
  count(*) FILTER (WHERE oc.delivered)::int AS delivered,
  count(*) FILTER (WHERE oc.bounced)::int AS bounced,
  count(*) FILTER (WHERE oc.opened)::int AS opened,
  count(*) FILTER (WHERE oc.replied)::int AS replied,
  count(*) FILTER (WHERE oc.unsubscribed)::int AS unsubscribed`;

export const toFunnel = (r: Record<string, unknown> | undefined): FunnelCounts => ({
  sent: n(r?.sent), delivered: n(r?.delivered), bounced: n(r?.bounced), opened: n(r?.opened), replied: n(r?.replied), unsubscribed: n(r?.unsubscribed),
});

/** The funnel per channel (a channel with no emails is present with zeros). */
export async function outreachFunnel(scope: OutreachScope, win: MetricWindow, filter: OutreachFilter = {}): Promise<Record<OutreachChannel, FunnelCounts>> {
  const rows = await prisma.$queryRaw<Record<string, unknown>[]>`
    ${outreachCohortSql(scope, win, filter)}
    SELECT oc.channel, ${FUNNEL_AGGREGATES} FROM oc WHERE ${ocFilter(filter)} GROUP BY oc.channel`;
  const out: Record<OutreachChannel, FunnelCounts> = { CAMPAIGN: { ...EMPTY_FUNNEL }, QUICK_SEND: { ...EMPTY_FUNNEL }, RECRUITER: { ...EMPTY_FUNNEL } };
  for (const r of rows) out[r.channel as OutreachChannel] = toFunnel(r);
  return out;
}

export interface LedgerChannelTotals {
  /** Messages that left. */
  emails: number;
  /** Addresses on them (To + Cc + Bcc). */
  people: number;
  /** Messages that failed to leave. */
  failed: number;
}

/** What left, per source, from the send ledger (the same numbers as the Organization page's "Everything sent"). */
export async function ledgerByChannel(
  scope: OutreachScope,
  win: Required<MetricWindow>,
  filter: Pick<OutreachFilter, 'workspaceId' | 'userId' | 'accountId' | 'refId'> = {},
): Promise<Record<LedgerSource, LedgerChannelTotals>> {
  const workspaceIds = filter.workspaceId ? [filter.workspaceId] : scope.workspaceId ? [scope.workspaceId] : undefined;
  const L = ledgerSql({
    organizationId: scope.organizationId, from: win.from, to: win.to, status: 'ALL',
    ...(workspaceIds ? { workspaceIds } : {}), ...(filter.userId ? { userIds: [filter.userId] } : {}), ...(filter.accountId ? { accountIds: [filter.accountId] } : {}), ...(filter.refId ? { refId: filter.refId } : {}),
  });
  const rows = await prisma.$queryRaw<Record<string, unknown>[]>`${L}
    SELECT source, COALESCE(SUM(sent), 0)::int AS emails, COALESCE(SUM(CASE WHEN sent = 1 THEN people END), 0)::int AS people, COALESCE(SUM(failed), 0)::int AS failed FROM f GROUP BY source`;
  const out = {} as Record<LedgerSource, LedgerChannelTotals>;
  for (const s of ['CAMPAIGN', 'QUICK_SEND', 'RECRUITER', 'INBOX_REPLY'] as LedgerSource[]) out[s] = { emails: 0, people: 0, failed: 0 };
  for (const r of rows) out[r.source as LedgerSource] = { emails: n(r.emails), people: n(r.people), failed: n(r.failed) };
  return out;
}

/** A bare Date → the UTC wall-clock our timestamp columns hold, for SQL written by callers of this module. */
export const sqlTime = utcTimestamp;
