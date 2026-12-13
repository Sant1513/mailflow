import { ConversationStatus, EmailJobStatus, MessageClassification, MessageDirection, Prisma } from '@prisma/client';
import { prisma } from '@/lib/db/client';
import { utcTimestamp } from '@/lib/db/utcTimestamp';
import { QUICK_SEND_DESCRIPTION, QUICK_SEND_ON_APPROVAL } from '@/lib/quickSend/stats';
import { istRange } from '@/lib/dates/istRange';
import { formatTimeToSign, signingViewStatusWhere } from '@/lib/signing/analytics';
import { openedRecipients, recipientOpens, withGroupOpens } from '@/lib/recruiterSend/openStats';
import { csvCapNotice, neutraliseFormula } from '@/lib/export/csvCore';
import { activeUsersWhere } from '@/lib/analytics/activeUsers';
import { htmlToText } from '@/lib/editor/convert';
import { conversationScope, type Scope } from '@/lib/analytics/metrics';
import { AWAITING_REPLY_STATUSES, conversationBucketWhere, NEEDS_REPLY_STATUSES, VISIBLE_CONVERSATION } from '@/lib/metrics/conversations';
import { responseConversationIds, type ResponseView } from '@/lib/metrics/responseTimes';
import { campaignOutcomeIds, engagementHitIds, ENGAGEMENT_OUTCOMES, type EngagementChannel, type EngagementOutcome } from '@/lib/metrics/engagement';
import { replyMessageWhere, type ReplyChannelFilter } from '@/lib/metrics/replies';
import { suppressionWhere } from '@/lib/metrics/unsubscribes';
import { recruiterReplyCte } from '@/lib/metrics/recruiter';
import { HOUSEKEEPING_ACTIONS } from '@/lib/audit/actions';
import { ledgerOpenedPeople, ledgerReplyIds, ledgerReport, ledgerRows, parseLedgerFilters, type LedgerRow, type LedgerSource, type OpenedPerson } from '@/lib/analytics/sendLedger';
import type { DrillLevels } from '@/lib/analytics/drillLevels';
import { outreachLoaders } from '@/lib/outreach/drillKinds';

/**
 * "Click a number, see everything behind it." Every number on every dashboard has a `kind` here that
 * lists the rows that were counted — with the same filters the number used — and, for each row, the
 * full details: who, which campaign, what was sent, when, from which mailbox, what went wrong, and the
 * content. GET /api/drill (app/api/drill/route.ts) calls `loadDrill`; components/drill/Drill.tsx shows it.
 *
 * Scope is never taken from the browser: the route derives it from the session (the workspace, or the
 * whole organization for a Super Admin who asks for it), exactly as the dashboards do.
 */

export type Tone = 'good' | 'warn' | 'bad' | 'info' | 'neutral';
export interface DrillField { label: string; value: string; long?: boolean; href?: string }
export interface DrillRow {
  id: string;
  /** Who / what the row is about (a recipient, a campaign, a conversation…). */
  title: string;
  subtitle?: string;
  badge?: { text: string; tone: Tone };
  /** When, already formatted in India time. */
  at?: string;
  /** Where to open it in MailFlow. */
  href?: string;
  fields: DrillField[];
  /** The content (an email, a reply), as plain text. */
  body?: { label: string; text: string };
}
export interface DrillResult {
  kind: string;
  title: string;
  description: string;
  total: number;
  page: number;
  pageSize: number;
  rows: DrillRow[];
  note?: string;
  /** The levels around the list (breadcrumb, breakdown, causes): only the Outreach kind sets it. lib/analytics/drillLevels.ts */
  levels?: DrillLevels;
}

export interface DrillQuery {
  kind: string;
  scope: Scope;
  /** The signed-in person's organization (for things that belong to it whatever the scope). */
  organizationId: string;
  isSuperAdmin: boolean;
  isAdmin: boolean;
  /** ISO instant or IST day (YYYY-MM-DD): the window the number was counted over. */
  since?: string;
  until?: string;
  campaignId?: string;
  userId?: string;
  blastId?: string;
  batchId?: string;
  view?: string;
  q?: string;
  page: number;
  skip: number;
  take: number;
  /** Include the email / reply text (off for the CSV download). */
  withBody: boolean;
  /** Every raw query parameter, for kind-specific filters (assigneeId, status, tag, the ledger's filters…). */
  params: URLSearchParams;
}

export class DrillError extends Error {
  constructor(message: string, readonly status = 400) {
    super(message);
  }
}

type Loaded = Omit<DrillResult, 'kind' | 'page' | 'pageSize'>;

// ── small helpers ────────────────────────────────────────────────────────────

const IST = 'Asia/Kolkata';
export const ist = (d: Date | null | undefined): string | null => (d ? d.toLocaleString('en-IN', { dateStyle: 'medium', timeStyle: 'short', timeZone: IST }) : null);
type Maybe = string | number | boolean | null | undefined;
const f = (label: string, value: Maybe, extra: Partial<DrillField> = {}): DrillField | null => (value === null || value === undefined || value === '' ? null : { label, value: String(value), ...extra });
const compact = (xs: (DrillField | null)[]): DrillField[] => xs.filter((x): x is DrillField => !!x);
const yesNo = (b: boolean) => (b ? 'Yes' : 'No');
const nice = (s: string | null | undefined) => (s ? s.replace(/_/g, ' ').toLowerCase().replace(/^./, (c) => c.toUpperCase()) : null);
const MAX_BODY = 4000;
const text = (plain: string | null | undefined, html?: string | null): string | null => {
  const t = (plain && plain.trim()) || (html ? htmlToText(html) : '');
  if (!t) return null;
  return t.length > MAX_BODY ? `${t.slice(0, MAX_BODY).trimEnd()}…` : t;
};
const bodyOf = (label: string, t: string | null | undefined, html?: string | null): DrillRow['body'] => {
  const v = text(t, html);
  return v ? { label, text: v } : undefined;
};
const ci = (q: string) => ({ contains: q, mode: 'insensitive' as const });
const isQuickSend = (description: string | null | undefined) => description === QUICK_SEND_DESCRIPTION || description === QUICK_SEND_ON_APPROVAL;

function windowText(c: DrillQuery): string {
  const r = istRange(c.since, c.until);
  if (r.gte && r.lt) return `${ist(r.gte)} to ${ist(r.lt)}`;
  if (r.gte) return `since ${ist(r.gte)}`;
  if (r.lt) return `until ${ist(r.lt)}`;
  return 'all time';
}

/** "Chrome on Windows" from a browser's user-agent text. */
export function deviceOf(ua: string | null | undefined): string | null {
  if (!ua) return null;
  const os = /Windows/i.test(ua) ? 'Windows' : /Android/i.test(ua) ? 'Android' : /iPhone|iPad|iOS/i.test(ua) ? 'iOS' : /Mac OS X|Macintosh/i.test(ua) ? 'macOS' : /Linux/i.test(ua) ? 'Linux' : null;
  const browser = /Edg\//i.test(ua) ? 'Edge' : /Firefox\//i.test(ua) ? 'Firefox' : /Chrome\//i.test(ua) ? 'Chrome' : /Safari\//i.test(ua) ? 'Safari' : null;
  if (/GoogleImageProxy|Googlebot/i.test(ua)) return 'Gmail image proxy';
  return [browser ?? 'Unknown browser', os ? `on ${os}` : null].filter(Boolean).join(' ');
}

const campaignWhere = (c: DrillQuery): Prisma.CampaignWhereInput => ({
  ...('workspaceId' in c.scope ? { workspaceId: c.scope.workspaceId } : { organizationId: c.scope.organizationId }),
  ...(c.campaignId ? { id: c.campaignId } : {}),
  ...(c.userId ? { createdById: c.userId } : {}),
});

async function nameMap(ids: (string | null | undefined)[]): Promise<Map<string, string>> {
  const uniq = [...new Set(ids.filter((x): x is string => !!x))];
  if (!uniq.length) return new Map();
  const users = await prisma.user.findMany({ where: { id: { in: uniq } }, select: { id: true, name: true, email: true } });
  return new Map(users.map((u) => [u.id, u.name ? `${u.name} (${u.email})` : u.email]));
}

const personOf = (u: { name: string | null; email: string } | null | undefined) => (u ? (u.name ? `${u.name} (${u.email})` : u.email) : null);

function requireOrg(c: DrillQuery): string {
  if (!('organizationId' in c.scope) || !c.isSuperAdmin) throw new DrillError('Only a Super Admin can open this.', 403);
  return c.scope.organizationId;
}

// ── emails sent / failed / queued (campaigns + Quick Send) ───────────────────

async function emailJobs(c: DrillQuery, mode: 'SENT' | 'FAILED' | 'PENDING' | 'SKIPPED' | 'ALL'): Promise<Loaded> {
  const range = istRange(c.since, c.until);
  const dateKey = mode === 'SENT' ? 'sentAt' : mode === 'FAILED' ? 'lastAttemptAt' : null;
  const engagement = c.params.get('engagement');
  const touched = engagement === 'opened' || engagement === 'clicked';
  // "outcome" lists the emails a tile counted with the metric dictionary's cohort (lib/metrics/engagement.ts): the emails
  // SENT in the window that bounced / were delivered / opened / clicked / got a reply / sit in a funnel slice.
  const wanted = c.params.get('outcome');
  const outcome = mode === 'SENT' && wanted && (ENGAGEMENT_OUTCOMES as string[]).includes(wanted) ? (wanted as EngagementOutcome) : null;
  const channel = c.params.get('channel');
  const picked = outcome
    ? await campaignOutcomeIds(
        c.scope,
        { from: range.gte, to: range.lt },
        outcome,
        { campaignId: c.campaignId, userId: c.userId, batchId: c.batchId, accountId: c.params.get('accountId') ?? undefined, search: c.q, channels: channel === 'QUICK_SEND' || channel === 'CAMPAIGN' ? [channel as EngagementChannel] : undefined },
        { skip: c.skip, take: c.take },
      )
    : null;
  const where: Prisma.EmailJobWhereInput = picked ? { id: { in: picked.ids } } : {
    campaign: campaignWhere(c),
    ...(mode === 'ALL' ? {} : { status: mode === 'PENDING' ? { in: [EmailJobStatus.QUEUED, EmailJobStatus.SENDING] } : mode === 'SENT' ? EmailJobStatus.SENT : mode === 'SKIPPED' ? EmailJobStatus.SKIPPED : EmailJobStatus.FAILED }),
    ...(c.batchId ? { batchId: c.batchId } : {}),
    ...(c.params.get('accountId') ? { emailProviderAccountId: c.params.get('accountId')! } : {}),
    // "Not opened": sent, with no open by a person recorded (images blocked also counts).
    ...(engagement === 'unopened' ? { trackingEvents: { none: { type: 'OPEN', automated: false } } } : {}),
    // "Opened" / "clicked": a person opened or clicked it (inside the window, when one is given — the window then
    // dates the open or click, not the send, as the Deliverability page counts it).
    ...(touched ? { trackingEvents: { some: { type: engagement === 'opened' ? 'OPEN' : 'CLICK', automated: false, ...(range.gte || range.lt ? { createdAt: range } : {}) } } } : {}),
    ...(dateKey && !touched && (range.gte || range.lt) ? { [dateKey]: range } : {}),
    ...(c.q ? { OR: [{ toEmail: ci(c.q) }, { subject: ci(c.q) }, { campaign: { name: ci(c.q) } }] } : {}),
  };
  const [total, loaded] = await Promise.all([
    picked ? Promise.resolve(picked.total) : prisma.emailJob.count({ where }),
    prisma.emailJob.findMany({
      where,
      orderBy: mode === 'SENT' ? [{ sentAt: 'desc' }, { id: 'asc' }] : mode === 'FAILED' ? [{ lastAttemptAt: 'desc' }, { id: 'asc' }] : [{ createdAt: 'desc' }, { id: 'asc' }],
      skip: picked ? 0 : c.skip,
      take: picked ? picked.ids.length : c.take,
      select: {
        id: true, status: true, toEmail: true, ccEmails: true, bccEmails: true, fromName: true, fromEmail: true, replyTo: true, subject: true,
        sendReason: true, skipReason: true, errorCode: true, errorMessage: true, retryCount: true, lastAttemptAt: true, sentAt: true, createdAt: true,
        campaign: { select: { id: true, name: true, description: true, createdBy: { select: { name: true, email: true } }, workspace: { select: { name: true } } } },
        batch: { select: { label: true } },
        emailProviderAccount: { select: { emailAddress: true } },
        record: { select: { contact: { select: { name: true } } } },
      },
    }),
  ]);
  // The cohort query already put the page in order (newest send first).
  const jobs = picked ? picked.ids.flatMap((id) => loaded.filter((j) => j.id === id)) : loaded;
  const ids = jobs.map((j) => j.id);
  const [tracking, bodies] = await Promise.all([
    ids.length ? prisma.emailTrackingEvent.groupBy({ by: ['emailJobId', 'type'], where: { automated: false, emailJobId: { in: ids } }, _count: { _all: true } }) : Promise.resolve([]),
    c.withBody && ids.length ? prisma.emailJob.findMany({ where: { id: { in: ids } }, select: { id: true, plainText: true, html: true } }) : Promise.resolve([]),
  ]);
  const seen = (id: string, type: string) => tracking.find((t) => t.emailJobId === id && t.type === type)?._count._all ?? 0;
  const bodyById = new Map(bodies.map((b) => [b.id, b]));

  const rows: DrillRow[] = jobs.map((j) => {
    const opens = seen(j.id, 'OPEN');
    const clicks = seen(j.id, 'CLICK');
    const b = bodyById.get(j.id);
    return {
      id: j.id,
      title: j.toEmail,
      subtitle: `${j.campaign.name} · ${j.subject}`,
      badge: j.status === 'SENT' ? { text: 'Sent', tone: 'good' } : j.status === 'FAILED' ? { text: 'Failed', tone: 'bad' } : j.status === 'SKIPPED' ? { text: 'Skipped', tone: 'warn' } : { text: nice(j.status) ?? j.status, tone: 'info' },
      at: ist(j.sentAt ?? j.lastAttemptAt ?? j.createdAt) ?? undefined,
      href: `/campaigns/${j.campaign.id}`,
      fields: compact([
        f('Recipient', j.record?.contact?.name ? `${j.record.contact.name} <${j.toEmail}>` : j.toEmail),
        f('Campaign', j.campaign.name, { href: `/campaigns/${j.campaign.id}` }),
        f('Type', isQuickSend(j.campaign.description) ? 'Quick Send' : 'Campaign'),
        f('Subject', j.subject),
        f('Status', nice(j.status)),
        f('Sent', ist(j.sentAt)),
        f('Last attempt', ist(j.lastAttemptAt)),
        f('Queued', ist(j.createdAt)),
        f('What went wrong', [j.errorCode, j.errorMessage].filter(Boolean).join(' — '), { long: true }),
        f('Skipped because', j.skipReason, { long: true }),
        f('Attempts', j.retryCount || null),
        f('Sent as', j.fromName ? `${j.fromName} <${j.fromEmail}>` : j.fromEmail),
        f('Sent from mailbox', j.emailProviderAccount?.emailAddress),
        f('Reply-To', j.replyTo),
        f('Cc', j.ccEmails.join(', ')),
        f('Bcc', j.bccEmails.join(', ')),
        f('Launched by', personOf(j.campaign.createdBy)),
        f('Workspace', j.campaign.workspace.name),
        f('Batch', j.batch?.label),
        f('Opened', j.status === 'SENT' ? `${opens} time${opens === 1 ? '' : 's'}` : null),
        f('Link clicks', j.status === 'SENT' ? clicks : null),
        f('Why it was sent', j.sendReason, { long: true }),
      ]),
      body: b ? bodyOf('Email content', b.plainText, b.html) : undefined,
    };
  });
  const what = mode === 'ALL' ? 'Every email this campaign made, whatever happened to it' : mode === 'SENT' ? 'Campaign and Quick Send emails that were sent' : mode === 'FAILED' ? 'Campaign and Quick Send emails that failed' : mode === 'SKIPPED' ? 'Emails that were skipped (not sent on purpose: suppressed, duplicate, cool-off…)' : 'Campaign and Quick Send emails waiting to be sent (queued or sending now)';
  const outcomeText: Partial<Record<EngagementOutcome, string>> = {
    bounced: 'sent and then bounced (the address bounced after the send)',
    delivered: 'sent and not bounced',
    opened: 'delivered and opened by a person at least 60 seconds after sending (link scanners and image proxies are left out)',
    unopened: 'delivered, with no open by a person recorded (blocked images also count)',
    clicked: 'delivered and a link in them was clicked by a person',
    replied: 'delivered, and a person replied in the email\'s own thread',
    unsubscribed: 'sent to someone who then unsubscribed',
    'stage:bounced': 'bounced',
    'stage:replied': 'delivered and replied to',
    'stage:opened': 'delivered and opened, but not replied to',
    'stage:delivered': 'delivered, not opened and not replied to',
  };
  const extra = outcome && outcomeText[outcome] ? `Campaign and Quick Send emails that were ${outcomeText[outcome]}` : null;
  return { title: mode === 'ALL' ? 'All emails' : mode === 'SENT' ? 'Emails sent' : mode === 'FAILED' ? 'Failed emails' : mode === 'SKIPPED' ? 'Skipped emails' : 'Pending sends', description: `${extra ?? what} — ${mode === 'PENDING' ? 'right now' : windowText(c)}${outcome ? ', by the time they were sent' : ''}.`, total, rows };
}

// ── replies ──────────────────────────────────────────────────────────────────

/** Which campaign / Recruiter send each conversation belongs to (matched by Gmail thread + mailbox). */
async function campaignsByThread(items: { threadId: string | null; accountId: string }[]) {
  const map = new Map<string, { id: string; name: string }>();
  const pairs = items.filter((i) => i.threadId);
  if (!pairs.length) return map;
  const jobs = await prisma.emailJob.findMany({
    where: { OR: pairs.map((p) => ({ gmailThreadId: p.threadId!, emailProviderAccountId: p.accountId })) },
    select: { gmailThreadId: true, emailProviderAccountId: true, campaign: { select: { id: true, name: true } } },
    take: pairs.length * 3,
  });
  for (const j of jobs) map.set(`${j.emailProviderAccountId}:${j.gmailThreadId}`, j.campaign);
  return map;
}

const blastNames = async (ids: (string | null)[]) => {
  const uniq = [...new Set(ids.filter((x): x is string => !!x))];
  const rows = uniq.length ? await prisma.recruiterBlast.findMany({ where: { id: { in: uniq } }, select: { id: true, name: true } }) : [];
  return new Map(rows.map((b) => [b.id, b.name]));
};

/** The full rows for a list of reply message ids, in that order. */
async function replyRows(ids: string[], withBody: boolean): Promise<DrillRow[]> {
  if (!ids.length) return [];
  const msgs = await prisma.conversationMessage.findMany({
    where: { id: { in: ids } },
    select: {
      id: true, senderEmail: true, senderName: true, subject: true, snippet: true, receivedAt: true, aiIntent: true, aiIntentConfidence: true, hasAttachments: true, isRead: true, conversationId: true,
      conversation: {
        select: {
          id: true, status: true, unread: true, ownerId: true, gmailThreadId: true, emailProviderAccountId: true, recruiterBlastId: true,
          assignee: { select: { name: true, email: true } }, account: { select: { emailAddress: true } }, workspace: { select: { name: true } }, contact: { select: { name: true } },
        },
      },
    },
  });
  const [bodies, owners, byThread, blasts] = await Promise.all([
    withBody ? prisma.conversationMessage.findMany({ where: { id: { in: ids } }, select: { id: true, plainTextBody: true, htmlBody: true } }) : Promise.resolve([]),
    nameMap(msgs.map((m) => m.conversation.ownerId)),
    campaignsByThread(msgs.map((m) => ({ threadId: m.conversation.gmailThreadId, accountId: m.conversation.emailProviderAccountId }))),
    blastNames(msgs.map((m) => m.conversation.recruiterBlastId)),
  ]);
  const bodyById = new Map(bodies.map((b) => [b.id, b]));
  const byId = new Map(msgs.map((m) => [m.id, m]));
  return ids.flatMap((id) => {
    const m = byId.get(id);
    if (!m) return [];
    const cv = m.conversation;
    const campaign = byThread.get(`${cv.emailProviderAccountId}:${cv.gmailThreadId}`);
    const blast = cv.recruiterBlastId ? blasts.get(cv.recruiterBlastId) : null;
    const b = bodyById.get(id);
    return [{
      id,
      title: m.senderName ? `${m.senderName} <${m.senderEmail}>` : m.senderEmail,
      subtitle: m.subject || '(no subject)',
      badge: m.aiIntent ? { text: nice(m.aiIntent) ?? m.aiIntent, tone: 'info' as Tone } : undefined,
      at: ist(m.receivedAt) ?? undefined,
      href: `/inbox/${m.conversationId}`,
      fields: compact([
        f('From', m.senderName ? `${m.senderName} <${m.senderEmail}>` : m.senderEmail),
        f('Contact name', cv.contact.name),
        f('Subject', m.subject),
        f('Received', ist(m.receivedAt)),
        f('Replied to', campaign?.name ?? (blast ? `Recruiter Bulk Send: ${blast}` : null), { href: campaign ? `/campaigns/${campaign.id}` : cv.recruiterBlastId ? `/recruiter-send/${cv.recruiterBlastId}` : undefined }),
        f('Came into mailbox', cv.account.emailAddress),
        f('Conversation owner', owners.get(cv.ownerId)),
        f('Assigned to', personOf(cv.assignee)),
        f('Workspace', cv.workspace.name),
        f('Conversation status', nice(cv.status)),
        f('Read', yesNo(m.isRead)),
        f('What the reply is about', m.aiIntent ? `${nice(m.aiIntent)}${m.aiIntentConfidence ? ` (${Math.round(m.aiIntentConfidence * 100)}% sure)` : ''}` : null),
        f('Attachments', m.hasAttachments ? 'Yes' : null),
      ]),
      body: b ? bodyOf('Reply', b.plainTextBody, b.htmlBody) : m.snippet ? { label: 'Reply (preview)', text: m.snippet } : undefined,
    }];
  });
}

/** Conversations that were started by a campaign's emails (Gmail thread + mailbox match). */
async function conversationIdsOfCampaign(campaignId: string): Promise<string[]> {
  const rows = await prisma.$queryRaw<{ id: string }[]>`
    SELECT DISTINCT cv."id" FROM "Conversation" cv JOIN "EmailJob" j ON j."gmailThreadId" = cv."gmailThreadId" AND j."emailProviderAccountId" = cv."emailProviderAccountId"
    WHERE j."campaignId" = ${campaignId}`;
  return rows.map((r) => r.id);
}

async function replies(c: DrillQuery): Promise<Loaded> {
  const range = istRange(c.since, c.until);
  // channel=campaign: replies to campaign and Quick Send emails (the dashboard's "Replies received"); channel=recruiter:
  // replies in Recruiter Bulk Send threads; no channel: both, as the Organization page counts them.
  const wantedChannel = c.params.get('channel');
  const channel: ReplyChannelFilter = wantedChannel === 'campaign' || wantedChannel === 'recruiter' ? wantedChannel : 'all';
  const dictionary = replyMessageWhere(c.scope, { from: range.gte, to: range.lt }, channel);
  const conv: Prisma.ConversationWhereInput = { ...(dictionary.conversation as Prisma.ConversationWhereInput), ...(c.userId ? { ownerId: c.userId } : {}), ...(c.blastId ? { recruiterBlastId: c.blastId } : {}) };
  if (c.campaignId) {
    const ok = await prisma.campaign.findFirst({ where: campaignWhere(c), select: { id: true } });
    conv.id = { in: ok ? await conversationIdsOfCampaign(c.campaignId) : [] };
  }
  const where: Prisma.ConversationMessageWhereInput = {
    ...dictionary,
    conversation: conv,
    ...(c.q ? { OR: [{ senderEmail: ci(c.q) }, { senderName: ci(c.q) }, { subject: ci(c.q) }] } : {}),
  };
  const [total, ids] = await Promise.all([
    prisma.conversationMessage.count({ where }),
    prisma.conversationMessage.findMany({ where, orderBy: [{ receivedAt: 'desc' }, { id: 'asc' }], skip: c.skip, take: c.take, select: { id: true } }),
  ]);
  return {
    title: 'Replies received',
    description: `Human replies${channel === 'campaign' ? ' to campaign and Quick Send emails' : channel === 'recruiter' ? ' to Recruiter Bulk Sends' : ''} (not out-of-office, auto-replies or bounces) — ${windowText(c)}.`,
    total,
    rows: await replyRows(ids.map((i) => i.id), c.withBody),
  };
}

// ── conversations (inbox) ────────────────────────────────────────────────────

const CONV_SELECT = {
  id: true, subject: true, recipientEmail: true, status: true, unread: true, ownerId: true, messageCount: true, firstMessageAt: true, lastMessageAt: true, createdAt: true,
  gmailThreadId: true, emailProviderAccountId: true, recruiterBlastId: true,
  account: { select: { emailAddress: true } }, workspace: { select: { name: true } }, assignee: { select: { name: true, email: true } }, contact: { select: { name: true } },
  tags: { select: { tag: { select: { name: true } } } },
} satisfies Prisma.ConversationSelect;
type ConvRow = Prisma.ConversationGetPayload<{ select: typeof CONV_SELECT }>;

async function conversationRows(convs: ConvRow[], withBody: boolean): Promise<DrillRow[]> {
  if (!convs.length) return [];
  const ids = convs.map((x) => x.id);
  const [owners, byThread, blasts, last] = await Promise.all([
    nameMap(convs.map((x) => x.ownerId)),
    campaignsByThread(convs.map((x) => ({ threadId: x.gmailThreadId, accountId: x.emailProviderAccountId }))),
    blastNames(convs.map((x) => x.recruiterBlastId)),
    (async () => {
      const newest = await prisma.conversationMessage.findMany({ where: { conversationId: { in: ids } }, orderBy: { createdAt: 'desc' }, distinct: ['conversationId'], select: { id: true, conversationId: true } });
      const msgs = newest.length
        ? await prisma.conversationMessage.findMany({ where: { id: { in: newest.map((n) => n.id) } }, select: { conversationId: true, direction: true, senderEmail: true, snippet: true, sentAt: true, receivedAt: true, ...(withBody ? { plainTextBody: true, htmlBody: true } : {}) } })
        : [];
      return new Map(msgs.map((m) => [m.conversationId, m]));
    })(),
  ]);
  return convs.map((cv) => {
    const campaign = byThread.get(`${cv.emailProviderAccountId}:${cv.gmailThreadId}`);
    const blast = cv.recruiterBlastId ? blasts.get(cv.recruiterBlastId) : null;
    const m = last.get(cv.id) as ({ direction: string; senderEmail: string; snippet: string | null; sentAt: Date | null; receivedAt: Date | null; plainTextBody?: string | null; htmlBody?: string | null }) | undefined;
    return {
      id: cv.id,
      title: cv.subject || '(no subject)',
      subtitle: cv.contact.name ? `${cv.contact.name} · ${cv.recipientEmail}` : cv.recipientEmail,
      badge: cv.unread ? { text: 'Unread', tone: 'warn' as Tone } : { text: nice(cv.status) ?? cv.status, tone: cv.status === 'RESOLVED' || cv.status === 'CLOSED' ? ('good' as Tone) : ('neutral' as Tone) },
      at: ist(cv.lastMessageAt ?? cv.createdAt) ?? undefined,
      href: `/inbox/${cv.id}`,
      fields: compact([
        f('Contact', cv.contact.name ? `${cv.contact.name} <${cv.recipientEmail}>` : cv.recipientEmail),
        f('Subject', cv.subject),
        f('Status', nice(cv.status)),
        f('Unread', yesNo(cv.unread)),
        f('Campaign', campaign?.name ?? (blast ? `Recruiter Bulk Send: ${blast}` : null), { href: campaign ? `/campaigns/${campaign.id}` : cv.recruiterBlastId ? `/recruiter-send/${cv.recruiterBlastId}` : undefined }),
        f('Mailbox', cv.account.emailAddress),
        f('Owner', owners.get(cv.ownerId)),
        f('Assigned to', personOf(cv.assignee) ?? 'Nobody'),
        f('Workspace', cv.workspace.name),
        f('Messages', cv.messageCount),
        f('Started', ist(cv.firstMessageAt ?? cv.createdAt)),
        f('Last message', ist(cv.lastMessageAt)),
        f('Tags', cv.tags.map((t) => t.tag.name).join(', ')),
        f('Last message from', m ? `${m.direction === 'INBOUND' ? 'Them' : 'You'}: ${m.senderEmail}` : null),
      ]),
      body: m ? (withBody ? bodyOf('Last message', m.plainTextBody, m.htmlBody) ?? (m.snippet ? { label: 'Last message (preview)', text: m.snippet } : undefined) : undefined) : undefined,
    };
  });
}

/** The response-time views (lib/metrics/responseTimes.ts): who wrote, who was answered, who was not. 'responded' is the answered ones. */
function responseViewOf(view: string): ResponseView | null {
  return view === 'responded' ? 'answered' : view === 'unanswered' ? 'unanswered' : view === 'with-inbound' ? 'with-inbound' : null;
}

const DONE_STATUSES = [ConversationStatus.RESOLVED, ConversationStatus.CLOSED];

async function conversationList(where: Prisma.ConversationWhereInput, c: DrillQuery): Promise<{ total: number; rows: DrillRow[] }> {
  const full: Prisma.ConversationWhereInput = {
    ...where,
    ...(c.q ? { AND: [...(Array.isArray(where.AND) ? where.AND : where.AND ? [where.AND] : []), { OR: [{ subject: ci(c.q) }, { recipientEmail: ci(c.q) }, { contact: { name: ci(c.q) } }] }] } : {}),
  };
  const [total, convs] = await Promise.all([
    prisma.conversation.count({ where: full }),
    prisma.conversation.findMany({ where: full, orderBy: [{ lastMessageAt: { sort: 'desc', nulls: 'last' } }, { id: 'asc' }], skip: c.skip, take: c.take, select: CONV_SELECT }),
  ]);
  return { total, rows: await conversationRows(convs, c.withBody) };
}

async function conversations(c: DrillQuery): Promise<Loaded> {
  const range = istRange(c.since, c.until);
  // needs-reply / awaiting-reply / resolved are the metric dictionary's buckets (lib/metrics/conversations.ts), the same
  // filters the dashboard tiles and the Inbox rail use. The old view=open meant "open, in progress or waiting": it is now needs-reply.
  const view = c.view === 'open' ? 'needs-reply' : c.view ?? 'all';
  const bucket = view === 'needs-reply' || view === 'awaiting-reply' || view === 'resolved' ? view : null;
  // The response views (first response, answer rate) are windowed by when the person FIRST WROTE, not by when the thread was created.
  const responseView = responseViewOf(view);
  const extra: Prisma.ConversationWhereInput = { ...(range.gte || range.lt ? (responseView ? {} : { createdAt: range }) : {}), ...(view === 'unread' ? { unread: true } : {}) };
  const where: Prisma.ConversationWhereInput = bucket ? conversationBucketWhere(c.scope, bucket, extra) : { AND: [conversationScope(c.scope), VISIBLE_CONVERSATION, extra] };
  if (c.campaignId) {
    // One campaign's conversations: the email threads its sends started (what the campaign page counts as replied).
    const ok = await prisma.campaign.findFirst({ where: campaignWhere(c), select: { id: true } });
    where.id = { in: ok ? await conversationIdsOfCampaign(c.campaignId) : [] };
  }
  if (responseView) {
    const ids = await responseConversationIds(c.scope, { from: range.gte, to: range.lt }, responseView);
    const have = where.id && typeof where.id === 'object' && 'in' in where.id ? (where.id.in as string[]) : null;
    where.id = { in: have ? ids.filter((id) => have.includes(id)) : ids };
  }
  // "Replied": a person answered in the thread (not a bounce or auto-reply) — how Quick Send counts replies.
  if (c.params.get('engagement') === 'replied') where.messages = { some: { direction: MessageDirection.INBOUND, classification: MessageClassification.HUMAN_REPLY } };
  const { total, rows } = await conversationList(where, c);
  const what: Record<string, string> = {
    all: 'Conversations (an email thread with one person; threads that only hold bounce notices are left out)',
    'needs-reply': 'Conversations that need a reply: someone wrote back and nobody has resolved it (open or in progress) — the Inbox\'s Open list',
    'awaiting-reply': 'Conversations awaiting a reply: we wrote, the other person has not answered yet',
    resolved: 'Resolved or closed conversations',
    unread: 'Conversations with a reply nobody has read yet',
    responded: 'Conversations where a person wrote in and we answered afterwards (first response = our next message after the person\'s first reply)',
    unanswered: 'Conversations where a person wrote in and nobody has answered yet',
    'with-inbound': 'Conversations in which a person wrote in (a reply, not a bounce, out-of-office or auto-reply) — the sample the response times are taken from',
  };
  return { title: view === 'unread' ? 'Unread conversations' : view === 'needs-reply' ? 'Conversations that need a reply' : view === 'awaiting-reply' ? 'Conversations awaiting a reply' : view === 'resolved' ? 'Resolved conversations' : view === 'responded' ? 'Conversations we answered' : view === 'unanswered' ? 'Conversations nobody has answered' : view === 'with-inbound' ? 'Conversations a person wrote in' : 'Conversations', description: `${what[view] ?? what.all}${range.gte || range.lt ? (responseView ? ` — the person first wrote ${windowText(c)}` : ` — started ${windowText(c)}`) : ''}.`, total, rows };
}

/** Team Performance: the same conversations its tiles count (its date range, agent, status and tag filters). */
async function performance(c: DrillQuery): Promise<Loaded> {
  if (!('workspaceId' in c.scope)) throw new DrillError('Team Performance is per workspace.');
  const range = istRange(c.since, c.until);
  const p = c.params;
  // The same conversations the Inbox lists: threads that only hold bounce notices are left out (lib/metrics/conversations.ts).
  const base: Prisma.ConversationWhereInput = { workspaceId: c.scope.workspaceId, ...VISIBLE_CONVERSATION, ...(range.gte || range.lt ? { createdAt: range } : {}) };
  const assignee = p.get('assigneeId');
  if (assignee === 'none') base.assigneeId = null;
  else if (assignee) base.assigneeId = assignee;
  const status = p.get('status');
  if (status === 'resolved') base.status = { in: DONE_STATUSES };
  else if (status === 'open') base.status = { in: [ConversationStatus.OPEN, ConversationStatus.IN_PROGRESS] };
  else if (status) base.status = status as ConversationStatus;
  if (p.get('tag')) base.tags = { some: { tag: { name: p.get('tag')! } } };
  const view = c.view ?? 'total';
  const where: Prisma.ConversationWhereInput = { ...base };
  // Open = needs reply (the Inbox Open list), Awaiting = we wrote and they have not answered; the page's own status filter still applies on top.
  const statusAnd = (statuses: ConversationStatus[]): Prisma.ConversationWhereInput => ({ AND: [{ status: { in: statuses } }] });
  if (view === 'open') Object.assign(where, statusAnd(NEEDS_REPLY_STATUSES));
  if (view === 'awaiting') Object.assign(where, statusAnd(AWAITING_REPLY_STATUSES));
  if (view === 'resolved') Object.assign(where, statusAnd(DONE_STATUSES));
  // The conversations behind "Avg resolution time": resolved, with the moment they were resolved on record (Conversation.resolvedAt).
  if (view === 'resolution-timed') Object.assign(where, { AND: [{ status: { in: DONE_STATUSES } }, { resolvedAt: { not: null } }] });
  if (view === 'unread') where.unread = true;
  const responseView = responseViewOf(view);
  // The response views take the page's own conversations (its date range, agent, status and tag) as their sample.
  if (responseView) where.id = { in: await responseConversationIds(c.scope, {}, responseView, base) };
  const { total, rows } = await conversationList(where, c);
  const names: Record<string, string> = { total: 'Total conversations', open: 'Needs reply', awaiting: 'Awaiting reply', resolved: 'Resolved', 'resolution-timed': 'Resolved, with a recorded resolution time', unread: 'Unread', responded: 'Answered', unanswered: 'Not answered yet', 'with-inbound': 'A person wrote in' };
  return { title: names[view] ?? 'Conversations', description: `Conversations started ${windowText(c)}${assignee ? (assignee === 'none' ? ', not assigned to anyone' : ', assigned to the chosen agent') : ''}${status ? `, status ${status}` : ''}${p.get('tag') ? `, tagged ${p.get('tag')}` : ''} — the same ones Team Performance counted.`, total, rows };
}

async function followUps(c: DrillQuery): Promise<Loaded> {
  const where: Prisma.FollowUpWhereInput = { conversation: conversationScope(c.scope), completed: false, dueDate: { lte: new Date() }, ...(c.q ? { OR: [{ note: ci(c.q) }, { conversation: { subject: ci(c.q) } }, { conversation: { recipientEmail: ci(c.q) } }] } : {}) };
  const [total, list] = await Promise.all([
    prisma.followUp.count({ where }),
    prisma.followUp.findMany({ where, orderBy: [{ dueDate: 'asc' }, { id: 'asc' }], skip: c.skip, take: c.take, select: { id: true, dueDate: true, note: true, remindedAt: true, createdAt: true, conversation: { select: CONV_SELECT } } }),
  ]);
  const base = await conversationRows(list.map((l) => l.conversation), c.withBody);
  const rows = list.map((l, i) => {
    const r = base[i]!;
    const days = Math.max(0, Math.floor((Date.now() - l.dueDate.getTime()) / 86_400_000));
    return {
      ...r,
      id: l.id,
      badge: { text: days > 0 ? `${days} day${days === 1 ? '' : 's'} overdue` : 'Due now', tone: days > 2 ? ('bad' as Tone) : ('warn' as Tone) },
      at: ist(l.dueDate) ?? undefined,
      fields: compact([f('Follow-up due', ist(l.dueDate)), f('Note', l.note, { long: true }), f('Reminder sent', ist(l.remindedAt)), f('Follow-up created', ist(l.createdAt))]).concat(r.fields),
    };
  });
  return { title: 'Follow-ups due', description: 'Follow-ups that are due now and not yet done.', total, rows };
}

// ── opens, clicks, unsubscribes ──────────────────────────────────────────────

async function trackingEvents(c: DrillQuery, type: 'OPEN' | 'CLICK'): Promise<Loaded> {
  const range = istRange(c.since, c.until);
  // One campaign: the hits its "Total opens" / "Total clicks" counted (lib/metrics/engagement.ts): by a person, after the too-fast limit, on a delivered email.
  const campaign = c.campaignId ? await prisma.campaign.findFirst({ where: campaignWhere(c), select: { id: true } }) : null;
  const picked = c.campaignId ? (campaign ? await engagementHitIds({ campaignId: c.campaignId }, type, { skip: c.skip, take: c.take }) : { total: 0, ids: [] as string[] }) : null;
  const where: Prisma.EmailTrackingEventWhereInput = picked ? { id: { in: picked.ids } } : {
    automated: false,
    type,
    campaign: campaignWhere(c),
    ...(range.gte || range.lt ? { createdAt: range } : {}),
    ...(c.q ? { OR: [{ email: ci(c.q) }, { url: ci(c.q) }, { emailJob: { subject: ci(c.q) } }] } : {}),
  };
  const [total, events] = await Promise.all([
    picked ? Promise.resolve(picked.total) : prisma.emailTrackingEvent.count({ where }),
    prisma.emailTrackingEvent.findMany({
      where, orderBy: [{ createdAt: 'desc' }, { id: 'asc' }], ...(picked ? {} : { skip: c.skip, take: c.take }),
      select: { id: true, email: true, url: true, userAgent: true, createdAt: true, campaign: { select: { id: true, name: true } }, emailJob: { select: { subject: true, sentAt: true, fromEmail: true } } },
    }),
  ]);
  const rows: DrillRow[] = events.map((e) => ({
    id: e.id,
    title: e.email,
    subtitle: `${e.campaign.name}${e.emailJob.subject ? ` · ${e.emailJob.subject}` : ''}`,
    badge: { text: type === 'OPEN' ? 'Opened' : 'Clicked', tone: 'info' },
    at: ist(e.createdAt) ?? undefined,
    href: `/campaigns/${e.campaign.id}`,
    fields: compact([
      f('Recipient', e.email),
      f(type === 'OPEN' ? 'Opened' : 'Clicked', ist(e.createdAt)),
      f('Link clicked', type === 'CLICK' ? e.url : null, { long: true }),
      f('Campaign', e.campaign.name, { href: `/campaigns/${e.campaign.id}` }),
      f('Subject', e.emailJob.subject),
      f('Email sent', ist(e.emailJob.sentAt)),
      f('Sent from', e.emailJob.fromEmail),
      f('Device', deviceOf(e.userAgent)),
    ]),
  }));
  return { title: type === 'OPEN' ? 'Email opens' : 'Link clicks', description: `Every ${type === 'OPEN' ? 'open' : 'click'} by a person (link scanners and preview bots are left out) — ${windowText(c)}.`, total, rows };
}

/** Unique openers / clickers — one row per person, with everything they opened or clicked. */
async function uniqueTracking(c: DrillQuery, type: 'OPEN' | 'CLICK'): Promise<Loaded> {
  const range = istRange(c.since, c.until);
  const conds: Prisma.Sql[] = [
    'workspaceId' in c.scope ? Prisma.sql`ca."workspaceId" = ${c.scope.workspaceId}` : Prisma.sql`ca."organizationId" = ${c.scope.organizationId}`,
    Prisma.sql`e."automated" = false`,
    Prisma.sql`e."type" = ${type}`,
  ];
  if (range.gte) conds.push(Prisma.sql`e."createdAt" >= ${utcTimestamp(range.gte)}`);
  if (range.lt) conds.push(Prisma.sql`e."createdAt" < ${utcTimestamp(range.lt)}`);
  if (c.campaignId) conds.push(Prisma.sql`e."campaignId" = ${c.campaignId}`);
  if (c.userId) conds.push(Prisma.sql`ca."createdById" = ${c.userId}`);
  if (c.q) conds.push(Prisma.sql`e."email" ILIKE ${`%${c.q.replace(/[%_\\]/g, (ch) => `\\${ch}`)}%`}`);
  const where = Prisma.join(conds, ' AND ');
  // "Opened more than once": only people with at least `min` opens / clicks.
  const min = Math.max(1, Math.floor(Number(c.params.get('min')) || 1));
  const having = min > 1 ? Prisma.sql`HAVING COUNT(*) >= ${min}` : Prisma.empty;
  const [count, people] = await Promise.all([
    prisma.$queryRaw<any[]>`SELECT COUNT(*) n FROM (SELECT e."email" FROM "EmailTrackingEvent" e JOIN "Campaign" ca ON ca."id" = e."campaignId" WHERE ${where} GROUP BY e."email" ${having}) t`,
    prisma.$queryRaw<any[]>`SELECT e."email" email, COUNT(*) times, MIN(e."createdAt") first_at, MAX(e."createdAt") last_at, COUNT(DISTINCT e."campaignId") campaigns
      FROM "EmailTrackingEvent" e JOIN "Campaign" ca ON ca."id" = e."campaignId" WHERE ${where}
      GROUP BY e."email" ${having} ORDER BY MAX(e."createdAt") DESC, e."email" LIMIT ${c.take} OFFSET ${c.skip}`,
  ]);
  const emails = people.map((p) => p.email as string);
  const events = emails.length
    ? await prisma.emailTrackingEvent.findMany({
        where: { automated: false, type, email: { in: emails }, campaign: campaignWhere(c), ...(range.gte || range.lt ? { createdAt: range } : {}) },
        orderBy: { createdAt: 'desc' },
        take: Math.min(3000, emails.length * 60),
        select: { email: true, url: true, userAgent: true, createdAt: true, campaign: { select: { id: true, name: true } }, emailJob: { select: { subject: true } } },
      })
    : [];
  const rows: DrillRow[] = people.map((p) => {
    const mine = events.filter((e) => e.email === p.email);
    const uniq = <T,>(xs: (T | null | undefined)[]) => [...new Set(xs.filter((x): x is T => !!x))];
    const campaigns = uniq(mine.map((e) => e.campaign.name));
    const firstCampaign = mine[0]?.campaign;
    const times = Number(p.times);
    return {
      id: p.email as string,
      title: p.email as string,
      subtitle: `${times} ${type === 'OPEN' ? 'open' : 'click'}${times === 1 ? '' : 's'} · ${Number(p.campaigns)} campaign${Number(p.campaigns) === 1 ? '' : 's'}`,
      badge: { text: type === 'OPEN' ? 'Opened' : 'Clicked', tone: 'info' },
      at: ist(new Date(p.last_at)) ?? undefined,
      href: firstCampaign ? `/campaigns/${firstCampaign.id}` : undefined,
      fields: compact([
        f('Person', p.email),
        f(type === 'OPEN' ? 'Times opened' : 'Times clicked', times),
        f('First', ist(new Date(p.first_at))),
        f('Latest', ist(new Date(p.last_at))),
        f('Campaigns', campaigns.slice(0, 8).join(', '), { long: true }),
        f('Subjects', uniq(mine.map((e) => e.emailJob.subject)).slice(0, 8).join(' | '), { long: true }),
        f('Links clicked', type === 'CLICK' ? uniq(mine.map((e) => e.url)).slice(0, 12).join('\n') : null, { long: true }),
        f('Last device', deviceOf(mine[0]?.userAgent)),
      ]),
    };
  });
  return {
    title: type === 'OPEN' ? 'People who opened' : 'People who clicked',
    description: `One row per person who ${type === 'OPEN' ? 'opened an email' : 'clicked a link'} (link scanners and preview bots are left out) — ${windowText(c)}.`,
    total: Number(count[0]?.n ?? 0),
    rows,
  };
}

async function suppressions(c: DrillQuery): Promise<Loaded> {
  const range = istRange(c.since, c.until);
  // One campaign's unsubscribes: people it was sent to who unsubscribed after it was created (as Quick Send counts them).
  let ofCampaign: Prisma.EmailSuppressionWhereInput = {};
  if (c.view === 'unsubscribed' && c.campaignId) {
    const camp = await prisma.campaign.findFirst({ where: campaignWhere(c), select: { id: true, createdAt: true } });
    const sent = camp ? await prisma.emailJob.findMany({ where: { campaignId: camp.id, status: EmailJobStatus.SENT }, select: { toEmail: true } }) : [];
    ofCampaign = camp ? { createdAt: { gte: camp.createdAt }, email: { in: [...new Set(sent.flatMap((r) => [r.toEmail, r.toEmail.toLowerCase()]))] } } : { id: 'none' };
  }
  // view=unsubscribed (people who opted out) and view=bounced-blocked (addresses that bounced) are the dashboard's two
  // tiles, built by lib/metrics/unsubscribes.ts; no view lists everything that is blocked.
  const kind = c.view === 'unsubscribed' ? 'unsubscribed' : c.view === 'bounced-blocked' ? 'bounced-blocked' : 'all';
  const where: Prisma.EmailSuppressionWhereInput = {
    ...suppressionWhere(c.scope, { from: range.gte, to: range.lt }, kind),
    // "Bounced" is counted the way the campaign page counts it: a bounce notice tied to a campaign.
    ...(c.view === 'bounced' ? { source: 'BOUNCE', campaignId: c.campaignId ?? { not: null } } : c.view === 'unsubscribed' ? ofCampaign : c.view === 'bounced-blocked' ? {} : c.campaignId ? { campaignId: c.campaignId } : {}),
    ...(c.q ? { OR: [{ email: ci(c.q) }, { remark: ci(c.q) }, { detail: ci(c.q) }] } : {}),
  };
  const [total, list] = await Promise.all([
    prisma.emailSuppression.count({ where }),
    prisma.emailSuppression.findMany({
      where, orderBy: [{ createdAt: 'desc' }, { id: 'asc' }], skip: c.skip, take: c.take,
      select: { id: true, email: true, reason: true, source: true, category: true, remark: true, detail: true, statusCode: true, recruiterBlastId: true, createdAt: true, campaign: { select: { id: true, name: true } }, addedBy: { select: { name: true, email: true } }, workspace: { select: { name: true } } },
    }),
  ]);
  const blasts = await blastNames(list.map((s) => s.recruiterBlastId));
  const rows: DrillRow[] = list.map((s) => ({
    id: s.id,
    title: s.email,
    subtitle: s.remark || nice(s.category) || nice(s.reason) || undefined,
    badge: { text: nice(s.reason) ?? s.reason, tone: s.reason === 'UNSUBSCRIBED' ? 'neutral' : 'bad' },
    at: ist(s.createdAt) ?? undefined,
    href: '/suppressions',
    fields: compact([
      f('Address', s.email),
      f('Why', nice(s.reason)),
      f('How it was added', nice(s.source)),
      f('Category', nice(s.category)),
      f('Plain-English reason', s.remark, { long: true }),
      f("Server's words", s.detail, { long: true }),
      f('Status code', s.statusCode),
      f('Campaign', s.campaign?.name, { href: s.campaign ? `/campaigns/${s.campaign.id}` : undefined }),
      f('Recruiter Bulk Send', s.recruiterBlastId ? blasts.get(s.recruiterBlastId) ?? 'Deleted send' : null, { href: s.recruiterBlastId ? `/recruiter-send/${s.recruiterBlastId}` : undefined }),
      f('Added by', personOf(s.addedBy)),
      f('Workspace', s.workspace.name),
      f('Added', ist(s.createdAt)),
    ]),
  }));
  const heading =
    kind === 'unsubscribed'
      ? { title: 'People who unsubscribed', description: `People who opted out of future emails (one row per address and workspace) — ${windowText(c)}. Bounced addresses are counted separately.` }
      : kind === 'bounced-blocked'
        ? { title: 'Bounced addresses blocked', description: `Addresses that bounced and will not be emailed again (one row per address, shared by the whole organization) — ${windowText(c)}.` }
        : { title: 'Unsubscribes and blocked addresses', description: `Addresses that will no longer be emailed (unsubscribed, bounced, complaints or added by hand) — ${windowText(c)}.` };
  return { ...heading, total, rows };
}

// ── approvals, campaigns ─────────────────────────────────────────────────────

async function approvals(c: DrillQuery): Promise<Loaded> {
  const range = istRange(c.since, c.until);
  const scope = 'workspaceId' in c.scope ? { workspaceId: c.scope.workspaceId } : { organizationId: c.scope.organizationId };
  const view = c.view ?? 'pending';
  const decidedInWindow: Prisma.CampaignWhereInput = range.gte ? { OR: [{ approvedAt: { gte: range.gte } }, { rejectedAt: { gte: range.gte } }] } : {};
  const where: Prisma.CampaignWhereInput = {
    ...scope,
    ...(view === 'pending' ? { status: 'PENDING_APPROVAL' } : view === 'approved' ? { approvedAt: { not: null }, ...decidedInWindow } : view === 'rejected' ? { rejectedAt: { not: null }, ...decidedInWindow } : { submittedAt: range.gte ? { gte: range.gte } : { not: null } }),
    ...(c.q ? { name: ci(c.q) } : {}),
  };
  const [total, list] = await Promise.all([
    prisma.campaign.count({ where }),
    prisma.campaign.findMany({
      where, orderBy: [{ submittedAt: { sort: 'desc', nulls: 'last' } }, { id: 'asc' }], skip: c.skip, take: c.take,
      select: { id: true, name: true, status: true, submittedAt: true, approvedAt: true, rejectedAt: true, approvalRemarks: true, rejectionReason: true, reviewedById: true, approvedById: true, createdBy: { select: { name: true, email: true } }, workspace: { select: { name: true } }, _count: { select: { campaignRecords: true } } },
    }),
  ]);
  const reviewers = await nameMap(list.flatMap((l) => [l.reviewedById, l.approvedById]));
  const rows: DrillRow[] = list.map((l) => ({
    id: l.id,
    title: l.name,
    subtitle: `${personOf(l.createdBy)} · ${l.workspace.name}`,
    badge: l.rejectedAt && !l.approvedAt ? { text: 'Rejected', tone: 'bad' } : l.approvedAt ? { text: 'Approved', tone: 'good' } : { text: 'Waiting for approval', tone: 'warn' },
    at: ist(l.submittedAt) ?? undefined,
    href: `/campaigns/${l.id}`,
    fields: compact([
      f('Campaign', l.name, { href: `/campaigns/${l.id}` }),
      f('Asked by', personOf(l.createdBy)),
      f('Workspace', l.workspace.name),
      f('Recipients', l._count.campaignRecords),
      f('Submitted', ist(l.submittedAt)),
      f('Approved', ist(l.approvedAt)),
      f('Rejected', ist(l.rejectedAt)),
      f('Decided by', reviewers.get(l.reviewedById ?? l.approvedById ?? '')),
      f('Waited', l.submittedAt && (l.approvedAt ?? l.rejectedAt) ? `${Math.round(((l.approvedAt ?? l.rejectedAt)!.getTime() - l.submittedAt.getTime()) / 360_000) / 10} h` : null),
      f('Reviewer remarks', l.approvalRemarks, { long: true }),
      f('Rejection reason', l.rejectionReason, { long: true }),
      f('Campaign status', nice(l.status)),
    ]),
  }));
  return { title: view === 'pending' ? 'Campaigns waiting for approval' : view === 'approved' ? 'Approved campaigns' : view === 'rejected' ? 'Rejected campaigns' : 'Campaigns sent for approval', description: view === 'pending' ? 'Campaigns waiting for an admin to approve them right now.' : `Campaigns that were ${view} — ${windowText(c)}.`, total, rows };
}

async function campaigns(c: DrillQuery): Promise<Loaded> {
  const range = istRange(c.since, c.until);
  const where: Prisma.CampaignWhereInput = { ...campaignWhere(c), ...(range.gte || range.lt ? { createdAt: range } : {}), ...(c.q ? { name: ci(c.q) } : {}) };
  const [total, list] = await Promise.all([
    prisma.campaign.count({ where }),
    prisma.campaign.findMany({
      where, orderBy: [{ createdAt: 'desc' }, { id: 'asc' }], skip: c.skip, take: c.take,
      select: { id: true, name: true, description: true, status: true, createdAt: true, scheduledAt: true, createdBy: { select: { name: true, email: true } }, workspace: { select: { name: true } }, template: { select: { name: true } }, dataset: { select: { name: true } }, _count: { select: { campaignRecords: true, emailJobs: true } } },
    }),
  ]);
  const rows: DrillRow[] = list.map((l) => ({
    id: l.id,
    title: l.name,
    subtitle: `${personOf(l.createdBy)} · ${l.workspace.name}`,
    badge: { text: nice(l.status) ?? l.status, tone: l.status === 'COMPLETED' ? 'good' : l.status === 'PARTIALLY_FAILED' || l.status === 'REJECTED' ? 'bad' : 'neutral' },
    at: ist(l.createdAt) ?? undefined,
    href: `/campaigns/${l.id}`,
    fields: compact([
      f('Campaign', l.name, { href: `/campaigns/${l.id}` }),
      f('Type', isQuickSend(l.description) ? 'Quick Send' : 'Campaign'),
      f('Status', nice(l.status)),
      f('Created by', personOf(l.createdBy)),
      f('Workspace', l.workspace.name),
      f('Template', l.template.name),
      f('Data list', l.dataset.name),
      f('Recipients', l._count.campaignRecords),
      f('Emails made', l._count.emailJobs),
      f('Created', ist(l.createdAt)),
      f('Scheduled for', ist(l.scheduledAt)),
      f('Description', isQuickSend(l.description) ? null : l.description, { long: true }),
    ]),
  }));
  return { title: 'Campaigns', description: `Campaigns and Quick Sends${range.gte || range.lt ? ` created ${windowText(c)}` : ''}.`, total, rows };
}

// ── people, workspaces, contacts, data, AI, audit (Super Admin / org) ────────

async function users(c: DrillQuery): Promise<Loaded> {
  const orgId = requireOrg(c);
  const range = istRange(c.since, c.until);
  const where: Prisma.UserWhereInput = {
    organizationId: orgId,
    // Active = the Organization tile's own rule (lib/analytics/activeUsers.ts: a request or a sign-in since), ANDed with the search.
    AND: [
      ...(c.view === 'active' ? [activeUsersWhere(range.gte ?? new Date(Date.now() - 30 * 86_400_000))] : []),
      ...(c.q ? [{ OR: [{ name: ci(c.q) }, { email: ci(c.q) }] }] : []),
    ],
  };
  const [total, list] = await Promise.all([
    prisma.user.count({ where }),
    prisma.user.findMany({
      where, orderBy: [{ lastLoginAt: { sort: 'desc', nulls: 'last' } }, { id: 'asc' }], skip: c.skip, take: c.take,
      select: { id: true, name: true, email: true, role: true, status: true, lastLoginAt: true, lastSeenAt: true, createdAt: true, ownedWorkspaces: { select: { name: true } }, emailProviderAccounts: { select: { emailAddress: true, status: true } } },
    }),
  ]);
  const rows: DrillRow[] = list.map((u) => ({
    id: u.id,
    title: u.name || u.email,
    subtitle: u.email,
    badge: { text: nice(u.status) ?? u.status, tone: u.status === 'ACTIVE' ? 'good' : 'bad' },
    at: u.lastSeenAt ? `Last seen ${ist(u.lastSeenAt)}` : u.lastLoginAt ? `Last sign-in ${ist(u.lastLoginAt)}` : 'Never signed in',
    href: '/admin/users',
    fields: compact([
      f('Name', u.name),
      f('Email', u.email),
      f('Role', nice(u.role)),
      f('Status', nice(u.status)),
      f('Workspace', u.ownedWorkspaces.map((w) => w.name).join(', ')),
      f('Connected mailboxes', u.emailProviderAccounts.map((a) => `${a.emailAddress} (${nice(a.status)})`).join('\n'), { long: true }),
      f('Last seen (last request)', ist(u.lastSeenAt) ?? 'Not seen since this was tracked'),
      f('Last sign-in', ist(u.lastLoginAt) ?? 'Never'),
      f('Joined', ist(u.createdAt)),
    ]),
  }));
  return { title: c.view === 'active' ? 'Active users' : 'Users', description: c.view === 'active' ? `People who made a request or signed in ${windowText(c)}.` : 'Everyone in the organization.', total, rows };
}

async function workspaces(c: DrillQuery): Promise<Loaded> {
  const orgId = requireOrg(c);
  const where: Prisma.WorkspaceWhereInput = { organizationId: orgId, ...(c.q ? { OR: [{ name: ci(c.q) }, { owner: { name: ci(c.q) } }, { owner: { email: ci(c.q) } }] } : {}) };
  const [total, list] = await Promise.all([
    prisma.workspace.count({ where }),
    prisma.workspace.findMany({
      where, orderBy: [{ name: 'asc' }, { id: 'asc' }], skip: c.skip, take: c.take,
      select: { id: true, name: true, disabled: true, createdAt: true, owner: { select: { name: true, email: true } }, _count: { select: { members: true, contacts: true, datasets: true, campaigns: true, conversations: true } } },
    }),
  ]);
  const rows: DrillRow[] = list.map((w) => ({
    id: w.id,
    title: w.name,
    subtitle: personOf(w.owner) ?? undefined,
    badge: w.disabled ? { text: 'Disabled', tone: 'bad' } : { text: 'Active', tone: 'good' },
    at: ist(w.createdAt) ?? undefined,
    href: '/admin/workspaces',
    fields: compact([f('Workspace', w.name), f('Owner', personOf(w.owner)), f('Members', w._count.members), f('Contacts', w._count.contacts), f('Data lists', w._count.datasets), f('Campaigns', w._count.campaigns), f('Conversations', w._count.conversations), f('Created', ist(w.createdAt))]),
  }));
  return { title: 'Workspaces', description: 'Every workspace in the organization.', total, rows };
}

async function contacts(c: DrillQuery): Promise<Loaded> {
  const range = istRange(c.since, c.until);
  const where: Prisma.ContactWhereInput = {
    ...('workspaceId' in c.scope ? { workspaceId: c.scope.workspaceId } : { organizationId: c.scope.organizationId }),
    ...(range.gte || range.lt ? { createdAt: range } : {}),
    ...(c.q ? { OR: [{ name: ci(c.q) }, { primaryEmail: ci(c.q) }, { phone: ci(c.q) }] } : {}),
  };
  const [total, list] = await Promise.all([
    prisma.contact.count({ where }),
    prisma.contact.findMany({
      where, orderBy: [{ createdAt: 'desc' }, { id: 'asc' }], skip: c.skip, take: c.take,
      select: { id: true, name: true, primaryEmail: true, phone: true, doNotContactUntil: true, coolOffNote: true, createdAt: true, workspace: { select: { name: true } }, _count: { select: { conversations: true } } },
    }),
  ]);
  const rows: DrillRow[] = list.map((x) => ({
    id: x.id,
    title: x.name || x.primaryEmail,
    subtitle: x.name ? x.primaryEmail : undefined,
    badge: x.doNotContactUntil && x.doNotContactUntil > new Date() ? { text: 'Cool-off', tone: 'warn' } : undefined,
    at: ist(x.createdAt) ?? undefined,
    href: `/contacts/${x.id}`,
    fields: compact([f('Name', x.name), f('Email', x.primaryEmail), f('Phone', x.phone), f('Workspace', x.workspace.name), f('Conversations', x._count.conversations), f('Do not contact until', ist(x.doNotContactUntil)), f('Cool-off note', x.coolOffNote, { long: true }), f('Added', ist(x.createdAt))]),
  }));
  return { title: 'Contacts', description: 'Everyone MailFlow has emailed or heard from.', total, rows };
}

async function datasets(c: DrillQuery): Promise<Loaded> {
  const where: Prisma.DatasetWhereInput = { ...('workspaceId' in c.scope ? { workspaceId: c.scope.workspaceId } : { workspace: { organizationId: c.scope.organizationId } }), ...(c.q ? { name: ci(c.q) } : {}) };
  const [total, list] = await Promise.all([
    prisma.dataset.count({ where }),
    prisma.dataset.findMany({
      where, orderBy: [{ createdAt: 'desc' }, { id: 'asc' }], skip: c.skip, take: c.take,
      select: { id: true, name: true, description: true, createdAt: true, updatedAt: true, workspace: { select: { name: true } }, owner: { select: { name: true, email: true } }, _count: { select: { records: true, campaigns: true } } },
    }),
  ]);
  const rows: DrillRow[] = list.map((d) => ({
    id: d.id,
    title: d.name,
    subtitle: `${d._count.records.toLocaleString('en-IN')} rows · ${d.workspace.name}`,
    at: ist(d.createdAt) ?? undefined,
    href: `/data/${d.id}`,
    fields: compact([f('Data list', d.name), f('Description', d.description, { long: true }), f('Rows', d._count.records), f('Campaigns using it', d._count.campaigns), f('Owner', personOf(d.owner)), f('Workspace', d.workspace.name), f('Created', ist(d.createdAt)), f('Updated', ist(d.updatedAt))]),
  }));
  return { title: 'Data lists', description: 'Imported lists of people.', total, rows };
}

async function aiCalls(c: DrillQuery): Promise<Loaded> {
  const range = istRange(c.since, c.until);
  const where: Prisma.AiUsageWhereInput = { ...('workspaceId' in c.scope ? { workspaceId: c.scope.workspaceId } : { organizationId: c.scope.organizationId }), ...(range.gte || range.lt ? { createdAt: range } : {}), ...(c.q ? { OR: [{ feature: ci(c.q) }, { user: { name: ci(c.q) } }] } : {}) };
  const [total, list] = await Promise.all([
    prisma.aiUsage.count({ where }),
    prisma.aiUsage.findMany({ where, orderBy: [{ createdAt: 'desc' }, { id: 'asc' }], skip: c.skip, take: c.take, select: { id: true, feature: true, success: true, tokensUsed: true, latencyMs: true, errorReason: true, createdAt: true, user: { select: { name: true, email: true } }, workspace: { select: { name: true } } } }),
  ]);
  const rows: DrillRow[] = list.map((a) => ({
    id: a.id,
    title: nice(a.feature) ?? a.feature,
    subtitle: personOf(a.user) ?? undefined,
    badge: a.success ? { text: 'Worked', tone: 'good' } : { text: 'Failed', tone: 'bad' },
    at: ist(a.createdAt) ?? undefined,
    fields: compact([f('Feature', nice(a.feature)), f('Used by', personOf(a.user)), f('Workspace', a.workspace.name), f('Result', a.success ? 'Worked' : 'Failed'), f('Error', a.errorReason, { long: true }), f('Tokens used', a.tokensUsed), f('Took', a.latencyMs ? `${(a.latencyMs / 1000).toFixed(1)} s` : null), f('When', ist(a.createdAt))]),
  }));
  return { title: 'AI calls', description: `Times the AI helpers were used — ${windowText(c)}.`, total, rows };
}

async function auditActions(c: DrillQuery): Promise<Loaded> {
  const orgId = requireOrg(c);
  const range = istRange(c.since, c.until);
  // Same rule as the "Actions" count it opens: automatic housekeeping rows are left out (ADM-18).
  const where: Prisma.AuditLogWhereInput = { organizationId: orgId, action: { notIn: HOUSEKEEPING_ACTIONS }, ...(c.userId ? { actorId: c.userId } : {}), ...(range.gte || range.lt ? { createdAt: range } : {}), ...(c.q ? { OR: [{ action: ci(c.q) }, { targetType: ci(c.q) }] } : {}) };
  const [total, list] = await Promise.all([
    prisma.auditLog.count({ where }),
    prisma.auditLog.findMany({ where, orderBy: [{ createdAt: 'desc' }, { id: 'asc' }], skip: c.skip, take: c.take, select: { id: true, action: true, targetType: true, targetId: true, metadata: true, createdAt: true, actor: { select: { name: true, email: true } } } }),
  ]);
  const rows: DrillRow[] = list.map((a) => {
    const meta = a.metadata ? JSON.stringify(a.metadata, null, 2) : null;
    return {
      id: a.id,
      title: nice(a.action) ?? a.action,
      subtitle: [personOf(a.actor) ?? 'System', a.targetType].filter(Boolean).join(' · '),
      at: ist(a.createdAt) ?? undefined,
      fields: compact([f('Action', nice(a.action)), f('Done by', personOf(a.actor) ?? 'System'), f('On', a.targetType), f('Item id', a.targetId), f('Details', meta && meta.length > 1500 ? `${meta.slice(0, 1500)}…` : meta, { long: true }), f('When', ist(a.createdAt))]),
    };
  });
  return { title: 'Actions', description: `Things people did in MailFlow (the audit log) — ${windowText(c)}.`, total, rows };
}

// ── document signing (Reports) ───────────────────────────────────────────────

async function signing(c: DrillQuery): Promise<Loaded> {
  if (!('workspaceId' in c.scope)) throw new DrillError('Signing reports are per workspace.');
  const range = istRange(c.since, c.until);
  const view = c.view ?? 'all';
  const windowed = !!(range.gte || range.lt);
  const where: Prisma.SigningRequestWhereInput = {
    workspaceId: c.scope.workspaceId,
    ...(windowed ? { sentAt: range } : {}),
    ...signingViewStatusWhere(view, windowed),
    ...(c.q ? { OR: [{ recipientEmail: ci(c.q) }, { recipientName: ci(c.q) }, { title: ci(c.q) }] } : {}),
  };
  const [total, list] = await Promise.all([
    prisma.signingRequest.count({ where }),
    prisma.signingRequest.findMany({
      where, orderBy: [{ sentAt: 'desc' }, { id: 'asc' }], skip: c.skip, take: c.take,
      select: { id: true, title: true, recipientName: true, recipientEmail: true, status: true, sentAt: true, viewedAt: true, signedAt: true, expiresAt: true, voidedAt: true, reminderCount: true, reminderSentAt: true, sentBy: { select: { name: true, email: true } } },
    }),
  ]);
  const rows: DrillRow[] = list.map((s) => ({
    id: s.id,
    title: s.recipientName || s.recipientEmail,
    subtitle: `${s.title} · ${s.recipientEmail}`,
    badge: { text: nice(s.status) ?? s.status, tone: s.status === 'SIGNED' ? 'good' : s.status === 'EXPIRED' || s.status === 'VOIDED' ? 'bad' : 'info' },
    at: ist(s.sentAt) ?? undefined,
    href: `/documents/${s.id}`,
    fields: compact([
      f('Document', s.title), f('Signer', `${s.recipientName} <${s.recipientEmail}>`), f('Status', nice(s.status)), f('Sent by', personOf(s.sentBy)), f('Sent', ist(s.sentAt)), f('Opened by signer', ist(s.viewedAt)), f('Signed', ist(s.signedAt)),
      f('Takes', s.sentAt && s.signedAt && s.signedAt >= s.sentAt ? `${formatTimeToSign(s.signedAt.getTime() - s.sentAt.getTime())} to sign` : null), f('Expires', ist(s.expiresAt)), f('Voided', ist(s.voidedAt)), f('Reminders sent', s.reminderCount || null), f('Last reminder', ist(s.reminderSentAt)),
    ]),
  }));
  return { title: 'Documents', description: `Documents sent for signing — ${windowText(c)}.`, total, rows };
}

// ── "Everything sent" (Super Admin → Organization) ───────────────────────────

const SOURCE_LABEL: Record<LedgerSource, string> = { CAMPAIGN: 'Campaign', QUICK_SEND: 'Quick Send', RECRUITER: 'Recruiter Bulk Send', INBOX_REPLY: 'Inbox reply' };

async function ledger(c: DrillQuery): Promise<Loaded> {
  const orgId = requireOrg(c);
  const filter = parseLedgerFilters(c.params, orgId);
  // `only`: the number clicked counts just the sent (or just the failed) emails, inside whatever status filter is on.
  const only = c.params.get('only');
  if (only === 'sent' || only === 'failed') {
    const want = only === 'sent' ? 'SENT' : 'FAILED';
    if (filter.status !== 'ALL' && filter.status !== want) return { title: 'Emails', description: 'Nothing matches these filters.', total: 0, rows: [] };
    filter.status = want;
  }
  const { total, rows: list } = await ledgerRows(filter, c.skip, c.take, c.q);
  return { title: 'Emails', description: `Every email the organization sent that matches the filters — ${windowText({ ...c, since: filter.from.toISOString(), until: filter.to.toISOString() })}.`, total, rows: await ledgerDrillRows(list, c.withBody) };
}

/** The full rows for ledger entries: who launched it, which mailbox, the recipients, the content. */
async function ledgerDrillRows(list: LedgerRow[], withBody: boolean): Promise<DrillRow[]> {
  const jobIds = list.filter((r) => r.source === 'CAMPAIGN' || r.source === 'QUICK_SEND').map((r) => r.itemId);
  const groupIds = list.filter((r) => r.source === 'RECRUITER').map((r) => r.itemId);
  const blastIds = [...new Set(list.filter((r) => r.source === 'RECRUITER').map((r) => r.refId))];
  const msgIds = list.filter((r) => r.source === 'INBOX_REPLY').map((r) => r.itemId);
  const [names, accounts, spaces, recipients, jobBodies, blastBodies, msgBodies] = await Promise.all([
    nameMap(list.flatMap((r) => [r.launchedBy, r.ownerId])),
    prisma.emailProviderAccount.findMany({ where: { id: { in: [...new Set(list.map((r) => r.accountId).filter((x): x is string => !!x))] } }, select: { id: true, emailAddress: true } }),
    prisma.workspace.findMany({ where: { id: { in: [...new Set(list.map((r) => r.workspaceId).filter((x): x is string => !!x))] } }, select: { id: true, name: true } }),
    groupIds.length ? prisma.recruiterBlastRecipient.findMany({ where: { groupId: { in: groupIds } }, select: { groupId: true, email: true, name: true, status: true, openedAt: true, repliedAt: true }, take: 4000 }) : Promise.resolve([]),
    withBody && jobIds.length ? prisma.emailJob.findMany({ where: { id: { in: jobIds } }, select: { id: true, plainText: true, html: true } }) : Promise.resolve([]),
    withBody && blastIds.length ? prisma.recruiterBlast.findMany({ where: { id: { in: blastIds } }, select: { id: true, plainText: true } }) : Promise.resolve([]),
    withBody && msgIds.length ? prisma.conversationMessage.findMany({ where: { id: { in: msgIds } }, select: { id: true, plainTextBody: true, htmlBody: true } }) : Promise.resolve([]),
  ]);
  const accountById = new Map(accounts.map((a) => [a.id, a.emailAddress]));
  const spaceById = new Map(spaces.map((w) => [w.id, w.name]));
  return list.map((r) => {
    const people = recipients.filter((x) => x.groupId === r.itemId);
    const who = r.source === 'RECRUITER' && people.length ? `${people.length} recruiter${people.length === 1 ? '' : 's'}` : null;
    const href = r.source === 'RECRUITER' ? `/recruiter-send/${r.refId}` : r.source === 'INBOX_REPLY' ? `/inbox/${r.refId}` : `/campaigns/${r.refId}`;
    const body = r.source === 'RECRUITER' ? blastBodies.find((b) => b.id === r.refId) : r.source === 'INBOX_REPLY' ? msgBodies.find((b) => b.id === r.itemId) : jobBodies.find((b) => b.id === r.itemId);
    return {
      id: `${r.source}:${r.itemId}`,
      title: r.source === 'RECRUITER' ? who ?? r.toEmail ?? 'Recruiter message' : r.toEmail ?? '(no recipient)',
      subtitle: `${SOURCE_LABEL[r.source]} · ${r.refName ?? ''}`.trim(),
      badge: r.failed ? { text: 'Failed', tone: 'bad' } : { text: 'Sent', tone: 'good' },
      at: ist(r.at) ?? undefined,
      href,
      fields: compact([
        f('Type', SOURCE_LABEL[r.source]),
        f(r.source === 'INBOX_REPLY' ? 'Conversation' : r.source === 'RECRUITER' ? 'Recruiter send' : 'Campaign', r.refName, { href }),
        f('Subject', r.subject),
        f('Sent to', r.toEmail),
        f('People on this message', r.people),
        f('Recruiters', people.length ? people.slice(0, 40).map((p) => `${p.name ? `${p.name} <${p.email}>` : p.email}${p.repliedAt ? ' — replied' : p.openedAt ? ' — opened' : ''}`).join('\n') + (people.length > 40 ? `\n…and ${people.length - 40} more` : '') : null, { long: true }),
        f('Status', r.failed ? 'Failed' : 'Sent'),
        f(r.failed ? 'Attempted' : 'Sent at', ist(r.at)),
        f('Launched by', r.launchedBy ? names.get(r.launchedBy) : null),
        f('Sent from mailbox', r.accountId ? accountById.get(r.accountId) : null),
        f('Mailbox owner', r.ownerId ? names.get(r.ownerId) : null),
        f("Someone else's mailbox", r.borrowed ? 'Yes' : 'No'),
        f('Workspace', r.workspaceId ? spaceById.get(r.workspaceId) : null),
      ]),
      body: body ? bodyOf('Email content', 'plainText' in body ? body.plainText : 'plainTextBody' in body ? body.plainTextBody : null, 'html' in body ? body.html : 'htmlBody' in body ? body.htmlBody : null) : undefined,
    };
  });
}

async function ledgerReplies(c: DrillQuery): Promise<Loaded> {
  const orgId = requireOrg(c);
  const filter = parseLedgerFilters(c.params, orgId);
  const { total, ids } = await ledgerReplyIds(filter, c.skip, c.take);
  return { title: 'Replies received', description: `Human replies to the organization's emails that match the filters — ${windowText({ ...c, since: filter.from.toISOString(), until: filter.to.toISOString() })}.`, total, rows: await replyRows(ids, c.withBody) };
}

/** "People who opened" on the Organization page: one row per person, with every email they opened. */
async function ledgerOpens(c: DrillQuery): Promise<Loaded> {
  const orgId = requireOrg(c);
  const filter = parseLedgerFilters(c.params, orgId);
  const { total, people } = await ledgerOpenedPeople(filter, c.skip, c.take, c.q);
  const accountIds = [...new Set(people.flatMap((p) => p.opened.map((o) => o.accountId)).filter((x): x is string => !!x))];
  const accounts = accountIds.length ? await prisma.emailProviderAccount.findMany({ where: { id: { in: accountIds } }, select: { id: true, emailAddress: true } }) : [];
  const mailbox = new Map(accounts.map((a) => [a.id, a.emailAddress]));
  const uniq = <T,>(xs: (T | null | undefined)[]) => [...new Set(xs.filter((x): x is T => !!x))];
  const hrefOf = (o: { source: LedgerSource; refId: string }) => (o.source === 'RECRUITER' ? `/recruiter-send/${o.refId}` : `/campaigns/${o.refId}`);
  const rows: DrillRow[] = people.map((p) => {
    const first = p.opened[0];
    const line = (o: OpenedPerson['opened'][number]) =>
      `${ist(o.lastAt) ?? '—'} · ${o.subject ?? '(no subject)'} · ${SOURCE_LABEL[o.source]}${o.refName ? `: ${o.refName}` : ''}${o.accountId && mailbox.get(o.accountId) ? ` · sent from ${mailbox.get(o.accountId)}` : ''}`;
    return {
      id: p.email,
      title: p.name ? `${p.name} <${p.email}>` : p.email,
      subtitle: `${p.emailsOpened} email${p.emailsOpened === 1 ? '' : 's'} opened · ${p.sends} send${p.sends === 1 ? '' : 's'}`,
      badge: { text: 'Opened', tone: 'info' },
      at: ist(p.lastAt) ?? undefined,
      href: first ? hrefOf(first) : undefined,
      fields: compact([
        f('Person', p.name ? `${p.name} <${p.email}>` : p.email),
        f('Emails opened', p.emailsOpened),
        f('Types', p.sources.map((s) => SOURCE_LABEL[s]).join(', ')),
        f('First opened', ist(p.firstAt)),
        f('Latest opened', ist(p.lastAt)),
        f('Campaigns / sends', uniq(p.opened.map((o) => o.refName)).slice(0, 10).join(', '), { long: true }),
        f('Subjects', uniq(p.opened.map((o) => o.subject)).slice(0, 10).join(' | '), { long: true }),
        f('Sent from', uniq(p.opened.map((o) => (o.accountId ? mailbox.get(o.accountId) : null))).slice(0, 8).join(', '), { long: true }),
        f('Emails they opened', p.opened.slice(0, 40).map(line).join('\n') + (p.emailsOpened > 40 ? `\n…and ${p.emailsOpened - 40} more` : ''), { long: true }),
      ]),
    };
  });
  return {
    title: 'People who opened',
    description: `People who opened an email that matches the filters (emails sent ${windowText({ ...c, since: filter.from.toISOString(), until: filter.to.toISOString() })}). Link scanners and preview bots are not counted; Recruiter Bulk Send counts individual copies only, since a BCC message cannot say who opened it.`,
    total,
    rows,
  };
}

async function ledgerSenders(c: DrillQuery): Promise<Loaded> {
  const orgId = requireOrg(c);
  const filter = parseLedgerFilters(c.params, orgId);
  const report = await ledgerReport(filter);
  const q = c.q?.toLowerCase();
  const all = report.byUser.filter((u) => !q || u.name.toLowerCase().includes(q) || u.email.toLowerCase().includes(q));
  const rows: DrillRow[] = all.slice(c.skip, c.skip + c.take).map((u) => ({
    id: u.userId,
    title: u.name,
    subtitle: u.workspace ?? u.email,
    at: u.lastAt ? `Last sent ${ist(new Date(u.lastAt))}` : undefined,
    fields: compact([
      f('Person', `${u.name} <${u.email}>`), f('Workspace', u.workspace), f('Emails sent', u.emails), f('People reached', u.people), f('Campaigns', u.bySource.CAMPAIGN), f('Quick Send', u.bySource.QUICK_SEND), f('Recruiter Bulk Send', u.bySource.RECRUITER), f('Inbox replies', u.bySource.INBOX_REPLY),
      f('From their own mailbox', u.fromOwnMailbox), f("From others' mailboxes", u.fromOthersMailboxes), f('Their mailbox used by others', u.othersUsedTheirMailbox), f('Failed', u.failed), f('Replies received', u.replies), f('Last sent', ist(u.lastAt ? new Date(u.lastAt) : null)),
    ]),
  }));
  return { title: 'People who sent', description: 'Everyone who launched an email in this period (with the same filters).', total: all.length, rows };
}

async function ledgerMailboxes(c: DrillQuery): Promise<Loaded> {
  const orgId = requireOrg(c);
  const filter = parseLedgerFilters(c.params, orgId);
  const report = await ledgerReport(filter);
  const q = c.q?.toLowerCase();
  const all = report.byMailbox.filter((m) => !q || m.emailAddress.toLowerCase().includes(q) || (m.ownerName ?? '').toLowerCase().includes(q));
  const rows: DrillRow[] = all.slice(c.skip, c.skip + c.take).map((m) => ({
    id: m.accountId,
    title: m.emailAddress,
    subtitle: m.ownerName ? `${m.ownerName}'s mailbox` : undefined,
    fields: compact([f('Mailbox', m.emailAddress), f('Owner', m.ownerName), f('Emails sent from it', m.emails), f('People reached', m.people), f('Sent by its owner', m.byOwner), f('Sent by others', m.byOthers), f('Who sent from it', m.senders.map((s) => `${s.name}: ${s.emails}`).join('\n'), { long: true })]),
  }));
  return { title: 'Mailboxes used', description: 'Every mailbox that carried an email in this period (with the same filters).', total: all.length, rows };
}

// ── a mailbox's sends, a Recruiter send's recipients and messages ────────────

/** What a mailbox sent (campaigns, Quick Sends and Recruiter sends), the way the daily-limit numbers count it. */
async function mailboxSends(c: DrillQuery): Promise<Loaded> {
  // Admins see every mailbox of the organization (Mailbox usage); everyone else, the workspace's mailboxes and
  // only the campaign / Quick Send emails (Deliverability lists a workspace's mailboxes for them).
  const id = c.params.get('accountId');
  if (!id || !/^[A-Za-z0-9_-]{1,64}$/.test(id)) throw new DrillError('Pick a mailbox.');
  if (!c.isAdmin && !('workspaceId' in c.scope)) throw new DrillError('That mailbox is not available to you.', 403);
  const account = await prisma.emailProviderAccount.findFirst({
    where: { id, organizationId: c.organizationId, ...(c.isAdmin || !('workspaceId' in c.scope) ? {} : { workspaceId: c.scope.workspaceId }) },
    select: { id: true, emailAddress: true },
  });
  if (!account) throw new DrillError('That mailbox is not available to you.', 403);
  const view = c.view ?? 'all';
  const wanted: LedgerSource[] = view === 'campaign' ? ['CAMPAIGN', 'QUICK_SEND'] : view === 'recruiter' ? ['RECRUITER'] : ['CAMPAIGN', 'QUICK_SEND', 'RECRUITER'];
  const sources = c.isAdmin ? wanted : wanted.filter((s) => s !== 'RECRUITER');
  if (!sources.length) throw new DrillError('Only an Admin can open this.', 403);
  const range = istRange(c.since, c.until);
  const from = range.gte ?? new Date(Date.now() - 24 * 3_600_000);
  const to = range.lt ?? new Date(Date.now() + 60_000);
  const { total, rows: list } = await ledgerRows({ organizationId: c.organizationId, from, to, accountIds: [account.id], sources, status: 'SENT' }, c.skip, c.take, c.q);
  return {
    title: account.emailAddress,
    description: `${view === 'campaign' ? 'Campaign and Quick Send emails' : view === 'recruiter' ? 'Recruiter Bulk Send messages' : 'Campaign, Quick Send and Recruiter Bulk Send emails'} sent from this mailbox — ${range.gte || range.lt ? windowText(c) : 'in the last 24 hours'}.`,
    total,
    rows: await ledgerDrillRows(list, c.withBody),
  };
}

/** "2 times, first 5 Dec, 4:10 pm" from countedOpens(), or "Not opened" (bounced mail and scanner hits do not count). */
const openedText = (o: { count: number; at: Date | null }) => (o.count ? `${o.count} time${o.count === 1 ? '' : 's'}${o.at ? `, first ${ist(o.at)}` : ''}` : 'Not opened');

async function recruiterBlastOf(c: DrillQuery) {
  if (!c.blastId) throw new DrillError('Pick a Recruiter send.');
  const blast = await prisma.recruiterBlast.findFirst({
    where: { id: c.blastId, ...('workspaceId' in c.scope ? { workspaceId: c.scope.workspaceId } : { organizationId: c.scope.organizationId }) },
    select: { id: true, name: true, subject: true, mode: true, plainText: true, rootBlastId: true },
  });
  if (!blast) throw new DrillError('That Recruiter send was not found.', 404);
  return blast;
}

/**
 * The replies behind a Recruiter send's "Replied" number (lib/metrics/recruiter.ts): the conversations where a recruiter wrote back,
 * found by Gmail thread (so a reply from a colleague or an alias is there too), each once, credited to the round before the reply.
 */
async function recruiterReplyConversations(c: DrillQuery, blast: { id: string; name: string; rootBlastId: string | null }): Promise<Loaded> {
  const root = blast.rootBlastId ?? blast.id;
  const found = await prisma.$queryRaw<{ id: string }[]>`
    WITH ${recruiterReplyCte(Prisma.sql`COALESCE(bx."rootBlastId", bx.id) = ${root}`)}
    SELECT rr.id FROM rr WHERE rr.round_id = ${blast.id}`;
  const { total, rows } = await conversationList({ id: { in: found.map((r) => r.id) } }, c);
  const other = found.length ? await prisma.$queryRaw<{ id: string }[]>`
    WITH ${recruiterReplyCte(Prisma.sql`COALESCE(bx."rootBlastId", bx.id) = ${root}`)}
    SELECT rr.id FROM rr WHERE rr.round_id = ${blast.id} AND rr.other_address` : [];
  const fromOther = new Set(other.map((r) => r.id));
  return {
    title: 'Recruiters who replied',
    description: `${blast.name} — recruiters who wrote back, found by Gmail thread: a reply from a colleague or an alias counts, each conversation once, credited to the round before the reply.`,
    total,
    rows: rows.map((r) => (fromOther.has(r.id) ? { ...r, badge: { text: 'From another address', tone: 'info' as Tone } } : r)),
  };
}

/** The recruiters of one Recruiter Bulk Send, with what happened to each. */
async function recruiterRecipients(c: DrillQuery): Promise<Loaded> {
  const blast = await recruiterBlastOf(c);
  const view = c.view ?? 'all';
  const individual = blast.mode === 'INDIVIDUAL';
  // "Opened" is what the tile counts, countedOpens() > 0, not the raw counter (which also holds scanner
  // hits and hits on bounced mail: 3,147 rows behind a tile of 988). Only individual copies have recruiters to count.
  const opened = view === 'opened' ? (individual ? await openedRecipients(blast.id, c.q) : []) : null;
  const openedPage = opened ? opened.slice(c.skip, c.skip + c.take) : null;
  const status: Prisma.RecruiterBlastRecipientWhereInput =
    view === 'sent' ? { status: 'SENT' } : view === 'replied' ? { repliedAt: { not: null } } : view === 'opened' ? { id: { in: openedPage!.map((o) => o.id) } } : view === 'skipped' ? { status: 'SKIPPED' } : view === 'failed' ? { status: 'FAILED' }
    : view === 'bounced' ? { status: 'BOUNCED' } : view === 'problems' ? { status: { in: ['SKIPPED', 'FAILED', 'BOUNCED'] } } : view === 'pending' ? { status: { in: ['PENDING', 'QUEUED'] } } : {};
  // Replied recruiters are the reply conversations found by Gmail thread (package B, REC-05), not the recipient rows.
  if (view === 'replied') return recruiterReplyConversations(c, blast);
  // The Recruiter vocabulary (lib/metrics/recruiter.ts): accepted = delivered so far + bounced.
  const vocabulary: Prisma.RecruiterBlastRecipientWhereInput = view === 'accepted' ? { status: { in: ['SENT', 'BOUNCED'] } } : view === 'delivered' ? { status: 'SENT' } : {};
  const where: Prisma.RecruiterBlastRecipientWhereInput = { blastId: blast.id, ...status, ...vocabulary, ...(c.q && !opened ? { OR: [{ email: ci(c.q) }, { name: ci(c.q) }] } : {}) };
  const [total, found] = await Promise.all([
    opened ? Promise.resolve(opened.length) : prisma.recruiterBlastRecipient.count({ where }),
    prisma.recruiterBlastRecipient.findMany({
      where, ...(opened ? {} : { orderBy: [{ repliedAt: { sort: 'desc', nulls: 'last' } }, { openCount: 'desc' }, { email: 'asc' }], skip: c.skip, take: c.take }),
      select: { id: true, email: true, name: true, status: true, skipReason: true, skipKind: true, sentAt: true, repliedAt: true, openedAt: true, openCount: true, data: true, group: { select: { seq: true, fromEmail: true, sentAt: true, lastOpenedAt: true } } },
    }),
  ]);
  // The opened list keeps the order of the counted list (most readings first).
  const list = openedPage ? openedPage.map((o) => found.find((r) => r.id === o.id)).filter((r): r is (typeof found)[number] => !!r) : found;
  const template = c.withBody ? text(blast.plainText.slice(0, 1500)) : null;
  const rows: DrillRow[] = list.map((r) => {
    const row = r.data && typeof r.data === 'object' && !Array.isArray(r.data) ? Object.entries(r.data as Record<string, unknown>).filter(([, v]) => v !== null && v !== '' && typeof v !== 'object').slice(0, 15).map(([k, v]) => `${k}: ${String(v).slice(0, 120)}`).join('\n') : null;
    return {
      id: r.id,
      title: r.name ? `${r.name} <${r.email}>` : r.email,
      subtitle: blast.name,
      badge: r.repliedAt ? { text: 'Replied', tone: 'good' } : r.status === 'SENT' ? { text: 'Sent', tone: 'neutral' } : r.status === 'FAILED' || r.status === 'BOUNCED' ? { text: nice(r.status) ?? r.status, tone: 'bad' } : r.status === 'SKIPPED' ? { text: 'Skipped', tone: 'warn' } : { text: nice(r.status) ?? r.status, tone: 'info' },
      at: ist(r.repliedAt ?? r.sentAt) ?? undefined,
      href: `/recruiter-send/${blast.id}`,
      fields: compact([
        f('Recruiter', r.name ? `${r.name} <${r.email}>` : r.email),
        f('Status', nice(r.status)),
        f('Skipped / failed because', r.skipReason, { long: true }),
        f('Reason code', nice(r.skipKind)),
        f('Sent', ist(r.sentAt)),
        f('Sent from', r.group?.fromEmail),
        f('Message number', r.group?.seq),
        f('Replied', ist(r.repliedAt)),
        f('Opened', individual ? openedText(recipientOpens(r)) : null),
        f('Recruiter send', blast.name, { href: `/recruiter-send/${blast.id}` }),
        f('Subject', blast.subject),
        f('From your list', row, { long: true }),
      ]),
      body: template ? { label: 'Email (as written; {{fields}} are filled in for each recruiter)', text: template } : undefined,
    };
  });
  const names: Record<string, string> = { all: 'Recruiters', accepted: 'Recruiters accepted by Gmail (delivered so far or bounced)', delivered: 'Recruiters delivered so far (accepted, not bounced)', sent: 'Recruiters who were sent the email', replied: 'Recruiters who replied', opened: 'Recruiters who opened', skipped: 'Skipped recruiters', failed: 'Failed recruiters', bounced: 'Bounced recruiters', problems: 'Skipped, failed or bounced recruiters', pending: 'Recruiters still waiting' };
  return { title: names[view] ?? 'Recruiters', description: `${blast.name} — ${names[view] ?? 'recruiters'}.`, total, rows };
}

/** The Gmail messages of one Recruiter Bulk Send (a Bcc group, or one copy per recruiter). */
async function recruiterMessages(c: DrillQuery): Promise<Loaded> {
  const blast = await recruiterBlastOf(c);
  const where: Prisma.RecruiterBlastGroupWhereInput = { blastId: blast.id, ...(c.view === 'sent' ? { status: 'SENT' } : c.view === 'failed' ? { status: 'FAILED' } : {}) };
  const [total, list] = await Promise.all([
    prisma.recruiterBlastGroup.count({ where }),
    prisma.recruiterBlastGroup.findMany({
      where, orderBy: [{ seq: 'asc' }], skip: c.skip, take: c.take,
      select: { id: true, seq: true, status: true, recipientCount: true, fromEmail: true, error: true, errorCode: true, attempts: true, sentAt: true, openCount: true, firstOpenedAt: true, lastOpenedAt: true, recipients: { select: { email: true, name: true, repliedAt: true, openedAt: true }, take: 60 } },
    }),
  ]);
  const rows: DrillRow[] = (await withGroupOpens(list, blast.mode)).map((g) => ({
    id: g.id,
    title: `Message ${g.seq} · ${g.recipientCount} recruiter${g.recipientCount === 1 ? '' : 's'}`,
    subtitle: g.fromEmail ?? undefined,
    badge: g.status === 'SENT' ? { text: 'Sent', tone: 'good' } : g.status === 'FAILED' ? { text: 'Failed', tone: 'bad' } : { text: nice(g.status) ?? g.status, tone: 'info' },
    at: ist(g.sentAt) ?? undefined,
    href: `/recruiter-send/${blast.id}`,
    fields: compact([
      f('Message number', g.seq), f('Status', nice(g.status)), f('Sent', ist(g.sentAt)), f('Sent from', g.fromEmail),
      f('Recruiters', g.recipients.map((r) => `${r.name ? `${r.name} <${r.email}>` : r.email}${r.repliedAt ? ' — replied' : r.openedAt ? ' — opened' : ''}`).join('\n') + (g.recipientCount > g.recipients.length ? `\n…and ${g.recipientCount - g.recipients.length} more` : ''), { long: true }),
      f('What went wrong', [g.errorCode, g.error].filter(Boolean).join(' — '), { long: true }), f('Attempts', g.attempts || null),
      f('Opens', blast.mode === 'INDIVIDUAL' && g.openCount ? `${g.openCount} (first ${ist(g.firstOpenedAt)}, latest ${ist(g.lastOpenedAt)})` : null),
    ]),
  }));
  return { title: 'Emails sent', description: `${blast.name} — the messages that went out (a Bcc group, or one copy per recruiter).`, total, rows };
}

/**
 * Every recruiter emailed by Recruiter Bulk Sends in the window (the dashboard chart's two Recruiter colours):
 * view=first for ordinary sends, view=follow-up for Recruiter Follow-ups, nothing for both. One row per recruiter,
 * counted the way the chart counts it (recruiters in Gmail messages that went out inside the window).
 */
async function recruiterEmailsSent(c: DrillQuery): Promise<Loaded> {
  if (!c.isAdmin) throw new DrillError('Only an Admin can open this.', 403);
  // 'bounced' and 'delivered' are the Deliverability page's numbers: the same recruiters, cut by what happened to the address afterwards.
  const view = c.view === 'first' || c.view === 'follow-up' || c.view === 'bounced' || c.view === 'delivered' ? c.view : 'all';
  const range = istRange(c.since, c.until);
  const blast: Prisma.RecruiterBlastWhereInput = {
    ...('workspaceId' in c.scope ? { workspaceId: c.scope.workspaceId } : { organizationId: c.scope.organizationId }),
    ...(view === 'first' ? { parentBlastId: null } : view === 'follow-up' ? { parentBlastId: { not: null } } : {}),
  };
  const where: Prisma.RecruiterBlastRecipientWhereInput = {
    // Went out in a Gmail message that was sent; a recruiter whose address later bounced was still emailed (like a bounced campaign email).
    status: view === 'bounced' ? 'BOUNCED' : view === 'delivered' ? 'SENT' : { in: ['SENT', 'BOUNCED'] },
    group: { status: 'SENT', ...(range.gte || range.lt ? { sentAt: range } : {}), blast },
    ...(c.q ? { OR: [{ email: ci(c.q) }, { name: ci(c.q) }, { blast: { name: ci(c.q) } }, { blast: { subject: ci(c.q) } }] } : {}),
  };
  const [total, list] = await Promise.all([
    prisma.recruiterBlastRecipient.count({ where }),
    prisma.recruiterBlastRecipient.findMany({
      where, orderBy: [{ group: { sentAt: 'desc' } }, { id: 'asc' }], skip: c.skip, take: c.take,
      select: {
        id: true, email: true, name: true, status: true, sentAt: true, openCount: true, openedAt: true, repliedAt: true,
        group: { select: { seq: true, fromEmail: true, sentAt: true, lastOpenedAt: true } },
        blast: { select: { id: true, name: true, subject: true, mode: true, round: true, parentBlastId: true, createdById: true, workspaceId: true } },
      },
    }),
  ]);
  const blastIds = [...new Set(list.map((r) => r.blast.id))];
  const [people, workspaces, bodies] = await Promise.all([
    nameMap(list.map((r) => r.blast.createdById)),
    list.length ? prisma.workspace.findMany({ where: { id: { in: [...new Set(list.map((r) => r.blast.workspaceId))] } }, select: { id: true, name: true } }) : Promise.resolve([]),
    c.withBody && blastIds.length ? prisma.recruiterBlast.findMany({ where: { id: { in: blastIds } }, select: { id: true, plainText: true } }) : Promise.resolve([]),
  ]);
  const workspaceName = new Map(workspaces.map((w) => [w.id, w.name]));
  const template = new Map(bodies.map((b) => [b.id, text(b.plainText.slice(0, 1500))]));
  const rows: DrillRow[] = list.map((r) => {
    const followUp = !!r.blast.parentBlastId;
    const t = template.get(r.blast.id);
    return {
      id: r.id,
      title: r.name ? `${r.name} <${r.email}>` : r.email,
      subtitle: `${r.blast.name} · ${r.blast.subject}`,
      badge: r.repliedAt ? { text: 'Replied', tone: 'good' } : r.status === 'BOUNCED' ? { text: 'Bounced', tone: 'bad' } : { text: followUp ? 'Follow-up sent' : 'Sent', tone: followUp ? 'info' : 'neutral' },
      at: ist(r.group?.sentAt) ?? undefined,
      href: `/recruiter-send/${r.blast.id}`,
      fields: compact([
        f('Recruiter', r.name ? `${r.name} <${r.email}>` : r.email),
        f('Status', r.status === 'BOUNCED' ? 'Sent, then bounced' : 'Sent'),
        f('Kind', followUp ? `Follow-up, round ${r.blast.round}` : 'Recruiter Bulk Send'),
        f('Recruiter send', r.blast.name, { href: `/recruiter-send/${r.blast.id}` }),
        f('Subject', r.blast.subject),
        f('Sent', ist(r.group?.sentAt)),
        f('Sent from mailbox', r.group?.fromEmail),
        f('Sent as', r.blast.mode === 'INDIVIDUAL' ? 'An individual copy' : `A Bcc message (number ${r.group?.seq ?? '?'})`),
        f('Opened', r.blast.mode === 'INDIVIDUAL' ? openedText(recipientOpens(r)) : null),
        f('Replied', ist(r.repliedAt)),
        f('Launched by', people.get(r.blast.createdById)),
        f('Workspace', workspaceName.get(r.blast.workspaceId)),
      ]),
      body: t ? { label: 'Email (as written; {{fields}} are filled in for each recruiter)', text: t } : undefined,
    };
  });
  const names: Record<string, string> = { all: 'Recruiters emailed', first: 'Recruiters emailed by Recruiter Bulk Sends', 'follow-up': 'Recruiters emailed by follow-ups', bounced: 'Recruiters whose address bounced', delivered: 'Recruiters delivered so far (not bounced)' };
  return { title: names[view]!, description: `${names[view]} (one row per recruiter) — ${windowText(c)}.`, total, rows };
}

// ── registry ─────────────────────────────────────────────────────────────────

const LOADERS: Record<string, (c: DrillQuery) => Promise<Loaded>> = {
  'emails-sent': (c) => emailJobs(c, 'SENT'),
  'emails-failed': (c) => emailJobs(c, 'FAILED'),
  'emails-pending': (c) => emailJobs(c, 'PENDING'),
  'emails-skipped': (c) => emailJobs(c, 'SKIPPED'),
  'emails-all': (c) => emailJobs(c, 'ALL'),
  replies,
  conversations,
  performance,
  'follow-ups': followUps,
  opens: (c) => trackingEvents(c, 'OPEN'),
  clicks: (c) => trackingEvents(c, 'CLICK'),
  'unique-opens': (c) => uniqueTracking(c, 'OPEN'),
  'unique-clicks': (c) => uniqueTracking(c, 'CLICK'),
  suppressions,
  approvals,
  campaigns,
  users,
  workspaces,
  contacts,
  datasets,
  'ai-calls': aiCalls,
  'audit-actions': auditActions,
  signing,
  ledger,
  'ledger-replies': ledgerReplies,
  'ledger-opens': ledgerOpens,
  'ledger-senders': ledgerSenders,
  'ledger-mailboxes': ledgerMailboxes,
  'mailbox-sends': mailboxSends,
  'recruiter-recipients': recruiterRecipients,
  'recruiter-messages': recruiterMessages,
  'recruiter-emails-sent': recruiterEmailsSent,
  // Home and Deliverability & Health numbers (lib/home/drill.ts); imported lazily so the two files never load each other at start-up.
  'home-cohort': (c) => import('@/lib/home/drill').then((m) => m.homeCohortDrill(c)),
  'home-recruiter': (c) => import('@/lib/home/drill').then((m) => m.homeRecruiterDrill(c)),
  'home-replies': (c) => import('@/lib/home/drill').then((m) => m.homeRepliesDrill(c)),
  // The Outreach report's drill with levels (lib/outreach/drillKinds.ts).
  ...outreachLoaders(DrillError),
};

export const DRILL_KINDS = Object.keys(LOADERS);

export async function loadDrill(c: DrillQuery): Promise<DrillResult> {
  const loader = LOADERS[c.kind];
  if (!loader) throw new DrillError(`Unknown list: ${c.kind}`);
  const out = await loader(c);
  return { kind: c.kind, page: c.page, pageSize: c.take, ...out };
}

/**
 * The list as CSV text (one line per row, every detail as a column; email text left out). Cells that a
 * spreadsheet could run as a formula are neutralised (DASH-14), and when the file holds fewer rows than the
 * list has, the last line says "first N of M" (it used to be cut at 5,000 without a word).
 */
export function drillCsv(res: DrillResult): string {
  const labels: string[] = [];
  for (const r of res.rows) for (const fl of r.fields) if (!labels.includes(fl.label)) labels.push(fl.label);
  const head = ['Item', 'Details', 'Status', 'When', ...labels];
  const esc = (raw: string) => {
    const v = neutraliseFormula(raw);
    return /[",\n\r]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v;
  };
  const lines = [head.map(esc).join(',')];
  for (const r of res.rows) {
    const byLabel = new Map(r.fields.map((x) => [x.label, x.value]));
    lines.push([r.title, r.subtitle ?? '', r.badge?.text ?? '', r.at ?? '', ...labels.map((l) => byLabel.get(l) ?? '')].map((v) => esc(String(v))).join(','));
  }
  const notice = csvCapNotice(res.rows.length, res.total);
  if (notice) lines.push('', esc(notice));
  return lines.join('\r\n');
}
