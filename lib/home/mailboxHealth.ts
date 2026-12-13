import { prisma } from '@/lib/db/client';
import { utcTimestamp } from '@/lib/db/utcTimestamp';
import type { TimeWindow } from '@/lib/home/filters';
import {
  categoryCohort,
  channelsFor,
  cohortWith,
  mailboxCohort,
  softBounceStats,
  type SendChannel,
  type SoftBounceStats,
} from '@/lib/home/cohort';
import { isReviewerRole, mailboxWhere, type HomeScope } from '@/lib/home/scope';
import {
  adviceFor,
  bounceLevel,
  categoryShare,
  mailboxVerdict,
  ratePct,
  type Advice,
  type BounceLevel,
  type CategoryCounts,
  type Share,
} from '@/lib/home/thresholds';
import type { Channel } from '@/lib/home/filters';

/**
 * Deliverability & Health (INS-13, INS-14, DASH-08): bounce % per mailbox and per channel, the mix of bounce reasons, soft
 * bounces and plain advice. Every figure is a count over the send cohort (lib/home/cohort.ts), so the table, the strip on Home
 * and the drill behind a number are the same rows.
 */

export interface MailboxHealthRow {
  id: string;
  emailAddress: string;
  displayName: string | null;
  status: string;
  workspaceName: string;
  /** The page window. */
  sent: number;
  bounced: number;
  ratePct: number | null;
  level: BounceLevel;
  /** Rolling last 7 days and last 24 hours, whatever the page window is: the early warning. */
  sent7: number;
  bounced7: number;
  rate7Pct: number | null;
  level7: BounceLevel;
  sent24: number;
  bounced24: number;
  byChannel: Record<SendChannel, { sent: number; bounced: number }>;
  categories: CategoryCounts;
  share: Share;
  advice: Advice;
  verdict: { tone: 'good' | 'warn' | 'bad' | 'info'; text: string };
  /** The later of the inbox sync and the reply scan: when replies were last read from this mailbox. */
  lastReadAt: string | null;
  bounceScanAt: string | null;
  bounceScanError: string | null;
}

export interface HealthReport {
  generatedAt: string;
  window: { from: string; to: string };
  channels: SendChannel[];
  rows: MailboxHealthRow[];
  overall: { sent: number; bounced: number; ratePct: number | null; level: BounceLevel; categories: CategoryCounts; share: Share; advice: Advice };
  soft: SoftBounceStats;
}

const LEVEL_ORDER: Record<BounceLevel, number> = { rest: 4, high: 3, watch: 2, ok: 1, none: 0 };
const worst = (a: BounceLevel, b: BounceLevel): BounceLevel => (LEVEL_ORDER[a] >= LEVEL_ORDER[b] ? a : b);

export async function mailboxHealthReport(scope: HomeScope, win: TimeWindow, channel: Channel, now = new Date()): Promise<HealthReport> {
  const channels = channelsFor(channel, scope);
  const [accounts, cohort, cats, soft] = await Promise.all([
    prisma.emailProviderAccount.findMany({
      where: mailboxWhere(scope),
      select: {
        id: true, emailAddress: true, displayName: true, status: true, lastSyncAt: true, replyScanAt: true, bounceScanAt: true, bounceScanError: true,
        workspace: { select: { name: true } },
      },
      orderBy: { emailAddress: 'asc' },
    }),
    mailboxCohort(scope, win, now, channels),
    categoryCohort(scope, win, channels),
    softBounceStats(scope, win, channels),
  ]);
  const by = new Map(cohort.map((c) => [c.accountId ?? '', c]));

  const rows: MailboxHealthRow[] = accounts.map((a) => {
    const c = by.get(a.id);
    const sent = c?.sentA ?? 0;
    const bounced = c?.bouncedA ?? 0;
    const sent7 = c?.sentB ?? 0;
    const bounced7 = c?.bouncedB ?? 0;
    const categories = cats.byAccount[a.id] ?? {};
    const level = bounceLevel(bounced, sent);
    const level7 = bounceLevel(bounced7, sent7);
    const lastRead = Math.max(a.lastSyncAt?.getTime() ?? 0, a.replyScanAt?.getTime() ?? 0);
    return {
      id: a.id,
      emailAddress: a.emailAddress,
      displayName: a.displayName,
      status: a.status,
      workspaceName: a.workspace.name,
      sent,
      bounced,
      ratePct: ratePct(bounced, sent),
      level,
      sent7,
      bounced7,
      rate7Pct: ratePct(bounced7, sent7),
      level7,
      sent24: c?.sent24 ?? 0,
      bounced24: c?.bounced24 ?? 0,
      byChannel: c?.byChannelA ?? { campaign: { sent: 0, bounced: 0 }, quick: { sent: 0, bounced: 0 }, recruiter: { sent: 0, bounced: 0 } },
      categories,
      share: categoryShare(categories),
      advice: adviceFor({ bounced, sent, counts: categories }),
      verdict: mailboxVerdict(worst(level, level7), a.status),
      lastReadAt: lastRead ? new Date(lastRead).toISOString() : null,
      bounceScanAt: a.bounceScanAt?.toISOString() ?? null,
      bounceScanError: a.bounceScanError,
    };
  });

  // Worst first: a broken or resting mailbox before a healthy one, then by volume.
  rows.sort((a, b) => {
    const broken = (r: MailboxHealthRow) => (r.status !== 'CONNECTED' ? 5 : LEVEL_ORDER[worst(r.level, r.level7)]);
    return broken(b) - broken(a) || b.sent - a.sent || a.emailAddress.localeCompare(b.emailAddress);
  });

  // Someone who sees only their own mailboxes gets totals of those mailboxes, so the table adds up to the headline.
  const visible = new Set(accounts.map((a) => a.id));
  const seesAll = isReviewerRole(scope.role);
  const counted = seesAll ? cohort : cohort.filter((c) => c.accountId !== null && visible.has(c.accountId));
  const overallCats: Record<string, number> = {};
  for (const [acc, m] of Object.entries(cats.byAccount)) {
    if (!seesAll && !visible.has(acc)) continue;
    for (const [k, n] of Object.entries(m)) overallCats[k] = (overallCats[k] ?? 0) + n;
  }
  const sent = counted.reduce((a, c) => a + c.sentA, 0);
  const bounced = counted.reduce((a, c) => a + c.bouncedA, 0);
  return {
    generatedAt: now.toISOString(),
    window: { from: win.from.toISOString(), to: win.to.toISOString() },
    channels,
    rows,
    overall: {
      sent,
      bounced,
      ratePct: ratePct(bounced, sent),
      level: bounceLevel(bounced, sent),
      categories: overallCats,
      share: categoryShare(overallCats),
      advice: adviceFor({ bounced, sent, counts: overallCats }),
    },
    soft,
  };
}

// ── The delivery-health strip on Home ───────────────────────────────────────────

export interface StripCell {
  sent: number;
  bounced: number;
  ratePct: number | null;
  level: BounceLevel;
}

export interface DeliveryStrip {
  generatedAt: string;
  /** Rolling windows ending now (labelled as such: they are early warning, not a period report). */
  windows: { key: '24h' | '7d' | '30d'; label: string }[];
  /** Per send channel the rate in each window; `all` is the chosen channels together. */
  channels: { channel: SendChannel | 'all'; label: string; cells: Record<'24h' | '7d' | '30d', StripCell> }[];
  worstMailbox: { id: string; emailAddress: string; ratePct: number; sent: number; bounced: number } | null;
  /** Mailboxes at or above the "rest" level over the last 7 days. */
  mailboxesToRest: number;
  soft7: { notices: number; people: number };
  reputation: { pct: number | null; bounces: number };
}

const cell = (sent: number, bounced: number): StripCell => ({ sent, bounced, ratePct: ratePct(bounced, sent), level: bounceLevel(bounced, sent) });

/** Bounce rate by channel over the last 24 hours, 7 days and 30 days, worst mailbox, soft bounces: one pass over 30 days. */
export async function deliveryStrip(scope: HomeScope, channel: Channel, now = new Date()): Promise<DeliveryStrip> {
  const channels = channelsFor(channel, scope);
  const win: TimeWindow = { from: new Date(now.getTime() - 30 * 86_400_000), to: new Date(now.getTime() + 1) };
  const w7 = utcTimestamp(new Date(now.getTime() - 7 * 86_400_000));
  const w24 = utcTimestamp(new Date(now.getTime() - 86_400_000));
  const [rows, mailboxes, soft, cats7] = await Promise.all([
    channels.length
      ? prisma.$queryRaw<{ channel: string | null; sent24: bigint | number; b24: bigint | number; sent7: bigint | number; b7: bigint | number; sent30: bigint | number; b30: bigint | number }[]>`
          ${cohortWith(scope, win, channels)}
          SELECT channel,
                 COUNT(*) FILTER (WHERE at >= ${w24}) AS sent24, COUNT(*) FILTER (WHERE at >= ${w24} AND bounced) AS b24,
                 COUNT(*) FILTER (WHERE at >= ${w7}) AS sent7, COUNT(*) FILTER (WHERE at >= ${w7} AND bounced) AS b7,
                 COUNT(*) AS sent30, COUNT(*) FILTER (WHERE bounced) AS b30
          FROM cohort GROUP BY GROUPING SETS ((channel), ())`
      : Promise.resolve([]),
    channels.length ? mailboxCohort(scope, { from: new Date(now.getTime() - 7 * 86_400_000), to: new Date(now.getTime() + 1) }, now, channels) : Promise.resolve([]),
    softBounceStats(scope, { from: new Date(now.getTime() - 7 * 86_400_000), to: new Date(now.getTime() + 1) }, channels),
    categoryCohort(scope, { from: new Date(now.getTime() - 7 * 86_400_000), to: new Date(now.getTime() + 1) }, channels),
  ]);
  const num = (v: unknown) => Number(v ?? 0);
  const out: DeliveryStrip['channels'] = [];
  const toCells = (r: (typeof rows)[number] | undefined): Record<'24h' | '7d' | '30d', StripCell> => ({
    '24h': cell(num(r?.sent24), num(r?.b24)),
    '7d': cell(num(r?.sent7), num(r?.b7)),
    '30d': cell(num(r?.sent30), num(r?.b30)),
  });
  const labels: Record<SendChannel, string> = { campaign: 'Campaigns', quick: 'Quick Send', recruiter: 'Recruiter Bulk Send' };
  for (const ch of channels) out.push({ channel: ch, label: labels[ch], cells: toCells(rows.find((r) => r.channel === ch)) });
  if (channels.length > 1) out.unshift({ channel: 'all', label: 'All channels', cells: toCells(rows.find((r) => r.channel === null)) });

  // The worst mailbox over the last 7 days, among those with enough sends to judge.
  let worstMailbox: DeliveryStrip['worstMailbox'] = null;
  let toRest = 0;
  const names = mailboxes.length ? await prisma.emailProviderAccount.findMany({ where: { id: { in: mailboxes.map((m) => m.accountId).filter((x): x is string => !!x) }, ...mailboxWhere(scope) }, select: { id: true, emailAddress: true } }) : [];
  const nameOf = new Map(names.map((n) => [n.id, n.emailAddress]));
  for (const m of mailboxes) {
    if (!m.accountId || !nameOf.has(m.accountId)) continue;
    const pct = ratePct(m.bouncedB, m.sentB);
    if (pct === null) continue;
    if (bounceLevel(m.bouncedB, m.sentB) === 'rest') toRest += 1;
    if (!worstMailbox || pct > worstMailbox.ratePct) worstMailbox = { id: m.accountId, emailAddress: nameOf.get(m.accountId)!, ratePct: pct, sent: m.sentB, bounced: m.bouncedB };
  }
  const share = categoryShare(cats7.overall);
  return {
    generatedAt: now.toISOString(),
    windows: [
      { key: '24h', label: 'Last 24 hours' },
      { key: '7d', label: 'Last 7 days' },
      { key: '30d', label: 'Last 30 days' },
    ],
    channels: out,
    worstMailbox,
    mailboxesToRest: toRest,
    soft7: { notices: soft.notices, people: soft.people },
    reputation: { pct: share.reputationPct, bounces: share.total },
  };
}

