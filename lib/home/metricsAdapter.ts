import { Prisma } from '@prisma/client';
import { prisma } from '@/lib/db/client';
import { utcTimestamp } from '@/lib/db/utcTimestamp';
import { QUICK_SEND_DESCRIPTION, QUICK_SEND_ON_APPROVAL } from '@/lib/quickSend/stats';
import { recipientOpens } from '@/lib/recruiterSend/openStats';
import type { Channel, TimeWindow } from '@/lib/home/filters';
import { campaignScopeSql, blastScopeSql, canSeeRecruiter, type HomeScope } from '@/lib/home/scope';
import { channelsFor, cohortTotals, type ChannelTotals, type SendChannel } from '@/lib/home/cohort';
import { ratePct } from '@/lib/home/thresholds';

/**
 * THE ONE FILE that connects Home to the numbers. Package B ("one truth for the numbers") is building the single KPI
 * definitions in lib/metrics/. Until they land every figure here is computed by a function in this file, and each function says
 * whether its definition is final ("dictionary": doc 04 §2 default) or provisional ("today": the definition the Dashboard uses now,
 * flagged on screen). Switching to B's functions is changing the bodies below; the UI only sees the shapes.
 *
 *   FINAL (doc 04 §2 defaults)      peopleReached, sends, bounced, delivered, unsubscribed (send cohort, lib/home/cohort.ts)
 *   PROVISIONAL, switch to B's:     openedToday()   B 1.4  open definition (≥ 60 s, scanners and bounced out, ÷ delivered)
 *                                   repliedToday()  B 1.3  replied = distinct recipients with a human reply on the send's thread
 *                                   recruiterKpis() opened/replied parts: B 1.7 vocabulary and thread-based reply attribution
 *   Needs-reply / unanswered:       lib/home/exceptions.ts unansweredReplies()  B 1.5
 */

const QUICK = [QUICK_SEND_DESCRIPTION, QUICK_SEND_ON_APPROVAL];
const num = (v: unknown): number => Number(v ?? 0);

export interface KpiSnapshot {
  channel: Channel;
  channels: SendChannel[];
  /** Different people emailed in the window. */
  people: number;
  /** One per person per send (campaign emails; recruiters emailed). Rates divide by this. */
  sends: number;
  bounced: number;
  delivered: number;
  deliveredPct: number | null;
  bouncedPct: number | null;
  /** People who opted out after being emailed in the window. */
  unsubscribed: number;
  unsubscribedPct: number | null;
  opened: ProvisionalCount & { pct: number | null };
  replied: ProvisionalCount;
}

export interface ProvisionalCount {
  count: number;
  /** True until package B's definition replaces today's. */
  provisional: boolean;
  /** One line: what is counted. */
  basis: string;
  /** Null when the number cannot be split for the chosen channel (e.g. campaign vs Quick Send replies). */
  unavailable?: string;
}

// ── provisional: today's definitions, windowed ─────────────────────────────────────────────

/** TODAY's open definition (the Dashboard's): different addresses with a person's (not scanner's) open event in the window ÷ emails sent. */
export async function openedToday(scope: HomeScope, win: TimeWindow, channels: SendChannel[], mailSends: number): Promise<ProvisionalCount & { pct: number | null }> {
  const mail = channels.filter((c) => c !== 'recruiter');
  const basis = "Different people with an open that was not a link scanner, as the Dashboard counts it today (switches to the single open definition with package B)";
  if (!mail.length) return { count: 0, pct: null, provisional: true, basis, unavailable: 'Recruiter opens are shown in the Recruiter row below.' };
  const rows = await prisma.$queryRaw<{ n: bigint | number }[]>`
    SELECT COUNT(DISTINCT lower(e."email")) AS n
    FROM "EmailTrackingEvent" e JOIN "Campaign" c ON c."id" = e."campaignId"
    WHERE ${campaignScopeSql(scope, 'c')} AND e."type" = 'OPEN' AND e."automated" = FALSE
      AND e."createdAt" >= ${utcTimestamp(win.from)} AND e."createdAt" < ${utcTimestamp(win.to)}
      AND (CASE WHEN c."description" = ANY(${QUICK}::text[]) THEN 'quick' ELSE 'campaign' END) = ANY(${mail}::text[])`;
  const count = num(rows[0]?.n);
  return { count, pct: ratePct(count, mailSends), provisional: true, basis };
}

/** TODAY's reply count (the Dashboard's "Replies"): human replies received in the window, by message. Campaign and Quick Send cannot be told apart. */
export async function repliedToday(scope: HomeScope, win: TimeWindow, channels: SendChannel[]): Promise<ProvisionalCount> {
  const basis = 'Human replies received in the window (not out-of-office, auto-replies or bounces), as the Dashboard counts them today (switches to the single reply definition with package B)';
  const wantMail = channels.some((c) => c !== 'recruiter');
  const wantRecruiter = channels.includes('recruiter');
  if (!wantMail && !wantRecruiter) return { count: 0, provisional: true, basis };
  const ws = scope.workspaceId ? Prisma.sql`cv."workspaceId" = ${scope.workspaceId}` : Prisma.sql`cv."organizationId" = ${scope.organizationId}`;
  const rows = await prisma.$queryRaw<{ mail: bigint | number; recruiter: bigint | number }[]>`
    SELECT COUNT(*) FILTER (WHERE cv."recruiterBlastId" IS NULL) AS mail, COUNT(*) FILTER (WHERE cv."recruiterBlastId" IS NOT NULL) AS recruiter
    FROM "ConversationMessage" m JOIN "Conversation" cv ON cv."id" = m."conversationId"
    WHERE ${ws} AND m."direction" = 'INBOUND' AND m."classification" = 'HUMAN_REPLY'
      AND m."receivedAt" >= ${utcTimestamp(win.from)} AND m."receivedAt" < ${utcTimestamp(win.to)}`;
  const mail = num(rows[0]?.mail);
  const recruiter = num(rows[0]?.recruiter);
  const split = channels.length === 1 && channels[0] !== 'recruiter' && (channels[0] === 'campaign' || channels[0] === 'quick');
  return {
    count: (wantMail ? mail : 0) + (wantRecruiter ? recruiter : 0),
    provisional: true,
    basis: split ? `${basis}. Campaign and Quick Send replies cannot be told apart yet: this is both.` : basis,
  };
}

// ── the KPI row ───────────────────────────────────────────────────────────────────────────

export async function kpiSnapshot(scope: HomeScope, win: TimeWindow, channel: Channel): Promise<KpiSnapshot> {
  const channels = channelsFor(channel, scope);
  const totals = await cohortTotals(scope, win, channels);
  const t = totals.all;
  const mailSends = totals.byChannel.campaign.sends + totals.byChannel.quick.sends;
  const [opened, replied] = await Promise.all([openedToday(scope, win, channels, mailSends), repliedToday(scope, win, channels)]);
  const delivered = t.sends - t.bounced;
  return {
    channel,
    channels,
    people: t.people,
    sends: t.sends,
    bounced: t.bounced,
    delivered,
    deliveredPct: ratePct(delivered, t.sends),
    bouncedPct: ratePct(t.bounced, t.sends),
    unsubscribed: t.unsubscribedPeople,
    unsubscribedPct: ratePct(t.unsubscribedPeople, t.people),
    opened,
    replied,
  };
}

// ── Recruiter KPI row ─────────────────────────────────────────────────────────────────────

export interface RecruiterKpis {
  /** Different recruiters emailed (cohort: SENT or BOUNCED later). */
  people: number;
  sends: number;
  bounced: number;
  delivered: number;
  deliveredPct: number | null;
  /** Recruiters (individual copies) with a counted reading, and the delivered individual copies it is measured against. */
  openedRecruiters: number;
  individualDelivered: number;
  openedPct: number | null;
  /** Recruiters of the window's sends who replied (the Recruiter page's own "Replied": by the address emailed). */
  replied: number;
  repliedPct: number | null;
  /** First-round recruiters with no reply, not bounced, sent 3+ days ago and not yet followed up. */
  followUpCandidates: number;
  provisional: string[];
}

export const FOLLOW_UP_AFTER_DAYS = 3;

export async function recruiterKpis(scope: HomeScope, win: TimeWindow, now = new Date()): Promise<RecruiterKpis | null> {
  if (!canSeeRecruiter(scope)) return null;
  const totals = await cohortTotals(scope, win, ['recruiter']);
  const t = totals.byChannel.recruiter;
  const from = utcTimestamp(win.from);
  const to = utcTimestamp(win.to);
  const owner = blastScopeSql(scope, 'b');
  const followCut = utcTimestamp(new Date(now.getTime() - FOLLOW_UP_AFTER_DAYS * 86_400_000));

  const [opens, individual, replies, candidates] = await Promise.all([
    // Counted readings of individual copies sent in the window, through the one rule (lib/recruiterSend/opens.ts).
    prisma.$queryRaw<{ status: string; sentAt: Date | null; openCount: number; openedAt: Date | null; groupSentAt: Date | null; lastOpenedAt: Date | null }[]>`
      SELECT r."status", r."sentAt", r."openCount", r."openedAt", g."sentAt" AS "groupSentAt", g."lastOpenedAt"
      FROM "RecruiterBlastRecipient" r
      JOIN "RecruiterBlastGroup" g ON g."id" = r."groupId" JOIN "RecruiterBlast" b ON b."id" = g."blastId"
      WHERE ${owner} AND b."mode" = 'INDIVIDUAL' AND g."status" = 'SENT' AND r."openCount" > 0 AND g."sentAt" >= ${from} AND g."sentAt" < ${to}`,
    prisma.$queryRaw<{ n: bigint | number }[]>`
      SELECT COUNT(*) AS n FROM "RecruiterBlastRecipient" r
      JOIN "RecruiterBlastGroup" g ON g."id" = r."groupId" JOIN "RecruiterBlast" b ON b."id" = g."blastId"
      WHERE ${owner} AND b."mode" = 'INDIVIDUAL' AND g."status" = 'SENT' AND r."status" = 'SENT' AND g."sentAt" >= ${from} AND g."sentAt" < ${to}`,
    prisma.$queryRaw<{ n: bigint | number }[]>`
      SELECT COUNT(DISTINCT lower(r."email")) AS n FROM "RecruiterBlastRecipient" r
      JOIN "RecruiterBlastGroup" g ON g."id" = r."groupId" JOIN "RecruiterBlast" b ON b."id" = g."blastId"
      WHERE ${owner} AND g."status" = 'SENT' AND r."status" IN ('SENT', 'BOUNCED') AND r."repliedAt" IS NOT NULL AND g."sentAt" >= ${from} AND g."sentAt" < ${to}`,
    prisma.$queryRaw<{ n: bigint | number }[]>`
      SELECT COUNT(DISTINCT lower(r."email")) AS n FROM "RecruiterBlastRecipient" r
      JOIN "RecruiterBlastGroup" g ON g."id" = r."groupId" JOIN "RecruiterBlast" b ON b."id" = g."blastId"
      WHERE ${owner} AND b."parentBlastId" IS NULL AND g."status" = 'SENT' AND r."status" = 'SENT' AND r."repliedAt" IS NULL
        AND g."sentAt" >= ${from} AND g."sentAt" < ${to} AND g."sentAt" <= ${followCut}
        AND NOT EXISTS (SELECT 1 FROM "RecruiterBlast" f WHERE f."parentBlastId" = b."id")`,
  ]);
  const openedRecruiters = opens.filter((o) => recipientOpens({ status: o.status, sentAt: o.sentAt, openCount: o.openCount, openedAt: o.openedAt, group: { sentAt: o.groupSentAt, lastOpenedAt: o.lastOpenedAt } }).count > 0).length;
  const individualDelivered = num(individual[0]?.n);
  const delivered = t.sends - t.bounced;
  return {
    people: t.people,
    sends: t.sends,
    bounced: t.bounced,
    delivered,
    deliveredPct: ratePct(delivered, t.sends),
    openedRecruiters,
    individualDelivered,
    openedPct: ratePct(openedRecruiters, individualDelivered),
    replied: num(replies[0]?.n),
    repliedPct: ratePct(num(replies[0]?.n), t.people),
    followUpCandidates: num(candidates[0]?.n),
    provisional: ['Opened counts recruiters who got an individual copy (a Bcc message is one email for up to 250 people, so it has no one to count).', 'Replied counts the address that was emailed, as the Recruiter page does today (a reply from a colleague or alias is not counted until package B attributes by thread).'],
  };
}

/** Change of a count between two windows, for the pills. */
export interface KpiPair {
  current: KpiSnapshot;
  previous: KpiSnapshot | null;
}

export async function kpiPair(scope: HomeScope, win: TimeWindow, prev: TimeWindow | null, channel: Channel): Promise<KpiPair> {
  const [current, previous] = await Promise.all([kpiSnapshot(scope, win, channel), prev ? kpiSnapshot(scope, prev, channel) : Promise.resolve(null)]);
  return { current, previous };
}

export type { ChannelTotals };
