import { Prisma } from '@prisma/client';
import { prisma } from '@/lib/db/client';
import { utcTimestamp } from '@/lib/db/utcTimestamp';
import type { Channel } from '@/lib/home/filters';
import { replySyncHealth } from '@/lib/gmail/health';
import { getOrgSettings } from '@/lib/settings/org';
import { blastScopeSql, campaignScopeSql, canSeeRecruiter, mailboxWhere, type HomeScope } from '@/lib/home/scope';
import type { DeliveryStrip } from '@/lib/home/mailboxHealth';
import { REPUTATION_SHARE_PCT } from '@/lib/home/thresholds';
import { dueFollowUpSends, FOLLOW_UP_DUE_AFTER_DAYS, FOLLOW_UP_DUE_UNTIL_DAYS } from '@/lib/recruiterSend/followUpDue';

/**
 * "What needs me today" (DASH-10, DASH-11, CAMP-06, REC-06; doc 03 §3.4). One list of things that are stuck, stale, unread,
 * unhealthy or unanswered, each with a count, the age of the oldest item, the first few items and where to fix them.
 * The count is the number of items that match the rule, and the items listed are the first rows of that same query, so
 * the strip and the page it links to cannot disagree. Exceptions before averages.
 */

/** The rules, in one place. Printed in the UI under "How this list is made". */
export const RULES = {
  stuckAfterHours: 24,
  approvalPendingHours: 4,
  approvedUnsentDays: 7,
  mailboxUnreadHours: 24,
  reportStaleDays: 9,
  unansweredAfterHoursDefault: 24,
} as const;

export type ExceptionId =
  | 'stuck-campaigns'
  | 'stuck-recruiter'
  | 'approvals-pending'
  | 'approvals-unsent'
  | 'mailbox-unread'
  | 'replies-may-be-missing'
  | 'mailbox-broken'
  | 'mailbox-bouncing'
  | 'reputation-block'
  | 'report-undelivered'
  | 'unanswered-replies'
  | 'followups-due';

export type Severity = 'critical' | 'warning' | 'info';

export interface ExceptionItem {
  label: string;
  detail: string;
  ageHours: number | null;
  href: string;
}

export interface HomeException {
  id: ExceptionId;
  severity: Severity;
  title: string;
  /** One sentence: what is wrong and why it matters. */
  summary: string;
  /** Items matching the rule (not just the ones listed). */
  count: number;
  oldestAgeHours: number | null;
  href: string;
  hrefLabel: string;
  /** The first few, oldest first. */
  items: ExceptionItem[];
  /** The rule in words. */
  rule: string;
  /** Shown only when the channel filter includes one of these; 'any' = always. */
  channels: 'any' | Channel[];
}

export interface ExceptionContext {
  scope: HomeScope;
  /** Campaigns this person may approve (lib/permissions/reviewer.ts reviewScope), or null when they are not a reviewer. */
  reviewWhere: { organizationId: string } | { workspaceId: { in: string[] } } | null;
  /** Reuse the strip Home already computed (its worst mailboxes and reputation share); null = skip those two rules. */
  delivery?: DeliveryStrip | null;
  now?: Date;
}

const LIST = 5;
const hoursBetween = (a: Date, now: Date) => Math.max(0, Math.round(((now.getTime() - a.getTime()) / 3_600_000) * 10) / 10);
export const ageText = (hours: number | null): string => {
  if (hours === null) return 'never';
  if (hours < 1) return 'under an hour';
  if (hours < 48) return `${Math.round(hours)} h`;
  return `${Math.round(hours / 24)} days`;
};
const num = (v: unknown): number => Number(v ?? 0);
const sev = (ageHours: number | null, critAfterHours: number): Severity => (ageHours !== null && ageHours >= critAfterHours ? 'critical' : 'warning');
const oldest = (items: { ageHours: number | null }[]): number | null => items.reduce<number | null>((m, i) => (i.ageHours === null ? m : m === null || i.ageHours > m ? i.ageHours : m), null);

function build(base: Omit<HomeException, 'count' | 'oldestAgeHours' | 'items'>, all: ExceptionItem[]): HomeException | null {
  if (!all.length) return null;
  const sorted = [...all].sort((a, b) => (b.ageHours ?? Infinity) - (a.ageHours ?? Infinity));
  return { ...base, count: all.length, oldestAgeHours: oldest(all), items: sorted.slice(0, LIST) };
}

// ── campaigns and Quick Sends that stopped ──────────────────────────────────────────────────

export async function stuckCampaigns(scope: HomeScope, now: Date): Promise<HomeException | null> {
  const rows = await prisma.$queryRaw<{ id: string; name: string; status: string; updated_at: Date; last_sent: Date | null; pending: bigint | number }[]>`
    SELECT c."id", c."name", c."status", c."updatedAt" AS updated_at,
           (SELECT MAX(j2."sentAt") FROM "EmailJob" j2 WHERE j2."campaignId" = c."id") AS last_sent,
           COUNT(*) FILTER (WHERE j."status" IN ('QUEUED', 'SENDING')) AS pending
    FROM "Campaign" c JOIN "EmailJob" j ON j."campaignId" = c."id"
    WHERE ${campaignScopeSql(scope, 'c')} AND c."status" IN ('PAUSED', 'RUNNING')
    GROUP BY c."id", c."name", c."status", c."updatedAt"
    HAVING COUNT(*) FILTER (WHERE j."status" IN ('QUEUED', 'SENDING')) > 0`;
  const items: ExceptionItem[] = [];
  for (const r of rows) {
    // A paused campaign has been stuck since it was paused (or since its last email, whichever is later); a running one since its last email.
    const since = r.status === 'PAUSED' ? new Date(Math.max(r.last_sent?.getTime() ?? 0, r.updated_at.getTime())) : r.last_sent ?? r.updated_at;
    const age = hoursBetween(since, now);
    if (age < RULES.stuckAfterHours) continue;
    items.push({ label: r.name, detail: `${r.status === 'PAUSED' ? 'paused' : 'no email sent'} for ${ageText(age)} · ${num(r.pending).toLocaleString('en-IN')} still queued`, ageHours: age, href: `/campaigns/${r.id}` });
  }
  const worst = oldest(items);
  return build(
    {
      id: 'stuck-campaigns',
      severity: sev(worst, 72),
      title: 'Campaign sends stuck',
      summary: 'These campaigns or Quick Sends have mail waiting but nothing has gone out for a day or more.',
      href: '/campaigns',
      hrefLabel: 'Open campaigns',
      rule: `Status Paused or Running, mail still queued, and no email sent for over ${RULES.stuckAfterHours} hours.`,
      channels: ['all', 'campaign', 'quick'],
    },
    items,
  );
}

export async function stuckRecruiterSends(scope: HomeScope, now: Date): Promise<HomeException | null> {
  if (!canSeeRecruiter(scope)) return null;
  const rows = await prisma.$queryRaw<{ id: string; name: string; status: string; updated_at: Date; started_at: Date | null; last_sent: Date | null; pending: bigint | number; note: string | null }[]>`
    SELECT b."id", b."name", b."status", b."updatedAt" AS updated_at, b."startedAt" AS started_at, b."note",
           (SELECT MAX(g."sentAt") FROM "RecruiterBlastGroup" g WHERE g."blastId" = b."id") AS last_sent,
           COUNT(*) FILTER (WHERE r."status" IN ('PENDING', 'QUEUED')) AS pending
    FROM "RecruiterBlast" b JOIN "RecruiterBlastRecipient" r ON r."blastId" = b."id"
    WHERE ${blastScopeSql(scope, 'b')} AND b."status" IN ('SENDING', 'PAUSED')
    GROUP BY b."id", b."name", b."status", b."updatedAt", b."startedAt", b."note"
    HAVING COUNT(*) FILTER (WHERE r."status" IN ('PENDING', 'QUEUED')) > 0`;
  const items: ExceptionItem[] = [];
  for (const r of rows) {
    const since = r.status === 'PAUSED' ? new Date(Math.max(r.last_sent?.getTime() ?? 0, r.updated_at.getTime())) : r.last_sent ?? r.started_at ?? r.updated_at;
    const age = hoursBetween(since, now);
    if (age < RULES.stuckAfterHours) continue;
    items.push({ label: r.name, detail: `${r.status === 'PAUSED' ? 'paused' : 'sending, but nothing sent'} for ${ageText(age)} · ${num(r.pending).toLocaleString('en-IN')} recruiters still waiting${r.note ? ` · ${r.note}` : ''}`, ageHours: age, href: `/recruiter-send/${r.id}` });
  }
  return build(
    {
      id: 'stuck-recruiter',
      severity: sev(oldest(items), 72),
      title: 'Recruiter sends stuck',
      summary: 'These Recruiter Bulk Sends have recruiters waiting but nothing has gone out for a day or more.',
      href: '/recruiter-send',
      hrefLabel: 'Open Recruiter Bulk Send',
      rule: `Status Sending or Paused, recruiters still waiting, and no message sent for over ${RULES.stuckAfterHours} hours.`,
      channels: ['all', 'recruiter'],
    },
    items,
  );
}

// ── approvals ──────────────────────────────────────────────────────────────────────────────────────

export async function staleApprovals(ctx: ExceptionContext, now: Date): Promise<HomeException[]> {
  if (!ctx.reviewWhere) return [];
  const where = ctx.reviewWhere;
  const [pending, approved] = await Promise.all([
    prisma.campaign.findMany({
      where: { ...where, status: 'PENDING_APPROVAL', submittedAt: { lte: new Date(now.getTime() - RULES.approvalPendingHours * 3_600_000) } },
      orderBy: { submittedAt: 'asc' },
      select: { id: true, name: true, submittedAt: true, workspace: { select: { name: true } } },
    }),
    prisma.campaign.findMany({
      where: { ...where, status: 'APPROVED', approvedAt: { lte: new Date(now.getTime() - RULES.approvedUnsentDays * 86_400_000) } },
      orderBy: { approvedAt: 'asc' },
      select: { id: true, name: true, approvedAt: true, workspace: { select: { name: true } } },
    }),
  ]);
  const out: HomeException[] = [];
  const p = build(
    {
      id: 'approvals-pending',
      severity: 'warning',
      title: 'Approvals waiting',
      summary: 'Campaigns have been waiting for a decision for hours.',
      href: '/approvals',
      hrefLabel: 'Open approvals',
      rule: `Submitted for approval more than ${RULES.approvalPendingHours} hours ago and not decided.`,
      channels: ['all', 'campaign', 'quick'],
    },
    pending.map((c) => ({ label: c.name, detail: `waiting ${ageText(hoursBetween(c.submittedAt!, now))} · ${c.workspace.name}`, ageHours: hoursBetween(c.submittedAt!, now), href: '/approvals' })),
  );
  const a = build(
    {
      id: 'approvals-unsent',
      severity: 'warning',
      title: 'Approved but never sent',
      summary: 'These campaigns were approved and nobody started them.',
      href: '/approvals',
      hrefLabel: 'Open approvals',
      rule: `Approved more than ${RULES.approvedUnsentDays} days ago and still not sent.`,
      channels: ['all', 'campaign', 'quick'],
    },
    approved.map((c) => ({ label: c.name, detail: `approved ${ageText(hoursBetween(c.approvedAt!, now))} ago, not sent · ${c.workspace.name}`, ageHours: hoursBetween(c.approvedAt!, now), href: `/campaigns/${c.id}` })),
  );
  if (p) out.push(p);
  if (a) out.push(a);
  return out;
}

// ── mailboxes ─────────────────────────────────────────────────────────────────────────────────────────

export async function mailboxExceptions(scope: HomeScope, now: Date): Promise<HomeException[]> {
  const health = await replySyncHealth(mailboxWhere(scope), now.getTime());
  const out: HomeException[] = [];
  const unreadMin = RULES.mailboxUnreadHours * 60;
  const unread = health.lagging.filter((l) => l.minutes === null || l.minutes >= unreadMin);
  const u = build(
    {
      id: 'mailbox-unread',
      severity: 'warning',
      title: 'Mailboxes not read',
      summary: 'Replies and bounces in these mailboxes are not being picked up, so the numbers undercount them.',
      href: '/deliverability-health#mailboxes',
      hrefLabel: 'Open mailbox health',
      rule: `A connected mailbox with no inbox sync or reply scan for over ${RULES.mailboxUnreadHours} hours.`,
      channels: 'any',
    },
    unread.map((l) => {
      const hours = l.minutes === null ? null : Math.round((l.minutes / 60) * 10) / 10;
      return { label: l.email, detail: hours === null ? 'never read' : `last read ${ageText(hours)} ago`, ageHours: hours, href: '/deliverability-health#mailboxes' };
    }),
  );
  if (u) out.push({ ...u, severity: unread.some((l) => l.minutes === null || l.minutes >= 72 * 60) ? 'critical' : 'warning' });
  // The safety-net scan is behind although the normal sync is fine (not already listed above as unread by both).
  const listed = new Set(unread.map((l) => l.email));
  const behind = (health.scanBehind ?? []).filter((l) => !listed.has(l.email) && (l.minutes === null || l.minutes >= unreadMin));
  const s = build(
    {
      id: 'replies-may-be-missing',
      severity: 'warning',
      title: 'Replies may be missing',
      summary: 'The second check that catches replies the normal sync missed has not finished for these mailboxes. New replies mostly still arrive; one the normal sync missed stays missing until this catches up.',
      href: '/deliverability-health#mailboxes',
      hrefLabel: 'Open mailbox health',
      rule: `A connected mailbox whose reply check has not finished for over ${RULES.mailboxUnreadHours} hours.`,
      channels: 'any',
    },
    behind.map((l) => {
      const hours = l.minutes === null ? null : Math.round((l.minutes / 60) * 10) / 10;
      return { label: l.email, detail: hours === null ? 'reply check never finished' : `reply check last finished ${ageText(hours)} ago`, ageHours: hours, href: '/deliverability-health#mailboxes' };
    }),
  );
  if (s) out.push({ ...s, severity: behind.some((l) => l.minutes === null || l.minutes >= 72 * 60) ? 'critical' : 'warning' });
  const b = build(
    {
      id: 'mailbox-broken',
      severity: 'critical',
      title: 'Mailboxes disconnected',
      summary: 'These mailboxes have sent mail, but their Google login is expired or removed: nothing is read or sent from them until they reconnect.',
      href: '/settings',
      hrefLabel: 'Reconnect in Settings',
      rule: 'Status Expired or Disconnected, on a mailbox that has carried sends.',
      channels: 'any',
    },
    health.unreadable.map((m) => ({ label: m.email, detail: m.status === 'EXPIRED' ? 'login expired' : m.status.toLowerCase(), ageHours: null, href: '/settings' })),
  );
  if (b) out.push(b);
  return out;
}

export function deliveryExceptions(delivery: DeliveryStrip | null | undefined): HomeException[] {
  if (!delivery) return [];
  const out: HomeException[] = [];
  if (delivery.mailboxesToRest > 0 && delivery.worstMailbox) {
    out.push({
      id: 'mailbox-bouncing',
      severity: 'critical',
      title: 'Mailboxes bouncing too much',
      summary: `${delivery.mailboxesToRest} mailbox${delivery.mailboxesToRest === 1 ? '' : 'es'} had 10% or more of the last 7 days' mail bounce. The worst: ${delivery.worstMailbox.emailAddress} at ${delivery.worstMailbox.ratePct}%.`,
      count: delivery.mailboxesToRest,
      oldestAgeHours: null,
      href: '/deliverability-health#mailboxes',
      hrefLabel: 'See which mailbox to rest',
      items: [{ label: delivery.worstMailbox.emailAddress, detail: `${delivery.worstMailbox.bounced.toLocaleString('en-IN')} of ${delivery.worstMailbox.sent.toLocaleString('en-IN')} bounced in 7 days (${delivery.worstMailbox.ratePct}%)`, ageHours: null, href: '/deliverability-health#mailboxes' }],
      rule: 'A mailbox with at least 30 sends in the last 7 days and a bounce rate of 10% or more.',
      channels: 'any',
    });
  }
  if (delivery.reputation.pct !== null && delivery.reputation.pct > REPUTATION_SHARE_PCT) {
    out.push({
      id: 'reputation-block',
      severity: delivery.reputation.pct >= 30 ? 'critical' : 'warning',
      title: 'Receiving servers are blocking us',
      summary: `${delivery.reputation.pct}% of the last 7 days' bounces are policy or spam blocks. That is a reputation problem: cleaning the list will not fix it.`,
      count: delivery.reputation.bounces,
      oldestAgeHours: null,
      href: '/deliverability-health#reasons',
      hrefLabel: 'See the reasons',
      items: [],
      rule: `Policy and spam blocks are more than ${REPUTATION_SHARE_PCT}% of the bounces of the last 7 days.`,
      channels: 'any',
    });
  }
  return out;
}

// ── scheduled reports ─────────────────────────────────────────────────────────────────────────────────────

export async function reportExceptions(scope: HomeScope, now: Date): Promise<HomeException[]> {
  if (scope.role !== 'SUPER_ADMIN') return [];
  const s = await getOrgSettings(scope.organizationId);
  const items: ExceptionItem[] = [];
  const hasDaily = s.digest.emailAdmins || s.digest.extraEmails.length > 0 || s.digest.to.length > 0 || s.digest.slack;
  if (s.digest.enabled && !hasDaily) items.push({ label: 'Daily report', detail: 'turned on, but it has nobody to go to', ageHours: null, href: '/settings' });
  const hasWeekly = s.weeklyReport.emailSuperAdmins || s.weeklyReport.extraEmails.length > 0 || s.weeklyReport.slack;
  if (s.weeklyReport.enabled && !hasWeekly) items.push({ label: 'Weekly report', detail: 'turned on, but it has nobody to go to', ageHours: null, href: '/settings' });
  if (s.weeklyReport.enabled && hasWeekly) {
    const last = s.lastWeeklyReportOn;
    const ageDays = last ? Math.floor((now.getTime() - Date.parse(`${last}T00:00:00+05:30`)) / 86_400_000) : null;
    if (ageDays === null || ageDays > RULES.reportStaleDays) items.push({ label: 'Weekly report', detail: last ? `last sent ${ageDays} days ago` : 'never sent', ageHours: ageDays === null ? null : ageDays * 24, href: '/settings' });
  }
  const e = build(
    {
      id: 'report-undelivered',
      severity: 'warning',
      title: 'Scheduled report not reaching anyone',
      summary: 'A report is switched on but has no recipient, or has not gone out when it should have.',
      href: '/settings',
      hrefLabel: 'Fix in Settings',
      rule: `A report that is on with no recipient, or a weekly report not sent for over ${RULES.reportStaleDays} days.`,
      channels: 'any',
    },
    items,
  );
  return e ? [e] : [];
}

// ── replies nobody answered ───────────────────────────────────────────────────────────────────────────────────

/**
 * Open conversations whose latest message is a person's reply and nobody has answered after the digest's "unanswered after"
 * time (24 h by default). ADAPTER POINT: this is the "Needs reply" definition; switch to package B's shared function (1.5) when
 * it lands, so the Home count equals the Inbox rail.
 */
export async function unansweredReplies(scope: HomeScope, now: Date): Promise<HomeException | null> {
  const settings = await getOrgSettings(scope.organizationId);
  const afterHours = settings.digest.unansweredAfterHours || RULES.unansweredAfterHoursDefault;
  const cutoff = utcTimestamp(new Date(now.getTime() - afterHours * 3_600_000));
  const ws = scope.workspaceId ? Prisma.sql`cv."workspaceId" = ${scope.workspaceId}` : Prisma.sql`cv."organizationId" = ${scope.organizationId}`;
  const rows = await prisma.$queryRaw<{ id: string; subject: string | null; recipient: string; at: Date }[]>`
    SELECT cv."id", cv."subject", cv."recipientEmail" AS recipient, lm.at
    FROM "Conversation" cv
    JOIN LATERAL (
      SELECT m."direction", m."classification", COALESCE(m."receivedAt", m."sentAt") AS at
      FROM "ConversationMessage" m WHERE m."conversationId" = cv."id"
      ORDER BY COALESCE(m."receivedAt", m."sentAt") DESC NULLS LAST LIMIT 1) lm ON TRUE
    WHERE ${ws} AND cv."status" IN ('OPEN', 'IN_PROGRESS')
      AND lm."direction" = 'INBOUND' AND lm."classification" = 'HUMAN_REPLY' AND lm.at <= ${cutoff}`;
  return build(
    {
      id: 'unanswered-replies',
      severity: 'warning',
      title: 'Replies nobody has answered',
      summary: `People replied and the conversation is still open with no answer after ${afterHours} hours.`,
      href: '/inbox',
      hrefLabel: 'Open the inbox',
      rule: `Open or in-progress conversation whose last message is a person's reply, older than ${afterHours} hours.`,
      channels: 'any',
    },
    rows.map((r) => ({ label: r.subject || '(no subject)', detail: `${r.recipient} · replied ${ageText(hoursBetween(r.at, now))} ago`, ageHours: hoursBetween(r.at, now), href: `/inbox/${r.id}` })),
  );
}

// ── follow-ups nobody started ───────────────────────────────────────────────────────────────────────────

/**
 * Recruiter sends that finished a few days ago, with nobody following up and most recruiters not replied (lib/recruiterSend/followUpDue.ts
 * holds the rule and the check that replies are being read). A pointer only: it sends nothing, the Recruiter Follow-up page does.
 */
export async function followUpsDue(scope: HomeScope, now: Date): Promise<HomeException | null> {
  if (!canSeeRecruiter(scope)) return null;
  const sends = await dueFollowUpSends(blastScopeSql(scope, 'b'), mailboxWhere(scope), now);
  return build(
    {
      id: 'followups-due',
      severity: 'info',
      title: 'Follow-ups due',
      summary: 'These Recruiter sends finished a few days ago and nobody has followed them up. Most of their recruiters have not replied.',
      href: '/recruiter-follow-up',
      hrefLabel: 'Open Recruiter Follow-up',
      rule: `A first email that finished ${FOLLOW_UP_DUE_AFTER_DAYS} to ${FOLLOW_UP_DUE_UNTIL_DAYS} days ago, with no follow-up started and at least one recruiter who has not replied. Left out while the mailboxes that sent it are not being read for replies.`,
      channels: ['all', 'recruiter'],
    },
    sends.map((s) => {
      const age = hoursBetween(s.completedAt, now);
      return {
        label: s.name,
        detail: `finished ${s.daysSince} day${s.daysSince === 1 ? '' : 's'} ago · ${s.notReplied.toLocaleString('en-IN')} of ${s.sent.toLocaleString('en-IN')} have not replied`,
        ageHours: age,
        href: '/recruiter-follow-up',
      };
    }),
  );
}

// ── all of it ─────────────────────────────────────────────────────────────────────────────────────────────

const SEV_ORDER: Record<Severity, number> = { critical: 0, warning: 1, info: 2 };

export interface ExceptionList {
  generatedAt: string;
  exceptions: HomeException[];
  /** Rules that could not be evaluated (a failed query): shown as "could not check", never as "all clear". */
  failed: string[];
}

export async function collectExceptions(ctx: ExceptionContext, channel: Channel = 'all'): Promise<ExceptionList> {
  const now = ctx.now ?? new Date();
  const failed: string[] = [];
  const guard = async <T>(name: string, fn: () => Promise<T>, fallback: T): Promise<T> => {
    try {
      return await fn();
    } catch (err) {
      console.error(`[home] exception rule "${name}" failed`, err);
      failed.push(name);
      return fallback;
    }
  };
  const [campaigns, recruiter, approvals, mailboxes, reports, replies, followUps] = await Promise.all([
    guard('stuck campaigns', () => stuckCampaigns(ctx.scope, now), null),
    guard('stuck Recruiter sends', () => stuckRecruiterSends(ctx.scope, now), null),
    guard('approvals', () => staleApprovals(ctx, now), [] as HomeException[]),
    guard('mailbox health', () => mailboxExceptions(ctx.scope, now), [] as HomeException[]),
    guard('scheduled reports', () => reportExceptions(ctx.scope, now), [] as HomeException[]),
    guard('unanswered replies', () => unansweredReplies(ctx.scope, now), null),
    guard('follow-ups due', () => followUpsDue(ctx.scope, now), null),
  ]);
  const all = [campaigns, recruiter, ...approvals, ...mailboxes, ...deliveryExceptions(ctx.delivery), ...reports, replies, followUps].filter((e): e is HomeException => !!e);
  const shown = all.filter((e) => e.channels === 'any' || channel === 'all' || e.channels.includes(channel));
  shown.sort((a, b) => SEV_ORDER[a.severity] - SEV_ORDER[b.severity] || (b.oldestAgeHours ?? 0) - (a.oldestAgeHours ?? 0) || b.count - a.count);
  return { generatedAt: now.toISOString(), exceptions: shown, failed };
}

