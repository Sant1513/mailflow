import { prisma } from '@/lib/db/client';
import { utcTimestamp } from '@/lib/db/utcTimestamp';
import { EmailJobStatus, MessageDirection, MessageClassification, Prisma } from '@prisma/client';
import { conversationBuckets, resolutionRate } from '@/lib/metrics/conversations';
import { campaignEngagement, campaignEngagementByCampaign, campaignOpenHits } from '@/lib/metrics/engagement';
import { bouncedAddressesBlockedCount, unsubscribedCount } from '@/lib/metrics/unsubscribes';
import {
  barWidth,
  bucketByDay,
  dayRange,
  distinctByBar,
  failureRateByDay,
  overallFailurePct,
  windowStart,
  type DayPoint,
  type DistinctCounts,
  type DistinctCount,
  type FailureRatePoint,
} from '@/lib/analytics/series';

/**
 * §85/§86/§127 numbers. Every figure here is a real count over real rows —
 * nothing is estimated or sampled — and every query is scoped by
 * organization or workspace so a workspace dashboard can never see
 * another workspace's traffic.
 *
 * Volumes are bounded by the day window, and the per-day series are
 * bucketed in JS from `select: { sentAt }` rows rather than a raw SQL
 * date_trunc, so the same code runs against any Postgres and stays under
 * Prisma's typed client.
 */

export type Scope = { organizationId: string } | { workspaceId: string };

export function jobScope(scope: Scope) {
  return 'workspaceId' in scope
    ? { campaign: { workspaceId: scope.workspaceId } }
    : { campaign: { organizationId: scope.organizationId } };
}

export function conversationScope(scope: Scope) {
  return 'workspaceId' in scope
    ? { workspaceId: scope.workspaceId }
    : { organizationId: scope.organizationId };
}

/**
 * Emails sent and replies received in [from, to) — the period before the one on screen, for
 * the dashboard's "vs last period" change.
 */
export async function periodCounts(scope: Scope, from: Date, to: Date): Promise<{ emailsSent: number; replies: number }> {
  const [emailsSent, replies] = await Promise.all([
    prisma.emailJob.count({ where: { ...jobScope(scope), status: EmailJobStatus.SENT, sentAt: { gte: from, lt: to } } }),
    prisma.conversationMessage.count({
      where: { conversation: conversationScope(scope), direction: MessageDirection.INBOUND, classification: MessageClassification.HUMAN_REPLY, receivedAt: { gte: from, lt: to } },
    }),
  ]);
  return { emailsSent, replies };
}

/** Percentage change, or null when there is nothing to compare with. */
export function changePct(current: number, previous: number): number | null {
  if (previous <= 0) return null;
  return Math.round(((current - previous) / previous) * 100);
}

export interface Totals {
  emailsSent: number;
  emailsPending: number;
  emailsFailed: number;
  replies: number;
  /** Unread conversations (delivery-report-only threads left out, as in the Inbox). */
  unread: number;
  /** "Needs reply" (status OPEN or IN_PROGRESS) — what the Inbox's Open rail shows. Named openConversations for older callers. */
  openConversations: number;
  /** "Awaiting reply" (status WAITING_FOR_STUDENT): we wrote, nobody has answered yet. Not part of "open". */
  awaitingConversations: number;
  resolvedConversations: number;
  /** Resolution rate (0–1) = resolved ÷ conversations a person wrote in; null when nobody has written back. */
  resolutionRate: number | null;
  followUpsDue: number;
}

export async function totals(scope: Scope, now = new Date(), since?: Date): Promise<Totals> {
  const jobWhere = jobScope(scope);
  const convWhere = conversationScope(scope);
  const [
    emailsSent,
    emailsPending,
    emailsFailed,
    replies,
    buckets,
    followUpsDue,
  ] = await Promise.all([
    prisma.emailJob.count({ where: { ...jobWhere, status: EmailJobStatus.SENT, ...(since ? { sentAt: { gte: since } } : {}) } }),
    prisma.emailJob.count({
      where: { ...jobWhere, status: { in: [EmailJobStatus.QUEUED, EmailJobStatus.SENDING] } },
    }),
    prisma.emailJob.count({ where: { ...jobWhere, status: EmailJobStatus.FAILED, ...(since ? { lastAttemptAt: { gte: since } } : {}) } }),
    prisma.conversationMessage.count({
      where: {
        conversation: convWhere,
        direction: MessageDirection.INBOUND,
        classification: MessageClassification.HUMAN_REPLY,
        ...(since ? { receivedAt: { gte: since } } : {}),
      },
    }),
    // One definition of open / awaiting / resolved for every page (lib/metrics/conversations.ts).
    conversationBuckets(scope),
    prisma.followUp.count({
      where: { conversation: convWhere, completed: false, dueDate: { lte: now } },
    }),
  ]);
  return {
    emailsSent,
    emailsPending,
    emailsFailed,
    replies,
    unread: buckets.unread,
    openConversations: buckets.needsReply,
    awaitingConversations: buckets.awaitingReply,
    resolvedConversations: buckets.resolved,
    resolutionRate: resolutionRate(buckets),
    followUpsDue,
  };
}

export interface DailySeries {
  days: number;
  emailsByDay: DayPoint[];
  /** Different people and different campaigns behind each bar of emailsByDay (and the whole window). */
  emailsDetail: DistinctCounts;
  repliesByDay: DayPoint[];
  failureByDay: FailureRatePoint[];
  /** Window-wide failure percentage, null if nothing was attempted. */
  failurePct: number | null;
}

export async function dailySeries(scope: Scope, days: number, now = new Date()): Promise<DailySeries> {
  const since = windowStart(days, now);
  const jobWhere = jobScope(scope);
  const convWhere = conversationScope(scope);

  const [sentRows, failedRows, replyRows] = await Promise.all([
    prisma.emailJob.findMany({
      where: { ...jobWhere, status: EmailJobStatus.SENT, sentAt: { gte: since } },
      select: { sentAt: true, toEmail: true, campaignId: true },
    }),
    prisma.emailJob.findMany({
      where: { ...jobWhere, status: EmailJobStatus.FAILED, lastAttemptAt: { gte: since } },
      select: { lastAttemptAt: true },
    }),
    prisma.conversationMessage.findMany({
      where: {
        conversation: convWhere,
        direction: MessageDirection.INBOUND,
        classification: MessageClassification.HUMAN_REPLY,
        receivedAt: { gte: since },
      },
      select: { receivedAt: true },
    }),
  ]);

  const emailsByDay = bucketByDay(sentRows.map((r) => r.sentAt), days, now);
  const failedByDay = bucketByDay(failedRows.map((r) => r.lastAttemptAt), days, now);
  const repliesByDay = bucketByDay(replyRows.map((r) => r.receivedAt), days, now);
  const sentTotal = emailsByDay.reduce((a, p) => a + p.value, 0);
  const failedTotal = failedByDay.reduce((a, p) => a + p.value, 0);

  return {
    days,
    emailsByDay,
    emailsDetail: distinctByBar(sentRows.map((r) => ({ at: r.sentAt, person: r.toEmail, ref: r.campaignId })), days, now),
    repliesByDay,
    failureByDay: failureRateByDay(emailsByDay, failedByDay),
    failurePct: overallFailurePct(sentTotal, failedTotal),
  };
}

export interface RecruiterSeries {
  /** Recruiters emailed per day by ordinary Recruiter Bulk Sends (round 1). */
  sendsByDay: DayPoint[];
  /** Recruiters emailed per day by Recruiter Follow-ups (round 2 and later). */
  followUpsByDay: DayPoint[];
  /** The whole window (including the partial first day), what the drill list opens. */
  sends: number;
  followUps: number;
  /** Different recruiters emailed and different sends behind each bar, for the hover. Missing if that count could not be read. */
  sendsDetail?: DistinctCounts;
  followUpsDetail?: DistinctCounts;
}

/**
 * How many different recruiters were emailed, and by how many different sends, per bar of the chart and over
 * the whole window, for first sends and follow-ups apart. Counts only recruiters whose email actually went out
 * (SENT, or BOUNCED later: the message was still delivered to the mail system), the same people the drill list shows.
 * A "send" here is one Recruiter Bulk Send, or one follow-up round.
 */
async function recruiterDistinct(scope: Scope, days: number, now: Date): Promise<{ sends: DistinctCounts; followUps: DistinctCounts }> {
  const since = windowStart(days, now);
  const keys = dayRange(days, now);
  const width = barWidth(days);
  const owner = 'workspaceId' in scope ? Prisma.sql`b."workspaceId" = ${scope.workspaceId}` : Prisma.sql`b."organizationId" = ${scope.organizationId}`;
  // The bar a send falls in is counted from the first day shown (a day, or a 7-day chunk); the partial day before it gets
  // a negative bar number and only counts in the window total (bucket IS NULL is the grouping set of the whole window).
  const rows = await prisma.$queryRaw<{ bucket: number | bigint | null; follow_up: boolean; people: number | bigint; refs: number | bigint }[]>`
    WITH x AS (
      SELECT FLOOR(((((g."sentAt" AT TIME ZONE 'UTC') AT TIME ZONE 'Asia/Kolkata')::date - ${keys[0]!}::date)::numeric) / ${width}::numeric)::int AS bucket,
             (b."parentBlastId" IS NOT NULL) AS follow_up,
             lower(trim(r."email")) AS person,
             b."id" AS ref
      FROM "RecruiterBlastRecipient" r
      JOIN "RecruiterBlastGroup" g ON g."id" = r."groupId"
      JOIN "RecruiterBlast" b ON b."id" = g."blastId"
      WHERE ${owner} AND g."status" = 'SENT' AND r."status" IN ('SENT', 'BOUNCED') AND g."sentAt" >= ${utcTimestamp(since)}
    )
    SELECT bucket, follow_up, COUNT(DISTINCT person)::int AS people, COUNT(DISTINCT ref)::int AS refs
    FROM x
    GROUP BY GROUPING SETS ((bucket, follow_up), (follow_up))`;
  const make = (): DistinctCounts => ({ byBar: {}, total: { people: 0, refs: 0 } });
  const out = { sends: make(), followUps: make() };
  for (const r of rows) {
    const into = r.follow_up ? out.followUps : out.sends;
    const counts: DistinctCount = { people: Number(r.people ?? 0), refs: Number(r.refs ?? 0) };
    if (r.bucket === null || r.bucket === undefined) {
      into.total = counts;
      continue;
    }
    const first = keys[Number(r.bucket) * width];
    if (first !== undefined && Number(r.bucket) >= 0) into.byBar[first] = counts;
  }
  return out;
}

/**
 * Recruiter Bulk Send emails per day, split into first sends and follow-ups: one email per recruiter (a Bcc
 * message to 250 recruiters counts 250, the way the Recruiter Send page counts "sent"), by the time the
 * Gmail message went out. Counted in SQL (a quarter of a million recruiters is too many rows to pull) and
 * bucketed by India-time day like every other series on the dashboard.
 */
export async function recruiterSentByDay(scope: Scope, days: number, now = new Date()): Promise<RecruiterSeries> {
  const since = windowStart(days, now);
  const owner = 'workspaceId' in scope ? Prisma.sql`b."workspaceId" = ${scope.workspaceId}` : Prisma.sql`b."organizationId" = ${scope.organizationId}`;
  // sentAt is stored as UTC wall-clock without a zone: say so, then read it as India time (right in any database zone).
  const emails = prisma.$queryRaw<{ day: string; follow_up: boolean; n: number | bigint }[]>`
    SELECT to_char((g."sentAt" AT TIME ZONE 'UTC') AT TIME ZONE 'Asia/Kolkata', 'YYYY-MM-DD') AS day,
           (b."parentBlastId" IS NOT NULL) AS follow_up,
           SUM(g."recipientCount")::int AS n
    FROM "RecruiterBlastGroup" g
    JOIN "RecruiterBlast" b ON b."id" = g."blastId"
    WHERE ${owner} AND g."status" = 'SENT' AND g."sentAt" >= ${utcTimestamp(since)}
    GROUP BY 1, 2`;
  // The hover details are a nice-to-have: if they cannot be counted the bars and totals still show.
  const detail = recruiterDistinct(scope, days, now).catch((err) => {
    console.error('[dashboard] recruiter people/send counts', err);
    return null;
  });
  const [rows, distinct] = await Promise.all([emails, detail]);
  const keys = dayRange(days, now);
  const empty = () => new Map<string, number>(keys.map((k) => [k, 0]));
  const sends = empty();
  const followUps = empty();
  let sendsTotal = 0;
  let followUpsTotal = 0;
  for (const r of rows) {
    const n = Number(r.n ?? 0);
    if (r.follow_up) followUpsTotal += n;
    else sendsTotal += n;
    const into = r.follow_up ? followUps : sends;
    if (into.has(r.day)) into.set(r.day, (into.get(r.day) ?? 0) + n);
  }
  const points = (m: Map<string, number>): DayPoint[] => keys.map((day) => ({ day, value: m.get(day) ?? 0 }));
  return {
    sendsByDay: points(sends),
    followUpsByDay: points(followUps),
    sends: sendsTotal,
    followUps: followUpsTotal,
    ...(distinct ? { sendsDetail: distinct.sends, followUpsDetail: distinct.followUps } : {}),
  };
}

export interface CampaignPerformanceRow {
  id: string;
  name: string;
  status: string;
  workspaceName: string;
  sent: number;
  failed: number;
  skipped: number;
  failurePct: number | null;
  /** Emails that were delivered (sent and not bounced): what every rate below divides by. */
  delivered: number;
  bounced: number;
  /** Delivered emails a person opened (once per email) — never more than delivered. */
  opens: number;
  /** Delivered emails a person clicked a link in (once per email). */
  clicks: number;
  /** Every open hit by a person ("total opens"): one email opened five times counts five here and once in `opens`. */
  totalOpens: number;
  /** Delivered emails with a person's reply in their own thread. */
  replied: number;
  /** Percent of delivered, one decimal, never above 100. */
  openRate: number | null;
  clickRate: number | null;
  replyRate: number | null;
  updatedAt: Date;
}

/** §127 "Campaign performance": the most recently active campaigns with real job counts. */
export async function campaignPerformance(scope: Scope, limit = 10): Promise<CampaignPerformanceRow[]> {
  const where = 'workspaceId' in scope ? { workspaceId: scope.workspaceId } : { organizationId: scope.organizationId };
  const campaigns = await prisma.campaign.findMany({
    where: { ...where, status: { notIn: ['DRAFT'] } },
    orderBy: { updatedAt: 'desc' },
    take: limit,
    select: { id: true, name: true, status: true, updatedAt: true, workspace: { select: { name: true } } },
  });
  if (campaigns.length === 0) return [];

  const ids = campaigns.map((c) => c.id);
  // Opens, clicks and replies are counted per delivered email (lib/metrics/engagement.ts), so a rate cannot pass 100%.
  const [grouped, engagement, openHits] = await Promise.all([
    prisma.emailJob.groupBy({
      by: ['campaignId', 'status'],
      where: { campaignId: { in: ids } },
      _count: { _all: true },
    }),
    campaignEngagementByCampaign(ids),
    campaignOpenHits(ids),
  ]);
  const count = (id: string, status: EmailJobStatus) =>
    grouped.find((g) => g.campaignId === id && g.status === status)?._count._all ?? 0;
  const pct1 = (rate: number | null) => (rate === null ? null : Math.round(rate * 1000) / 10);

  return campaigns.map((c) => {
    const sent = count(c.id, EmailJobStatus.SENT);
    const failed = count(c.id, EmailJobStatus.FAILED);
    const e = engagement.get(c.id)!;
    return {
      id: c.id,
      name: c.name,
      status: c.status,
      workspaceName: c.workspace.name,
      sent,
      failed,
      skipped: count(c.id, EmailJobStatus.SKIPPED),
      failurePct: overallFailurePct(sent, failed),
      delivered: e.delivered,
      bounced: e.bounced,
      opens: e.opened,
      clicks: e.clicked,
      totalOpens: openHits.get(c.id) ?? 0,
      replied: e.replied,
      openRate: pct1(e.openRate.rate),
      clickRate: pct1(e.clickRate.rate),
      replyRate: pct1(e.replyRate.rate),
      updatedAt: c.updatedAt,
    };
  });
}

// ── Tracking engagement stats ─────────────────────────────────────────────

export interface TrackingStats {
  /** Emails sent in the window that a person opened (once per email). Same definition as the campaign table and the drill. */
  uniqueOpens: number;
  uniqueClicks: number;
  /** People who opted out (reason UNSUBSCRIBED) in the window. Bounced addresses are NOT in here (DASH-01). */
  unsubscribes: number;
  /** Addresses blocked because they bounced, in the window. */
  bouncedBlocked: number;
  /** Sent minus bounced: what the two rates divide by. */
  delivered: number;
  /** Percent of delivered, one decimal. */
  openRate: number | null;
  clickRate: number | null;
}

/** Workspace- or org-scoped engagement of the emails sent in the window (see lib/metrics/engagement.ts for the definition). */
export async function trackingStats(scope: Scope, since?: Date): Promise<TrackingStats> {
  const win = { from: since };
  const [e, unsubscribes, bouncedBlocked] = await Promise.all([campaignEngagement(scope, win), unsubscribedCount(scope, win), bouncedAddressesBlockedCount(scope, win)]);
  const pct1 = (rate: number | null) => (rate === null ? null : Math.round(rate * 1000) / 10);
  return {
    uniqueOpens: e.opened,
    uniqueClicks: e.clicked,
    unsubscribes,
    bouncedBlocked,
    delivered: e.delivered,
    openRate: pct1(e.openRate.rate),
    clickRate: pct1(e.clickRate.rate),
  };
}

export interface UserActivityRow {
  id: string;
  name: string;
  email: string;
  role: string;
  status: string;
  lastLoginAt: Date | null;
  /** Audited actions by this user inside the window. */
  actions: number;
  emailsSent: number;
}

/** §127 "User activity": audited actions + emails sent per user in the window. */
export async function userActivity(organizationId: string, days: number, now = new Date()): Promise<UserActivityRow[]> {
  const since = windowStart(days, now);
  const [users, actions, sent] = await Promise.all([
    prisma.user.findMany({
      where: { organizationId },
      orderBy: { lastLoginAt: { sort: 'desc', nulls: 'last' } },
      select: { id: true, name: true, email: true, role: true, status: true, lastLoginAt: true },
    }),
    prisma.auditLog.groupBy({
      by: ['actorId'],
      where: { organizationId, createdAt: { gte: since }, actorId: { not: null } },
      _count: { _all: true },
    }),
    prisma.emailJob.groupBy({
      by: ['campaignId'],
      where: { campaign: { organizationId }, status: EmailJobStatus.SENT, sentAt: { gte: since } },
      _count: { _all: true },
    }),
  ]);

  // Emails are attributed to the campaign creator — the person who pressed send.
  const creators = sent.length
    ? await prisma.campaign.findMany({
        where: { id: { in: sent.map((s) => s.campaignId) } },
        select: { id: true, createdById: true },
      })
    : [];
  const sentByUser = new Map<string, number>();
  for (const s of sent) {
    const creator = creators.find((c) => c.id === s.campaignId)?.createdById;
    if (creator) sentByUser.set(creator, (sentByUser.get(creator) ?? 0) + s._count._all);
  }
  const actionsByUser = new Map(actions.map((a) => [a.actorId as string, a._count._all]));

  return users.map((u) => ({
    ...u,
    actions: actionsByUser.get(u.id) ?? 0,
    emailsSent: sentByUser.get(u.id) ?? 0,
  }));
}

export interface OrgCounts {
  users: number;
  activeUsers: number;
  workspaces: number;
  contacts: number;
  datasets: number;
  campaigns: number;
  aiCalls: number;
}

export async function orgCounts(organizationId: string, days: number, now = new Date()): Promise<OrgCounts> {
  const since = windowStart(days, now);
  const [users, activeUsers, workspaces, contacts, datasets, campaigns, aiCalls] = await Promise.all([
    prisma.user.count({ where: { organizationId } }),
    prisma.user.count({ where: { organizationId, status: 'ACTIVE', lastLoginAt: { gte: since } } }),
    prisma.workspace.count({ where: { organizationId } }),
    prisma.contact.count({ where: { organizationId } }),
    prisma.dataset.count({ where: { workspace: { organizationId } } }),
    prisma.campaign.count({ where: { organizationId } }),
    prisma.aiUsage.count({ where: { organizationId, createdAt: { gte: since } } }),
  ]);
  return { users, activeUsers, workspaces, contacts, datasets, campaigns, aiCalls };
}

/** Clamp the `?days=` query to the supported presets so a URL can't ask for 10 years. */
export function parseDays(raw: string | string[] | undefined, fallback = 30): number {
  const n = Number(Array.isArray(raw) ? raw[0] : raw);
  return [7, 30, 90].includes(n) ? n : fallback;
}

// ── §140 Response Times ───────────────────────────────────────────────────

export interface ResponseTimeMetrics {
  /** Average first response time in minutes; null if no data. */
  frtMinutes: number | null;
  /** Average response time across all inbound→outbound pairs; null if no data. */
  artMinutes: number | null;
  /** Conversations with at least one outbound reply in the window. */
  respondedConversations: number;
  /** Total conversations created in the window. */
  totalConversations: number;
  /** Reply rate 0–100 (responded / total). */
  replyRate: number | null;
}

const NOISE_CLASSIFICATIONS = [
  MessageClassification.BOUNCE,
  MessageClassification.DELIVERY_FAILURE,
  MessageClassification.OUT_OF_OFFICE,
  MessageClassification.AUTO_REPLY,
];

function avgMinutes(values: number[]): number | null {
  if (values.length === 0) return null;
  return Math.round(values.reduce((a, b) => a + b, 0) / values.length);
}

function calcResponseTimes(conversations: Array<{
  messages: Array<{ direction: string; sentAt: Date | null; receivedAt: Date | null }>;
}>): { frtValues: number[]; artValues: number[]; responded: number } {
  const frtValues: number[] = [];
  const artValues: number[] = [];
  let responded = 0;

  for (const conv of conversations) {
    const msgs = conv.messages;
    const firstInbound = msgs.find((m) => m.direction === MessageDirection.INBOUND);
    const firstOutbound = msgs.find((m) => m.direction === MessageDirection.OUTBOUND);

    if (firstInbound && firstOutbound) {
      const inAt = firstInbound.receivedAt ?? firstInbound.sentAt;
      const outAt = firstOutbound.sentAt;
      if (inAt && outAt && outAt > inAt) {
        frtValues.push((outAt.getTime() - inAt.getTime()) / 60_000);
        responded++;
      }
    }

    let lastInbound: Date | null = null;
    for (const msg of msgs) {
      const t = msg.receivedAt ?? msg.sentAt;
      if (!t) continue;
      if (msg.direction === MessageDirection.INBOUND) {
        lastInbound = t;
      } else if (msg.direction === MessageDirection.OUTBOUND && lastInbound) {
        const delta = (t.getTime() - lastInbound.getTime()) / 60_000;
        if (delta >= 0) artValues.push(delta);
        lastInbound = null;
      }
    }
  }

  return { frtValues, artValues, responded };
}

export async function responseTimeMetrics(scope: Scope, days: number, now = new Date()): Promise<ResponseTimeMetrics> {
  const since = windowStart(days, now);
  const convWhere = conversationScope(scope);

  const conversations = await prisma.conversation.findMany({
    where: { ...convWhere, createdAt: { gte: since } },
    select: {
      messages: {
        orderBy: { sentAt: 'asc' },
        where: { classification: { notIn: NOISE_CLASSIFICATIONS } },
        select: { direction: true, sentAt: true, receivedAt: true },
      },
    },
  });

  const { frtValues, artValues, responded } = calcResponseTimes(conversations);
  const total = conversations.length;

  return {
    frtMinutes: avgMinutes(frtValues),
    artMinutes: avgMinutes(artValues),
    respondedConversations: responded,
    totalConversations: total,
    replyRate: total > 0 ? Math.round((responded / total) * 100) : null,
  };
}

export interface UserResponseTimeRow {
  userId: string;
  userName: string | null;
  userEmail: string;
  frtMinutes: number | null;
  artMinutes: number | null;
  respondedConversations: number;
  totalAssignedConversations: number;
}

export async function responseTimesByUser(organizationId: string, days: number, now = new Date()): Promise<UserResponseTimeRow[]> {
  const since = windowStart(days, now);

  const conversations = await prisma.conversation.findMany({
    where: { organizationId, createdAt: { gte: since }, assigneeId: { not: null } },
    select: {
      assigneeId: true,
      assignee: { select: { id: true, name: true, email: true } },
      messages: {
        orderBy: { sentAt: 'asc' },
        where: { classification: { notIn: NOISE_CLASSIFICATIONS } },
        select: { direction: true, sentAt: true, receivedAt: true },
      },
    },
  });

  const userMap = new Map<string, {
    user: { id: string; name: string | null; email: string };
    convs: typeof conversations;
  }>();

  for (const conv of conversations) {
    if (!conv.assigneeId || !conv.assignee) continue;
    const uid = conv.assigneeId;
    if (!userMap.has(uid)) userMap.set(uid, { user: conv.assignee, convs: [] });
    userMap.get(uid)!.convs.push(conv);
  }

  return [...userMap.values()].map(({ user, convs }) => {
    const { frtValues, artValues, responded } = calcResponseTimes(convs);
    return {
      userId: user.id,
      userName: user.name,
      userEmail: user.email,
      frtMinutes: avgMinutes(frtValues),
      artMinutes: avgMinutes(artValues),
      respondedConversations: responded,
      totalAssignedConversations: convs.length,
    };
  });
}

// ── §36 approvals ─────────────────────────────────────────────────────────

export interface ApprovalDayPoint {
  day: string;
  submitted: number;
  approved: number;
  rejected: number;
}

export interface ApprovalStats {
  pending: number;
  approved: number;
  rejected: number;
  /** Median hours from submission to decision inside the window; null if none decided. */
  medianWaitHours: number | null;
  /** Oldest pending request, in hours; null if none. */
  oldestPendingHours: number | null;
  byDay: ApprovalDayPoint[];
}

function median(values: number[]): number | null {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[mid]! : (sorted[mid - 1]! + sorted[mid]!) / 2;
}

/** Requests, approvals and rejections by day plus the current queue; scoped like everything else. */
export async function approvalStats(scope: Scope, days: number, now = new Date()): Promise<ApprovalStats> {
  const since = windowStart(days, now);
  const where = 'workspaceId' in scope ? { workspaceId: scope.workspaceId } : { organizationId: scope.organizationId };

  const [pendingRows, decided, submitted] = await Promise.all([
    prisma.campaign.findMany({ where: { ...where, status: 'PENDING_APPROVAL' }, select: { submittedAt: true } }),
    prisma.campaign.findMany({
      where: { ...where, OR: [{ approvedAt: { gte: since } }, { rejectedAt: { gte: since } }] },
      select: { submittedAt: true, approvedAt: true, rejectedAt: true },
    }),
    prisma.campaign.findMany({ where: { ...where, submittedAt: { gte: since } }, select: { submittedAt: true } }),
  ]);

  const submittedByDay = bucketByDay(submitted.map((c) => c.submittedAt), days, now);
  const approvedByDay = bucketByDay(decided.map((c) => c.approvedAt), days, now);
  const rejectedByDay = bucketByDay(decided.map((c) => c.rejectedAt), days, now);

  const waits = decided
    .map((c) => {
      const decidedAt = c.approvedAt ?? c.rejectedAt;
      return c.submittedAt && decidedAt ? (decidedAt.getTime() - c.submittedAt.getTime()) / 3_600_000 : null;
    })
    .filter((h): h is number => h !== null && h >= 0);

  const oldest = pendingRows.map((p) => p.submittedAt).filter((d): d is Date => !!d).sort((a, b) => a.getTime() - b.getTime())[0];

  return {
    pending: pendingRows.length,
    approved: decided.filter((c) => c.approvedAt).length,
    rejected: decided.filter((c) => c.rejectedAt).length,
    medianWaitHours: median(waits) === null ? null : Math.round(median(waits)! * 10) / 10,
    oldestPendingHours: oldest ? Math.round(((now.getTime() - oldest.getTime()) / 3_600_000) * 10) / 10 : null,
    byDay: submittedByDay.map((p, i) => ({
      day: p.day,
      submitted: p.value,
      approved: approvedByDay[i]?.value ?? 0,
      rejected: rejectedByDay[i]?.value ?? 0,
    })),
  };
}
