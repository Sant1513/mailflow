import { Prisma } from '@prisma/client';
import { prisma } from '@/lib/db/client';
import { CLICK_TOO_FAST_MS, OPEN_TOO_FAST_MS } from '@/lib/email/botDetect';
import { rated, type MetricScope, type MetricWindow, type Rated } from '@/lib/metrics/types';
import { QUICK_SEND_DESCRIPTIONS, campaignScopeSql, isWorkspaceScope, n, windowSql } from '@/lib/metrics/sql';

/**
 * What happened to the campaign and Quick Send emails (EmailJob rows) sent in a period: one cohort, one
 * definition per word, used by the dashboard, the campaign table, the campaign pages, Reports,
 * Deliverability and the delivery funnel (DASH-03, DASH-06, DASH-07, CAMP-01/03/04/08/09/14, INS-01/03/06).
 *
 * THE COHORT is the emails SENT in the window (status SENT, by sentAt). Every figure below counts those
 * emails, so a count can never exceed its cohort and a rate can never exceed 100%:
 *
 *   sent        the cohort.
 *   bounced     the recipient's address has a BOUNCED suppression created at or after the send (anywhere in the
 *               organisation: bounces are one shared list, lib/suppressions/scope.ts).
 *   delivered   sent − bounced (hard bounces only; soft bounces are not suppressions and are not counted here).
 *   opened      delivered, with at least one OPEN hit that is not flagged automated and arrived at least
 *               OPEN_TOO_FAST_MS (60 s) after the send. The 60 s rule is applied here at read time, so old events
 *               written before 4 Dec 2026 (never flagged) are judged by today's rule without rewriting any row.
 *   clicked     delivered, with a CLICK hit that is not automated and arrived at least CLICK_TOO_FAST_MS after.
 *   replied     delivered, and a person (classification HUMAN_REPLY, inbound) wrote in the email's own Gmail thread
 *               in the sending mailbox. Out-of-office, auto-replies and bounce notices do not count.
 *   unsubscribed  the address unsubscribed (that workspace's list) at or after the send. Not part of the funnel.
 *
 * Rates: open, click and reply divide by delivered; bounce divides by sent. All are Rated (count, of, rate).
 */

export type EngagementChannel = 'CAMPAIGN' | 'QUICK_SEND';

export interface EngagementFilter {
  campaignId?: string;
  campaignIds?: string[];
  batchId?: string;
  /** The campaign's creator (the person who launched it). */
  userId?: string;
  /** The mailbox that sent. */
  accountId?: string;
  channels?: EngagementChannel[];
  /** Free text (the drill's search box): recipient address, subject or campaign name. */
  search?: string;
}

export interface Engagement {
  sent: number;
  bounced: number;
  delivered: number;
  opened: number;
  clicked: number;
  replied: number;
  unsubscribed: number;
  openRate: Rated;
  clickRate: Rated;
  replyRate: Rated;
  bounceRate: Rated;
  unsubscribeRate: Rated;
}

/** What a number counts, as a filter on the cohort (also the `outcome` parameter of the drill). */
export type EngagementOutcome =
  | 'sent'
  | 'bounced'
  | 'delivered'
  | 'opened'
  | 'unopened'
  | 'clicked'
  | 'replied'
  | 'unsubscribed'
  // the delivery funnel: each email in exactly one of these (highest step reached)
  | 'stage:bounced'
  | 'stage:replied'
  | 'stage:opened'
  | 'stage:delivered';

export const ENGAGEMENT_OUTCOMES: EngagementOutcome[] = ['sent', 'bounced', 'delivered', 'opened', 'unopened', 'clicked', 'replied', 'unsubscribed', 'stage:bounced', 'stage:replied', 'stage:opened', 'stage:delivered'];

const OPEN_MIN_SECONDS = Prisma.raw(String(OPEN_TOO_FAST_MS / 1000));
const CLICK_MIN_SECONDS = Prisma.raw(String(CLICK_TOO_FAST_MS / 1000));

/**
 * The cohort as SQL: `WITH … g AS (…)`, one row per sent email with the yes/no columns bounced, delivered,
 * opened, clicked, replied, unsubscribed. Append `SELECT … FROM g`.
 * `scope` may be null when the filter already names the campaigns (their ids were authorised by the caller).
 */
export function engagementCohortSql(scope: MetricScope | null, win: MetricWindow = {}, filter: EngagementFilter = {}): Prisma.Sql {
  const conds: Prisma.Sql[] = [Prisma.sql`j."status" = 'SENT'`, windowSql(Prisma.sql`j."sentAt"`, win)];
  if (scope) conds.push(campaignScopeSql(scope, 'c'));
  if (filter.campaignId) conds.push(Prisma.sql`j."campaignId" = ${filter.campaignId}`);
  if (filter.campaignIds) conds.push(filter.campaignIds.length ? Prisma.sql`j."campaignId" = ANY(${filter.campaignIds}::text[])` : Prisma.sql`FALSE`);
  if (filter.batchId) conds.push(Prisma.sql`j."batchId" = ${filter.batchId}`);
  if (filter.userId) conds.push(Prisma.sql`c."createdById" = ${filter.userId}`);
  if (filter.accountId) conds.push(Prisma.sql`j."emailProviderAccountId" = ${filter.accountId}`);
  if (filter.search) {
    const like = `%${filter.search.replace(/[%_\\]/g, (ch) => `\\${ch}`)}%`;
    conds.push(Prisma.sql`(j."toEmail" ILIKE ${like} OR j."subject" ILIKE ${like} OR c."name" ILIKE ${like})`);
  }
  if (filter.channels?.length === 1) {
    conds.push(filter.channels[0] === 'QUICK_SEND' ? Prisma.sql`c."description" = ANY(${QUICK_SEND_DESCRIPTIONS}::text[])` : Prisma.sql`NOT (COALESCE(c."description", '') = ANY(${QUICK_SEND_DESCRIPTIONS}::text[]))`);
  }
  // The suppression lists are read only for the organisation(s) of the cohort.
  const orgOfScope = scope ? (isWorkspaceScope(scope) ? Prisma.sql`(SELECT "organizationId" FROM "Workspace" WHERE "id" = ${scope.workspaceId})` : Prisma.sql`${scope.organizationId}`) : null;
  const bouncedOrg = orgOfScope ? Prisma.sql`AND w."organizationId" = ${orgOfScope}` : Prisma.empty;
  const unsubWs = scope && isWorkspaceScope(scope) ? Prisma.sql`AND u."workspaceId" = ${scope.workspaceId}` : scope ? Prisma.sql`AND u."workspaceId" IN (SELECT "id" FROM "Workspace" WHERE "organizationId" = ${scope.organizationId})` : Prisma.empty;
  return Prisma.sql`
    WITH bounced_addr AS (
      SELECT sp."email", w."organizationId" AS org, MIN(sp."createdAt") AS at
      FROM "EmailSuppression" sp JOIN "Workspace" w ON w."id" = sp."workspaceId"
      WHERE sp."reason" = 'BOUNCED' ${bouncedOrg}
      GROUP BY 1, 2
    ),
    unsub AS (
      SELECT u."workspaceId", u."email", u."createdAt" AS at FROM "EmailSuppression" u WHERE u."reason" = 'UNSUBSCRIBED' ${unsubWs}
    ),
    s AS (
      SELECT j."id", j."campaignId", j."batchId", c."workspaceId", c."organizationId" AS org, c."createdById", j."sentAt", lower(btrim(j."toEmail")) AS email,
             j."gmailThreadId", j."emailProviderAccountId" AS account_id, (COALESCE(c."description", '') = ANY(${QUICK_SEND_DESCRIPTIONS}::text[])) AS quick
      FROM "EmailJob" j JOIN "Campaign" c ON c."id" = j."campaignId"
      WHERE ${Prisma.join(conds, ' AND ')}
    ),
    f AS (
      SELECT s.*,
             (b.at IS NOT NULL AND b.at >= s."sentAt") AS bounced,
             (un.at IS NOT NULL AND un.at >= s."sentAt") AS unsubscribed,
             EXISTS (SELECT 1 FROM "EmailTrackingEvent" e WHERE e."emailJobId" = s."id" AND e."type" = 'OPEN' AND e."automated" = false
                       AND e."createdAt" >= s."sentAt" + make_interval(secs => ${OPEN_MIN_SECONDS})) AS has_open,
             EXISTS (SELECT 1 FROM "EmailTrackingEvent" e WHERE e."emailJobId" = s."id" AND e."type" = 'CLICK' AND e."automated" = false
                       AND e."createdAt" >= s."sentAt" + make_interval(secs => ${CLICK_MIN_SECONDS})) AS has_click,
             (s."gmailThreadId" IS NOT NULL AND EXISTS (
                SELECT 1 FROM "Conversation" cv JOIN "ConversationMessage" m ON m."conversationId" = cv."id"
                WHERE cv."gmailThreadId" = s."gmailThreadId" AND cv."emailProviderAccountId" = s.account_id
                  AND m."direction" = 'INBOUND' AND m."classification" = 'HUMAN_REPLY')) AS has_reply
      FROM s
      LEFT JOIN bounced_addr b ON b.email = s.email AND b.org = s.org
      LEFT JOIN unsub un ON un."workspaceId" = s."workspaceId" AND un.email = s.email
    ),
    g AS (
      SELECT f."id", f."campaignId", f."batchId", f."workspaceId", f."createdById", f."sentAt", f.email, f."gmailThreadId", f.account_id, f.quick,
             f.bounced, f.unsubscribed,
             NOT f.bounced AS delivered,
             (NOT f.bounced AND f.has_open) AS opened,
             (NOT f.bounced AND f.has_click) AS clicked,
             (NOT f.bounced AND f.has_reply) AS replied
      FROM f
    )`;
}

/** The yes/no column (or expression) an outcome selects, over the cohort's `g`. */
export function outcomeConditionSql(outcome: EngagementOutcome): Prisma.Sql {
  switch (outcome) {
    case 'sent': return Prisma.sql`TRUE`;
    case 'bounced': case 'stage:bounced': return Prisma.sql`g.bounced`;
    case 'delivered': return Prisma.sql`g.delivered`;
    case 'opened': return Prisma.sql`g.opened`;
    case 'unopened': return Prisma.sql`(g.delivered AND NOT g.opened)`;
    case 'clicked': return Prisma.sql`g.clicked`;
    case 'replied': case 'stage:replied': return Prisma.sql`g.replied`;
    case 'unsubscribed': return Prisma.sql`g.unsubscribed`;
    case 'stage:opened': return Prisma.sql`(g.opened AND NOT g.replied)`;
    case 'stage:delivered': return Prisma.sql`(g.delivered AND NOT g.opened AND NOT g.replied)`;
  }
}

const AGGREGATES = Prisma.sql`
  count(*)::int AS sent,
  count(*) FILTER (WHERE g.bounced)::int AS bounced,
  count(*) FILTER (WHERE g.delivered)::int AS delivered,
  count(*) FILTER (WHERE g.opened)::int AS opened,
  count(*) FILTER (WHERE g.clicked)::int AS clicked,
  count(*) FILTER (WHERE g.replied)::int AS replied,
  count(*) FILTER (WHERE g.unsubscribed)::int AS unsubscribed`;

function toEngagement(r: Record<string, unknown> | undefined): Engagement {
  const sent = n(r?.sent), bounced = n(r?.bounced), delivered = n(r?.delivered), opened = n(r?.opened), clicked = n(r?.clicked), replied = n(r?.replied), unsubscribed = n(r?.unsubscribed);
  return {
    sent, bounced, delivered, opened, clicked, replied, unsubscribed,
    openRate: rated(opened, delivered),
    clickRate: rated(clicked, delivered),
    replyRate: rated(replied, delivered),
    bounceRate: rated(bounced, sent),
    unsubscribeRate: rated(unsubscribed, delivered),
  };
}

/** Everything about the emails sent in the window by campaigns and Quick Sends of the scope. */
export async function campaignEngagement(scope: MetricScope, win: MetricWindow = {}, filter: EngagementFilter = {}): Promise<Engagement> {
  const rows = await prisma.$queryRaw<Record<string, unknown>[]>`${engagementCohortSql(scope, win, filter)} SELECT ${AGGREGATES} FROM g`;
  return toEngagement(rows[0]);
}

/** The same, one entry per campaign (all time unless a window is given). Campaign ids must already be authorised. */
export async function campaignEngagementByCampaign(campaignIds: string[], win: MetricWindow = {}): Promise<Map<string, Engagement>> {
  const out = new Map<string, Engagement>(campaignIds.map((id) => [id, toEngagement(undefined)]));
  if (!campaignIds.length) return out;
  const rows = await prisma.$queryRaw<Record<string, unknown>[]>`${engagementCohortSql(null, win, { campaignIds })} SELECT g."campaignId" AS id, ${AGGREGATES} FROM g GROUP BY g."campaignId"`;
  for (const r of rows) out.set(String(r.id), toEngagement(r));
  return out;
}

/** The emails behind one number (one row per email, newest send first): its total and one page of ids. */
export async function campaignOutcomeIds(
  scope: MetricScope | null,
  win: MetricWindow,
  outcome: EngagementOutcome,
  filter: EngagementFilter = {},
  page: { skip?: number; take?: number } = {},
): Promise<{ total: number; ids: string[] }> {
  const cohort = engagementCohortSql(scope, win, filter);
  const where = outcomeConditionSql(outcome);
  const take = page.take ?? 50;
  const skip = page.skip ?? 0;
  const [count, rows] = await Promise.all([
    prisma.$queryRaw<{ n: number }[]>`${cohort} SELECT count(*)::int AS n FROM g WHERE ${where}`,
    prisma.$queryRaw<{ id: string }[]>`${cohort} SELECT g."id" FROM g WHERE ${where} ORDER BY g."sentAt" DESC, g."id" LIMIT ${take} OFFSET ${skip}`,
  ]);
  return { total: n(count[0]?.n), ids: rows.map((r) => r.id) };
}

/** Raw human open hits per campaign on delivered emails (every pixel fetch that counts as a person, ≥ 60 s after the send): the "Total opens" of a campaign. */
/**
 * The individual hits behind "Total opens" / "Total clicks" of a campaign: every OPEN (or CLICK) hit by a person, after the too-fast
 * limit, on an email that was delivered. One email opened five times is five hits here and one in the unique count.
 * Newest first; `ids` are EmailTrackingEvent ids, one page of them.
 */
export async function engagementHitIds(filter: EngagementFilter, type: 'OPEN' | 'CLICK', page: { skip?: number; take?: number } = {}): Promise<{ total: number; ids: string[] }> {
  const cohort = engagementCohortSql(null, {}, filter);
  const secs = type === 'OPEN' ? OPEN_MIN_SECONDS : CLICK_MIN_SECONDS;
  const where = Prisma.sql`g.delivered AND e."type" = ${type} AND e."automated" = false AND e."createdAt" >= g."sentAt" + make_interval(secs => ${secs})`;
  const [count, rows] = await Promise.all([
    prisma.$queryRaw<{ n: number }[]>`${cohort} SELECT count(*)::int AS n FROM g JOIN "EmailTrackingEvent" e ON e."emailJobId" = g."id" WHERE ${where}`,
    prisma.$queryRaw<{ id: string }[]>`${cohort} SELECT e."id" FROM g JOIN "EmailTrackingEvent" e ON e."emailJobId" = g."id" WHERE ${where} ORDER BY e."createdAt" DESC, e."id" LIMIT ${page.take ?? 50} OFFSET ${page.skip ?? 0}`,
  ]);
  return { total: n(count[0]?.n), ids: rows.map((r) => r.id) };
}

export async function campaignOpenHits(campaignIds: string[]): Promise<Map<string, number>> {
  const out = new Map<string, number>(campaignIds.map((id) => [id, 0]));
  if (!campaignIds.length) return out;
  const rows = await prisma.$queryRaw<{ id: string; hits: number }[]>`
    ${engagementCohortSql(null, {}, { campaignIds })}
    SELECT g."campaignId" AS id, count(*)::int AS hits
    FROM g JOIN "EmailTrackingEvent" e ON e."emailJobId" = g."id"
    WHERE g.delivered AND e."type" = 'OPEN' AND e."automated" = false
      AND e."createdAt" >= g."sentAt" + make_interval(secs => ${OPEN_MIN_SECONDS})
    GROUP BY 1`;
  for (const r of rows) out.set(r.id, n(r.hits));
  return out;
}

/** Conversations opened by replies to one campaign's emails (a person wrote in the email's own thread, mailbox-matched). */
export async function repliedConversationIds(campaignId: string): Promise<string[]> {
  const rows = await prisma.$queryRaw<{ id: string }[]>`
    ${engagementCohortSql(null, {}, { campaignId })}
    SELECT DISTINCT cv."id" FROM g JOIN "Conversation" cv ON cv."gmailThreadId" = g."gmailThreadId" AND cv."emailProviderAccountId" = g.account_id
    WHERE g.replied`;
  return rows.map((r) => r.id);
}
