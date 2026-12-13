import { Prisma } from '@prisma/client';
import { prisma } from '@/lib/db/client';
import { utcTimestamp } from '@/lib/db/utcTimestamp';
import { QUICK_SEND_DESCRIPTION, QUICK_SEND_ON_APPROVAL } from '@/lib/quickSend/stats';
import type { Channel, TimeWindow } from '@/lib/home/filters';
import { blastScopeSql, campaignScopeSql, canSeeRecruiter, type HomeScope } from '@/lib/home/scope';

/**
 * THE send cohort behind every Home and health number: one row per person per send that left a mailbox in the window,
 * with whether that address then bounced (a hard bounce) and why. Numerator and denominator of every rate come from
 * the same rows, so a rate can never exceed 100% (doc 04 §2).
 *
 *   campaign / quick   an EmailJob with status SENT; "bounced" = the address has a BOUNCED suppression linked to that campaign
 *                      (the DSN scan writes it; the job itself stays SENT)
 *   recruiter          a RecruiterBlastRecipient of a SENT Gmail message with status SENT or BOUNCED
 *
 * The window is the send time, in UTC instants (never a bare Date in SQL: utcTimestamp). The bounce may have been scanned
 * later than the window: that is the point of a cohort (a send's bounce rate keeps rising for a day or two).
 */

export type SendChannel = 'campaign' | 'quick' | 'recruiter';
export const SEND_CHANNELS: SendChannel[] = ['campaign', 'quick', 'recruiter'];
export const SEND_CHANNEL_LABEL: Record<SendChannel, string> = { campaign: 'Campaigns', quick: 'Quick Send', recruiter: 'Recruiter Bulk Send' };

const QUICK = [QUICK_SEND_DESCRIPTION, QUICK_SEND_ON_APPROVAL];

/** The send channels a filter choice means for this person (only admins have Recruiter Bulk Send). */
export function channelsFor(channel: Channel, scope: Pick<HomeScope, 'role'>): SendChannel[] {
  const recruiter = canSeeRecruiter(scope);
  if (channel === 'all') return recruiter ? [...SEND_CHANNELS] : ['campaign', 'quick'];
  if (channel === 'recruiter') return recruiter ? ['recruiter'] : [];
  return [channel];
}

const num = (v: unknown): number => Number(v ?? 0);

/** `WITH …, cohort AS (…)`: the rows described above. Columns: channel, account_id, person, bounced, category, unsub, ref_id, ws, at. */
export function cohortWith(scope: HomeScope, win: TimeWindow, channels: SendChannel[]): Prisma.Sql {
  const from = utcTimestamp(win.from);
  const to = utcTimestamp(win.to);
  const ctes: Prisma.Sql[] = [];
  const parts: Prisma.Sql[] = [];
  const mail = channels.filter((c) => c === 'campaign' || c === 'quick');

  if (mail.length) {
    ctes.push(Prisma.sql`bsup AS (
      SELECT DISTINCT ON (s."campaignId", lower(s."email")) s."campaignId" AS campaign_id, lower(s."email") AS email, s."category" AS category
      FROM "EmailSuppression" s JOIN "Workspace" w ON w."id" = s."workspaceId"
      WHERE s."reason" = 'BOUNCED' AND s."campaignId" IS NOT NULL AND w."organizationId" = ${scope.organizationId}
      ORDER BY s."campaignId", lower(s."email"), s."createdAt" DESC)`);
    parts.push(Prisma.sql`
      SELECT CASE WHEN c."description" = ANY(${QUICK}::text[]) THEN 'quick' ELSE 'campaign' END AS channel,
             j."emailProviderAccountId" AS account_id, lower(trim(j."toEmail")) AS person, (bsup.email IS NOT NULL) AS bounced,
             bsup.category AS category, c."id" AS ref_id, c."workspaceId" AS ws, j."sentAt" AS at
      FROM "EmailJob" j
      JOIN "Campaign" c ON c."id" = j."campaignId"
      LEFT JOIN bsup ON bsup.campaign_id = j."campaignId" AND bsup.email = lower(j."toEmail")
      WHERE ${campaignScopeSql(scope, 'c')} AND j."status" = 'SENT' AND j."sentAt" >= ${from} AND j."sentAt" < ${to}
        AND (CASE WHEN c."description" = ANY(${QUICK}::text[]) THEN 'quick' ELSE 'campaign' END) = ANY(${mail}::text[])`);
  }
  if (channels.includes('recruiter')) {
    ctes.push(Prisma.sql`rsup AS (
      SELECT DISTINCT ON (lower(s."email")) lower(s."email") AS email, s."category" AS category
      FROM "EmailSuppression" s JOIN "Workspace" w ON w."id" = s."workspaceId"
      WHERE s."reason" = 'BOUNCED' AND w."organizationId" = ${scope.organizationId}
      ORDER BY lower(s."email"), s."createdAt" DESC)`);
    parts.push(Prisma.sql`
      SELECT 'recruiter' AS channel, g."accountId" AS account_id, lower(trim(r."email")) AS person, (r."status" = 'BOUNCED') AS bounced,
             rsup.category AS category, b."id" AS ref_id, b."workspaceId" AS ws, g."sentAt" AS at
      FROM "RecruiterBlastRecipient" r
      JOIN "RecruiterBlastGroup" g ON g."id" = r."groupId"
      JOIN "RecruiterBlast" b ON b."id" = g."blastId"
      LEFT JOIN rsup ON r."status" = 'BOUNCED' AND rsup.email = lower(r."email")
      WHERE ${blastScopeSql(scope, 'b')} AND g."status" = 'SENT' AND r."status" IN ('SENT', 'BOUNCED')
        AND g."sentAt" >= ${from} AND g."sentAt" < ${to}`);
  }
  if (!parts.length) {
    parts.push(Prisma.sql`SELECT NULL::text AS channel, NULL::text AS account_id, NULL::text AS person, FALSE AS bounced, NULL::text AS category, NULL::text AS ref_id, NULL::text AS ws, NULL::timestamp AS at WHERE FALSE`);
  }
  ctes.push(Prisma.sql`cohort_raw AS (${Prisma.join(parts, ' UNION ALL ')})`);
  // Unsubscribed = the person opted out after this send (one UNSUBSCRIBED suppression per address, organisation-wide).
  ctes.push(Prisma.sql`usup AS (
      SELECT lower(s."email") AS email, MIN(s."createdAt") AS at
      FROM "EmailSuppression" s JOIN "Workspace" w ON w."id" = s."workspaceId"
      WHERE s."reason" = 'UNSUBSCRIBED' AND w."organizationId" = ${scope.organizationId} GROUP BY lower(s."email"))`);
  ctes.push(Prisma.sql`cohort AS (
      SELECT cr.*, (usup.email IS NOT NULL AND usup.at >= cr.at) AS unsub FROM cohort_raw cr LEFT JOIN usup ON usup.email = cr.person)`);
  return Prisma.sql`WITH ${Prisma.join(ctes, ', ')}`;
}

export interface ChannelTotals {
  /** Sends: one per person per send (campaign emails; recruiters emailed). */
  sends: number;
  /** Different people (the same address emailed twice counts once). */
  people: number;
  /** Sends whose address then hard-bounced. */
  bounced: number;
  /** Different people with a bounced send. */
  bouncedPeople: number;
  /** Different people who unsubscribed after being emailed. */
  unsubscribedPeople: number;
}

export interface CohortTotals {
  byChannel: Record<SendChannel, ChannelTotals>;
  /** Across the chosen channels together: a person emailed by two channels counts once in `people`. */
  all: ChannelTotals;
}

const zero = (): ChannelTotals => ({ sends: 0, people: 0, bounced: 0, bouncedPeople: 0, unsubscribedPeople: 0 });

export async function cohortTotals(scope: HomeScope, win: TimeWindow, channels: SendChannel[]): Promise<CohortTotals> {
  const out: CohortTotals = { byChannel: { campaign: zero(), quick: zero(), recruiter: zero() }, all: zero() };
  if (!channels.length) return out;
  const rows = await prisma.$queryRaw<{ channel: string | null; sends: bigint | number; people: bigint | number; bounced: bigint | number; bounced_people: bigint | number; unsub_people: bigint | number }[]>`
    ${cohortWith(scope, win, channels)}
    SELECT channel, COUNT(*) AS sends, COUNT(DISTINCT person) AS people,
           COUNT(*) FILTER (WHERE bounced) AS bounced, COUNT(DISTINCT person) FILTER (WHERE bounced) AS bounced_people,
           COUNT(DISTINCT person) FILTER (WHERE unsub) AS unsub_people
    FROM cohort GROUP BY GROUPING SETS ((channel), ())`;
  for (const r of rows) {
    const t: ChannelTotals = { sends: num(r.sends), people: num(r.people), bounced: num(r.bounced), bouncedPeople: num(r.bounced_people), unsubscribedPeople: num(r.unsub_people) };
    if (r.channel === null) out.all = t;
    else out.byChannel[r.channel as SendChannel] = t;
  }
  return out;
}

export interface MailboxCohortRow {
  accountId: string | null;
  /** The two windows asked for: `a` is the page window, `b` the rolling early-warning window. */
  sentA: number;
  bouncedA: number;
  sentB: number;
  bouncedB: number;
  /** Rolling last 24 hours. */
  sent24: number;
  bounced24: number;
  byChannelA: Record<SendChannel, { sent: number; bounced: number }>;
}

/**
 * Per mailbox (the account that sent it): sends and bounces in the page window, in the last 7 days and in the last 24 hours.
 * One pass over the union of the windows.
 */
export async function mailboxCohort(scope: HomeScope, win: TimeWindow, now: Date, channels: SendChannel[]): Promise<MailboxCohortRow[]> {
  if (!channels.length) return [];
  const since7 = new Date(now.getTime() - 7 * 86_400_000);
  const since24 = new Date(now.getTime() - 86_400_000);
  const lo = new Date(Math.min(win.from.getTime(), since7.getTime()));
  const hi = new Date(Math.max(win.to.getTime(), now.getTime() + 1));
  const a0 = utcTimestamp(win.from);
  const a1 = utcTimestamp(win.to);
  const b0 = utcTimestamp(since7);
  const c0 = utcTimestamp(since24);
  const rows = await prisma.$queryRaw<{ account_id: string | null; channel: string; sent_a: bigint | number; bounced_a: bigint | number; sent_b: bigint | number; bounced_b: bigint | number; sent_24: bigint | number; bounced_24: bigint | number }[]>`
    ${cohortWith(scope, { from: lo, to: hi }, channels)}
    SELECT account_id, channel,
           COUNT(*) FILTER (WHERE at >= ${a0} AND at < ${a1}) AS sent_a,
           COUNT(*) FILTER (WHERE at >= ${a0} AND at < ${a1} AND bounced) AS bounced_a,
           COUNT(*) FILTER (WHERE at >= ${b0}) AS sent_b,
           COUNT(*) FILTER (WHERE at >= ${b0} AND bounced) AS bounced_b,
           COUNT(*) FILTER (WHERE at >= ${c0}) AS sent_24,
           COUNT(*) FILTER (WHERE at >= ${c0} AND bounced) AS bounced_24
    FROM cohort GROUP BY account_id, channel`;
  const by = new Map<string, MailboxCohortRow>();
  for (const r of rows) {
    const key = r.account_id ?? '';
    let m = by.get(key);
    if (!m) {
      m = { accountId: r.account_id, sentA: 0, bouncedA: 0, sentB: 0, bouncedB: 0, sent24: 0, bounced24: 0, byChannelA: { campaign: { sent: 0, bounced: 0 }, quick: { sent: 0, bounced: 0 }, recruiter: { sent: 0, bounced: 0 } } };
      by.set(key, m);
    }
    m.sentA += num(r.sent_a);
    m.bouncedA += num(r.bounced_a);
    m.sentB += num(r.sent_b);
    m.bouncedB += num(r.bounced_b);
    m.sent24 += num(r.sent_24);
    m.bounced24 += num(r.bounced_24);
    const ch = m.byChannelA[r.channel as SendChannel];
    if (ch) {
      ch.sent += num(r.sent_a);
      ch.bounced += num(r.bounced_a);
    }
  }
  return [...by.values()].filter((m) => m.sentA > 0 || m.sentB > 0 || m.sent24 > 0);
}

/** Bounce reasons of the bounced sends of the cohort, per mailbox (key '' = no mailbox recorded) and overall. */
export async function categoryCohort(scope: HomeScope, win: TimeWindow, channels: SendChannel[]): Promise<{ overall: Record<string, number>; byAccount: Record<string, Record<string, number>> }> {
  const overall: Record<string, number> = {};
  const byAccount: Record<string, Record<string, number>> = {};
  if (!channels.length) return { overall, byAccount };
  const rows = await prisma.$queryRaw<{ account_id: string | null; category: string | null; n: bigint | number }[]>`
    ${cohortWith(scope, win, channels)}
    SELECT account_id, COALESCE(category, 'UNCATEGORISED') AS category, COUNT(*) AS n FROM cohort WHERE bounced GROUP BY 1, 2`;
  for (const r of rows) {
    const c = r.category ?? 'UNCATEGORISED';
    overall[c] = (overall[c] ?? 0) + num(r.n);
    const k = r.account_id ?? '';
    (byAccount[k] ??= {})[c] = num(r.n);
  }
  return { overall, byAccount };
}

export interface SoftBounceStats {
  /** Notices received in the window (one per notice and address). */
  notices: number;
  /** Different addresses with a notice. */
  people: number;
  /** MAILBOX_FULL | TEMPORARY | MESSAGE_TOO_LARGE → notices */
  byCategory: Record<string, number>;
  /** Notices per India-time week start (Monday, YYYY-MM-DD), for the trend. */
  byWeek: { week: string; notices: number }[];
}

/**
 * Soft bounces (temporary failures: lib/email/ndr.ts): notices by the time the notice was received, inside the scope's workspaces.
 * They do not suppress anyone and are not in the hard-bounce rate; they are the early warning before hard bounces.
 */
export async function softBounceStats(scope: HomeScope, win: TimeWindow, channel: SendChannel[] | 'any' = 'any'): Promise<SoftBounceStats> {
  const from = utcTimestamp(win.from);
  const to = utcTimestamp(win.to);
  const ws = scope.workspaceId ? Prisma.sql`AND s."workspaceId" = ${scope.workspaceId}` : Prisma.empty;
  let only = Prisma.empty;
  if (channel !== 'any') {
    const wantRecruiter = channel.includes('recruiter');
    const wantMail = channel.some((c) => c !== 'recruiter');
    only = wantRecruiter && !wantMail ? Prisma.sql`AND s."recruiterBlastId" IS NOT NULL` : wantMail && !wantRecruiter ? Prisma.sql`AND s."recruiterBlastId" IS NULL` : wantMail && wantRecruiter ? Prisma.empty : Prisma.sql`AND FALSE`;
  }
  const rows = await prisma.$queryRaw<{ category: string; week: string; notices: bigint | number; people: bigint | number }[]>`
    SELECT s."category" AS category,
           to_char(date_trunc('week', (s."occurredAt" AT TIME ZONE 'UTC') AT TIME ZONE 'Asia/Kolkata'), 'YYYY-MM-DD') AS week,
           COUNT(*) AS notices, COUNT(DISTINCT lower(s."email")) AS people
    FROM "SoftBounce" s
    WHERE s."organizationId" = ${scope.organizationId} ${ws} ${only} AND s."occurredAt" >= ${from} AND s."occurredAt" < ${to}
    GROUP BY 1, 2 ORDER BY 2`;
  const people = await prisma.$queryRaw<{ n: bigint | number }[]>`
    SELECT COUNT(DISTINCT lower(s."email")) AS n FROM "SoftBounce" s
    WHERE s."organizationId" = ${scope.organizationId} ${ws} ${only} AND s."occurredAt" >= ${from} AND s."occurredAt" < ${to}`;
  const byCategory: Record<string, number> = {};
  const weeks = new Map<string, number>();
  let notices = 0;
  for (const r of rows) {
    byCategory[r.category] = (byCategory[r.category] ?? 0) + num(r.notices);
    weeks.set(r.week, (weeks.get(r.week) ?? 0) + num(r.notices));
    notices += num(r.notices);
  }
  return { notices, people: num(people[0]?.n), byCategory, byWeek: [...weeks.entries()].sort().map(([week, n]) => ({ week, notices: n })) };
}
