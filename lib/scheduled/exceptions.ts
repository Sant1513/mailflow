import { Role, UserStatus } from '@prisma/client';
import { prisma } from '@/lib/db/client';
import { appBaseUrl } from '@/lib/app-url';
import { replySyncHealth } from '@/lib/gmail/health';
import { dailyReportWarning, weeklyReportWarning } from '@/lib/digest/recipients';
import { systemEmailShell, sectionHtml } from '@/lib/notify/system';
import { runHealth } from '@/lib/scheduled/runHistory';
import { escapeHtml } from '@/lib/templates/variables';
import type { OrgSettings } from '@/lib/settings/org-schema';
import type { AlertSpec } from '@/lib/scheduled/runAlert';

/**
 * The exceptions report (INS-10, INS-11, INS-28): what is stuck, stale, unread or not arriving, by email and Slack, only when
 * there is something to say. "Exceptions before averages": no numbers to interpret, a list of things to fix, oldest first.
 *
 * ADAPTER POINT: package D builds the same rules for the Home "What needs me" strip (lib/home/exceptions.ts, on its branch). This
 * file keeps its own compact copy so the report can ship alone; the shape (id, severity, title, summary, count, oldestAgeHours,
 * items, href, rule) is the same, and when D is merged `collectExceptions` below can call D's `collectExceptions` and map its
 * list through `ReportException` unchanged. The thresholds are the ones D uses (24 h stuck, mailbox unread 24 h).
 */
export type ExceptionSeverity = 'critical' | 'warning';

export interface ExceptionItem {
  label: string;
  detail: string;
  ageHours: number | null;
  href: string;
}

export interface ReportException {
  id: string;
  severity: ExceptionSeverity;
  title: string;
  summary: string;
  /** Items matching the rule (not only the ones listed). */
  count: number;
  oldestAgeHours: number | null;
  href: string;
  hrefLabel: string;
  /** The first few, oldest first. */
  items: ExceptionItem[];
  rule: string;
}

export interface ExceptionsData {
  generatedAt: string;
  exceptions: ReportException[];
  /** Rules that could not be checked: said in the report as "could not check", never as "all clear". */
  failed: string[];
}

const LIST = 5;
const hoursBetween = (a: Date, now: Date) => Math.max(0, Math.round(((now.getTime() - a.getTime()) / 3_600_000) * 10) / 10);
export const ageText = (hours: number | null): string => (hours === null ? 'never' : hours < 1 ? 'under an hour' : hours < 48 ? `${Math.round(hours)} h` : `${Math.round(hours / 24)} days`);
const num = (v: unknown) => Number(v ?? 0);

function build(base: Omit<ReportException, 'count' | 'oldestAgeHours' | 'items'>, all: ExceptionItem[]): ReportException | null {
  if (!all.length) return null;
  const sorted = [...all].sort((a, b) => (b.ageHours ?? Infinity) - (a.ageHours ?? Infinity));
  const ages = all.map((i) => i.ageHours).filter((a): a is number => a !== null);
  return { ...base, count: all.length, oldestAgeHours: ages.length ? Math.max(...ages) : null, items: sorted.slice(0, LIST) };
}

async function stuckCampaigns(organizationId: string, staleHours: number, now: Date): Promise<ReportException | null> {
  const rows = await prisma.$queryRaw<{ id: string; name: string; status: string; updated_at: Date; last_sent: Date | null; pending: bigint | number }[]>`
    SELECT c."id", c."name", c."status"::text AS status, c."updatedAt" AS updated_at,
           (SELECT MAX(j2."sentAt") FROM "EmailJob" j2 WHERE j2."campaignId" = c."id") AS last_sent,
           COUNT(*) FILTER (WHERE j."status"::text IN ('QUEUED', 'SENDING')) AS pending
    FROM "Campaign" c JOIN "EmailJob" j ON j."campaignId" = c."id"
    WHERE c."organizationId" = ${organizationId} AND c."status"::text IN ('PAUSED', 'RUNNING')
    GROUP BY c."id", c."name", c."status", c."updatedAt"
    HAVING COUNT(*) FILTER (WHERE j."status"::text IN ('QUEUED', 'SENDING')) > 0`;
  const items: ExceptionItem[] = [];
  for (const r of rows) {
    // Paused: stuck since it was paused (or its last email, whichever is later). Running: since its last email.
    const since = r.status === 'PAUSED' ? new Date(Math.max(r.last_sent?.getTime() ?? 0, r.updated_at.getTime())) : r.last_sent ?? r.updated_at;
    const age = hoursBetween(since, now);
    if (age < staleHours) continue;
    items.push({ label: r.name, detail: `${r.status === 'PAUSED' ? 'paused' : 'no email sent'} for ${ageText(age)} · ${num(r.pending).toLocaleString('en-IN')} still queued`, ageHours: age, href: `/campaigns/${r.id}` });
  }
  return build({ id: 'stuck-campaigns', severity: items.some((i) => (i.ageHours ?? 0) >= 72) ? 'critical' : 'warning', title: 'Campaign sends stuck', summary: 'These campaigns or Quick Sends have mail waiting but nothing has gone out for a day or more.', href: '/campaigns', hrefLabel: 'Open campaigns', rule: `Paused or Running, mail still queued, and no email sent for over ${staleHours} hours.` }, items);
}

async function stuckRecruiter(organizationId: string, staleHours: number, now: Date): Promise<ReportException | null> {
  const rows = await prisma.$queryRaw<{ id: string; name: string; status: string; updated_at: Date; last_sent: Date | null; pending: bigint | number }[]>`
    SELECT b."id", b."name", b."status", b."updatedAt" AS updated_at,
           (SELECT MAX(g."sentAt") FROM "RecruiterBlastGroup" g WHERE g."blastId" = b."id") AS last_sent,
           COUNT(*) FILTER (WHERE r."status" IN ('PENDING', 'QUEUED')) AS pending
    FROM "RecruiterBlast" b JOIN "RecruiterBlastRecipient" r ON r."blastId" = b."id"
    WHERE b."organizationId" = ${organizationId} AND b."status" IN ('SENDING', 'PAUSED')
    GROUP BY b."id", b."name", b."status", b."updatedAt"
    HAVING COUNT(*) FILTER (WHERE r."status" IN ('PENDING', 'QUEUED')) > 0`;
  const items: ExceptionItem[] = [];
  for (const r of rows) {
    const since = r.status === 'PAUSED' ? new Date(Math.max(r.last_sent?.getTime() ?? 0, r.updated_at.getTime())) : r.last_sent ?? r.updated_at;
    const age = hoursBetween(since, now);
    if (age < staleHours) continue;
    items.push({ label: r.name, detail: `${r.status === 'PAUSED' ? 'paused' : 'no message sent'} for ${ageText(age)} · ${num(r.pending).toLocaleString('en-IN')} recruiters still waiting`, ageHours: age, href: `/recruiter-send/${r.id}` });
  }
  return build({ id: 'stuck-recruiter', severity: items.some((i) => (i.ageHours ?? 0) >= 72) ? 'critical' : 'warning', title: 'Recruiter sends stuck', summary: 'These Recruiter Bulk Sends have recruiters waiting but nothing has gone out for a day or more.', href: '/recruiter-send', hrefLabel: 'Open Recruiter sends', rule: `Sending or Paused, recruiters still waiting, and no message sent for over ${staleHours} hours.` }, items);
}

async function staleApprovals(organizationId: string, staleHours: number, now: Date): Promise<ReportException | null> {
  const rows = await prisma.campaign.findMany({
    where: { organizationId, status: 'PENDING_APPROVAL', submittedAt: { lte: new Date(now.getTime() - staleHours * 3_600_000) } },
    orderBy: { submittedAt: 'asc' }, take: 200, select: { id: true, name: true, submittedAt: true, workspace: { select: { name: true } } },
  });
  return build(
    { id: 'approvals-pending', severity: 'warning', title: 'Approvals waiting', summary: 'Campaigns have been waiting for a decision for a day or more.', href: '/approvals', hrefLabel: 'Open approvals', rule: `Submitted for approval more than ${staleHours} hours ago and not decided.` },
    rows.map((c) => ({ label: c.name, detail: `waiting ${ageText(hoursBetween(c.submittedAt!, now))} · ${c.workspace.name}`, ageHours: hoursBetween(c.submittedAt!, now), href: '/approvals' })),
  );
}

async function mailboxes(organizationId: string, staleHours: number, now: Date): Promise<ReportException[]> {
  const health = await replySyncHealth({ organizationId }, now.getTime());
  const out: ReportException[] = [];
  const unread = health.lagging.filter((l) => l.minutes === null || l.minutes >= staleHours * 60);
  const u = build(
    { id: 'mailbox-unread', severity: unread.some((l) => l.minutes === null || l.minutes >= 72 * 60) ? 'critical' : 'warning', title: 'Mailboxes not read', summary: 'Replies and bounces in these mailboxes are not being picked up, so the numbers undercount them.', href: '/deliverability', hrefLabel: 'Open Deliverability', rule: `A connected mailbox with no inbox sync or reply scan for over ${staleHours} hours.` },
    unread.map((l) => { const h = l.minutes === null ? null : Math.round((l.minutes / 60) * 10) / 10; return { label: l.email, detail: h === null ? 'never read' : `last read ${ageText(h)} ago`, ageHours: h, href: '/deliverability' }; }),
  );
  if (u) out.push(u);
  // The safety-net scan is behind although the normal sync is fine (not already listed above as unread by both).
  const listed = new Set(unread.map((l) => l.email));
  const behind = (health.scanBehind ?? []).filter((l) => !listed.has(l.email) && (l.minutes === null || l.minutes >= staleHours * 60));
  const s = build(
    { id: 'replies-may-be-missing', severity: behind.some((l) => l.minutes === null || l.minutes >= 72 * 60) ? 'critical' : 'warning', title: 'Replies may be missing', summary: 'The second check that catches replies the normal sync missed has not finished for these mailboxes. New replies mostly still arrive; one the normal sync missed stays missing until this catches up.', href: '/deliverability', hrefLabel: 'Open Deliverability', rule: `A connected mailbox whose reply check has not finished for over ${staleHours} hours.` },
    behind.map((l) => { const h = l.minutes === null ? null : Math.round((l.minutes / 60) * 10) / 10; return { label: l.email, detail: h === null ? 'reply check never finished' : `reply check last finished ${ageText(h)} ago`, ageHours: h, href: '/deliverability' }; }),
  );
  if (s) out.push(s);
  const b = build(
    { id: 'mailbox-broken', severity: 'critical', title: 'Mailboxes disconnected', summary: 'These mailboxes have sent mail, but their Google login is expired or removed: nothing is read or sent from them until they reconnect.', href: '/settings', hrefLabel: 'Reconnect in Settings', rule: 'Status Expired or Disconnected, on a mailbox that has carried sends.' },
    health.unreadable.map((m) => ({ label: m.email, detail: m.status === 'EXPIRED' ? 'login expired' : m.status.toLowerCase(), ageHours: null, href: '/settings' })),
  );
  if (b) out.push(b);
  return out;
}

/** Reports that did not arrive: the latest run failed or is overdue, or a report is switched on with nobody to send it to. */
async function reportsNotArriving(organizationId: string, settings: OrgSettings, now: Date): Promise<ReportException | null> {
  const [health, superAdmins, admins, slack] = await Promise.all([
    runHealth(organizationId, now),
    prisma.user.count({ where: { organizationId, role: Role.SUPER_ADMIN, status: UserStatus.ACTIVE } }),
    prisma.user.count({ where: { organizationId, role: { in: [Role.SUPER_ADMIN, Role.ADMIN] }, status: UserStatus.ACTIVE } }),
    prisma.integrationSettings.findUnique({ where: { organizationId }, select: { slackChannelId: true } }),
  ]);
  const items: ExceptionItem[] = [];
  for (const h of health) {
    if (h.state === 'failing' || h.state === 'overdue') items.push({ label: h.label, detail: h.summary, ageHours: h.lastHealthy ? hoursBetween(new Date(h.lastHealthy.startedAt), now) : null, href: '/admin/scheduled-reports' });
  }
  const ctx = { superAdmins, admins, slackDefaultChannel: !!slack?.slackChannelId };
  for (const [label, text] of [['Daily report', dailyReportWarning(settings, ctx)], ['Weekly report', weeklyReportWarning(settings, ctx)]] as const) {
    if (text) items.push({ label, detail: text, ageHours: null, href: '/settings' });
  }
  return build({ id: 'reports-not-arriving', severity: 'warning', title: 'Scheduled reports not arriving', summary: 'A report failed, is overdue, or is switched on with nobody to send it to.', href: '/admin/scheduled-reports', hrefLabel: 'Open Scheduled reports', rule: 'The latest run did not go out, no run succeeded within its cadence, or the report has no recipient.' }, items);
}

export async function collectExceptions(organizationId: string, settings: OrgSettings, now: Date = new Date()): Promise<ExceptionsData> {
  const stale = settings.alerts.exceptionsReport.staleAfterHours;
  const failed: string[] = [];
  const guard = async <T>(name: string, fn: () => Promise<T>, fallback: T): Promise<T> => {
    try {
      return await fn();
    } catch (err) {
      console.error(`[exceptions] rule "${name}" failed`, err);
      failed.push(name);
      return fallback;
    }
  };
  const [c, r, a, m, rep] = await Promise.all([
    guard('stuck campaigns', () => stuckCampaigns(organizationId, stale, now), null),
    guard('stuck Recruiter sends', () => stuckRecruiter(organizationId, stale, now), null),
    guard('approvals', () => staleApprovals(organizationId, stale, now), null),
    guard('mailbox health', () => mailboxes(organizationId, stale, now), [] as ReportException[]),
    guard('scheduled reports', () => reportsNotArriving(organizationId, settings, now), null),
  ]);
  const order = { critical: 0, warning: 1 } as const;
  const exceptions = [c, r, a, ...m, rep].filter((e): e is ReportException => !!e).sort((x, y) => order[x.severity] - order[y.severity] || (y.oldestAgeHours ?? 0) - (x.oldestAgeHours ?? 0) || y.count - x.count);
  return { generatedAt: now.toISOString(), exceptions, failed };
}

const IST_DAY = (d: Date) => d.toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'Asia/Kolkata' });

export function renderExceptions(data: ExceptionsData, now: Date): { subject: string; html: string; slackText: string } {
  const base = appBaseUrl();
  const link = (href: string, text: string) => `<a href="${escapeHtml(base + href)}" style="color:#ED0331">${escapeHtml(text)}</a>`;
  const total = data.exceptions.length;
  const sections = data.exceptions.map((e) =>
    sectionHtml(`${e.severity === 'critical' ? '● ' : ''}${e.title}`, e.count, e.items.map((i) => `${link(i.href, i.label)} — ${escapeHtml(i.detail)}`), '', { href: base + e.href, label: `${e.count - e.items.length} more: ${e.hrefLabel}` }),
  );
  const couldNot = data.failed.length ? `<p style="margin:16px 0 0;font-size:13px;color:#b45309">Could not check: ${escapeHtml(data.failed.join(', '))}. This is not an all-clear for those.</p>` : '';
  const rules = `<p style="margin:16px 0 0;font-size:12px;color:#718096">How this list is made: ${data.exceptions.map((e) => escapeHtml(e.rule)).join(' ')}</p>`;
  const subject = total
    ? `Exceptions report · ${total} thing${total === 1 ? '' : 's'} need${total === 1 ? 's' : ''} you · ${IST_DAY(now)}`
    : data.failed.length ? `Exceptions report · ${data.failed.length} check${data.failed.length === 1 ? '' : 's'} could not run · ${IST_DAY(now)}` : `Exceptions report · nothing stuck · ${IST_DAY(now)}`;
  // "Nothing is stuck" is only said when every rule was checked.
  const none = data.failed.length ? 'Nothing was found by the checks that could run.' : 'Nothing is stuck or waiting.';
  const html = systemEmailShell('Exceptions report', `${IST_DAY(now)} · stuck sends, waiting approvals, mailboxes not read, reports that did not arrive`, `${sections.join('\n') || `<p style="font-size:13px;color:#059669">${none}</p>`}${couldNot}${rules}`);
  const lines = data.exceptions.flatMap((e) => [`• *${e.title}* (${e.count}) — ${e.summary}`, ...e.items.slice(0, 3).map((i) => `   ◦ ${i.label}: ${i.detail}`)]);
  const slackText = `*Exceptions report · ${IST_DAY(now)}*\n${lines.join('\n') || none}${data.failed.length ? `\n_Could not check: ${data.failed.join(', ')}_` : ''}\n<${base}/admin/scheduled-reports|Scheduled reports>`;
  return { subject, html, slackText };
}

export const EXCEPTIONS_SPEC: AlertSpec<ExceptionsData> = {
  kind: 'EXCEPTIONS_REPORT',
  marker: 'lastExceptionsReportOn',
  slackName: { username: 'MailFlow Exceptions', iconEmoji: ':rotating_light:' },
  enabled: (s) => s.alerts.exceptionsReport.enabled,
  lastRunOn: (s) => s.lastExceptionsReportOn,
  collect: collectExceptions,
  items: (d) => d.exceptions.length,
  // A rule that could not be checked is itself worth an email: silence must never mean "could not look".
  shouldSend: (d) => d.exceptions.length > 0 || d.failed.length > 0,
  render: (d, now) => renderExceptions(d, now),
};
