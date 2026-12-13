import { Prisma } from '@prisma/client';
import { prisma } from '@/lib/db/client';
import { CATEGORY_LABEL, CATEGORY_REMARK } from '@/lib/email/dsn';
import type { MetricWindow } from '@/lib/metrics/types';
import {
  CHANNEL_LABEL, DAY_EXPR, FUNNEL_AGGREGATES, OUTREACH_CHANNELS, OUTREACH_OUTCOMES, ocFilter, outcomeSql, outreachCohortSql, toFunnel,
  type FunnelCounts, type OutreachChannel, type OutreachFilter, type OutreachOutcome, type OutreachScope,
} from '@/lib/outreach/definitions';

/**
 * The drill levels of the Outreach report (doc 05, L1–L4). All of them read the ONE cohort of definitions.ts, so a row of
 * a breakdown, a count of a "why" summary and the list behind them cannot disagree:
 *
 *   L1  by channel          Campaigns · Quick Send · Recruiter Bulk Send          (dimension `channel`)
 *   L2  by segment          send · mailbox · workspace · person · recipient domain · day   (the other dimensions)
 *   L3  records             one row per recipient, filtered by any combination of the facets
 *   L4  root cause          why the bounced ones bounced (category, status code, plain-English remark)
 *
 * Honest cuts: a breakdown shows its biggest rows and ONE "Other (k)" row for the rest, so the rows always add up to the
 * total of the level above, and says "showing N of M".
 */

export type OutreachDimension = 'channel' | 'send' | 'mailbox' | 'workspace' | 'user' | 'domain' | 'day';
export const OUTREACH_DIMENSIONS: { value: OutreachDimension; label: string }[] = [
  { value: 'channel', label: 'Channel' },
  { value: 'send', label: 'Send' },
  { value: 'mailbox', label: 'Sender mailbox' },
  { value: 'workspace', label: 'Workspace' },
  { value: 'user', label: 'Launched by' },
  { value: 'domain', label: 'Recipient domain' },
  { value: 'day', label: 'Day' },
];

/** The drill URL parameter each dimension filters by. */
export const FACET_PARAM: Record<OutreachDimension, string> = { channel: 'channel', send: 'ref', mailbox: 'mailbox', workspace: 'workspace', user: 'user', domain: 'domain', day: 'day' };

const KEY_SQL: Record<OutreachDimension, Prisma.Sql> = {
  channel: Prisma.sql`oc.channel`,
  send: Prisma.sql`oc.ref_id`,
  mailbox: Prisma.sql`oc.account_id`,
  workspace: Prisma.sql`oc.ws`,
  user: Prisma.sql`oc.launched_by`,
  domain: Prisma.sql`split_part(oc.email, '@', 2)`,
  day: Prisma.sql`${DAY_EXPR}`,
};

const n = (v: unknown): number => Number(v ?? 0);
export const DEFAULT_BREAKDOWN_LIMIT = 12;
const DAY_LIMIT = 400;

export interface BreakdownRow extends FunnelCounts {
  /** The value to filter by; null on the "Other" row. */
  key: string | null;
  label: string;
  /** On the "Other" row: how many rows were merged into it. */
  merged?: number;
}

export interface Breakdown {
  dimension: OutreachDimension;
  rows: BreakdownRow[];
  other: BreakdownRow | null;
  /** How many distinct values the dimension has (rows shown + merged). */
  groups: number;
  total: FunnelCounts;
}

/** Rows of a dimension with their funnel, biggest first (days oldest first), the tail merged into "Other (k)". Adds up to `total`. */
export async function outreachBreakdown(scope: OutreachScope, win: MetricWindow, filter: OutreachFilter, dimension: OutreachDimension, limit = DEFAULT_BREAKDOWN_LIMIT, rank: keyof FunnelCounts = 'sent'): Promise<Breakdown> {
  const cap = dimension === 'day' ? DAY_LIMIT : Math.max(1, Math.min(100, limit));
  const key = KEY_SQL[dimension];
  const rows = await prisma.$queryRaw<Record<string, unknown>[]>`
    ${outreachCohortSql(scope, win, filter)},
    grp AS (SELECT COALESCE(${key}, '') AS k, ${FUNNEL_AGGREGATES} FROM oc WHERE ${ocFilter(filter)} GROUP BY 1),
    ranked AS (SELECT grp.*, row_number() OVER (ORDER BY ${Prisma.raw(`grp."${rank}"`)} DESC, grp.sent DESC, grp.k) AS rn FROM grp)
    SELECT CASE WHEN rn <= ${cap} THEN k END AS k, count(*)::int AS merged,
           sum(sent)::int AS sent, sum(delivered)::int AS delivered, sum(bounced)::int AS bounced, sum(opened)::int AS opened, sum(replied)::int AS replied, sum(unsubscribed)::int AS unsubscribed
    FROM ranked GROUP BY 1`;
  const shown = rows.filter((r) => r.k !== null);
  const otherRow = rows.find((r) => r.k === null);
  const labels = await labelsFor(dimension, shown.map((r) => String(r.k)));
  const out: BreakdownRow[] = shown.map((r) => ({ key: String(r.k), label: labels.get(String(r.k)) ?? (String(r.k) || '(none)'), ...toFunnel(r) }));
  if (dimension === 'day') out.sort((a, b) => (a.key ?? '').localeCompare(b.key ?? ''));
  else out.sort((a, b) => b[rank] - a[rank] || b.sent - a.sent || (a.label < b.label ? -1 : 1));
  const other: BreakdownRow | null = otherRow ? { key: null, label: `Other (${n(otherRow.merged)} more)`, merged: n(otherRow.merged), ...toFunnel(otherRow) } : null;
  const all = [...out, ...(other ? [other] : [])];
  const total = all.reduce<FunnelCounts>((t, r) => ({ sent: t.sent + r.sent, delivered: t.delivered + r.delivered, bounced: t.bounced + r.bounced, opened: t.opened + r.opened, replied: t.replied + r.replied, unsubscribed: t.unsubscribed + r.unsubscribed }), { sent: 0, delivered: 0, bounced: 0, opened: 0, replied: 0, unsubscribed: 0 });
  return { dimension, rows: out, other, groups: out.length + (other?.merged ?? 0), total };
}

async function labelsFor(dim: OutreachDimension, keys: string[]): Promise<Map<string, string>> {
  const ids = keys.filter(Boolean);
  const out = new Map<string, string>();
  if (dim === 'channel') for (const c of OUTREACH_CHANNELS) out.set(c, CHANNEL_LABEL[c]);
  else if (dim === 'send' && ids.length) {
    const [c, b] = await Promise.all([
      prisma.campaign.findMany({ where: { id: { in: ids } }, select: { id: true, name: true } }),
      prisma.recruiterBlast.findMany({ where: { id: { in: ids } }, select: { id: true, name: true } }),
    ]);
    for (const r of [...c, ...b]) out.set(r.id, r.name);
  } else if (dim === 'mailbox' && ids.length) {
    for (const a of await prisma.emailProviderAccount.findMany({ where: { id: { in: ids } }, select: { id: true, emailAddress: true } })) out.set(a.id, a.emailAddress);
    out.set('', '(no mailbox recorded)');
  } else if (dim === 'workspace' && ids.length) {
    for (const w of await prisma.workspace.findMany({ where: { id: { in: ids } }, select: { id: true, name: true } })) out.set(w.id, w.name);
  } else if (dim === 'user' && ids.length) {
    for (const u of await prisma.user.findMany({ where: { id: { in: ids } }, select: { id: true, name: true, email: true } })) out.set(u.id, u.name ? `${u.name} (${u.email})` : u.email);
  } else if (dim === 'domain') out.set('', '(no address)');
  return out;
}

// ── L4: why they bounced ────────────────────────────────────────────────────────────────────────────────

/** One bounce reason per address: the first BOUNCED suppression of the organisation (bounces are one shared list: lib/suppressions/scope.ts). */
const bounceWhySql = (organizationId: string) => Prisma.sql`
  bw AS (
    SELECT DISTINCT ON (lower(btrim(sp."email"))) lower(btrim(sp."email")) AS email, sp."category", sp."statusCode", sp."remark"
    FROM "EmailSuppression" sp JOIN "Workspace" w ON w."id" = sp."workspaceId"
    WHERE sp."reason" = 'BOUNCED' AND w."organizationId" = ${organizationId}
    ORDER BY lower(btrim(sp."email")), sp."createdAt" ASC
  )`;

export const UNCLASSIFIED = 'UNCLASSIFIED';

export interface WhyRow {
  /** The bounce category (the value to filter by). */
  key: string;
  label: string;
  /** The plain-English sentence for the category. */
  remark: string | null;
  /** The status code most of these carried (e.g. 5.1.1). */
  statusCode: string | null;
  count: number;
}

export const categoryLabel = (key: string): string => (key === UNCLASSIFIED ? 'Reason not recorded' : (CATEGORY_LABEL as Record<string, string>)[key] ?? key);
export const categoryRemark = (key: string): string | null => (key === UNCLASSIFIED ? 'The bounce was recorded without a category (older bounces, or a notice we could not read).' : (CATEGORY_REMARK as Record<string, string>)[key] ?? null);

/** Counts of the bounced recipients by cause; the counts add up to the bounced number of the same filters. */
export async function outreachWhy(scope: OutreachScope, win: MetricWindow, filter: OutreachFilter): Promise<{ rows: WhyRow[]; total: number }> {
  const rows = await prisma.$queryRaw<Record<string, unknown>[]>`
    ${outreachCohortSql(scope, win, filter)}, ${bounceWhySql(scope.organizationId)}
    SELECT COALESCE(bw."category", ${UNCLASSIFIED}) AS k, mode() WITHIN GROUP (ORDER BY bw."statusCode") AS status_code, count(*)::int AS n
    FROM oc LEFT JOIN bw ON bw.email = oc.email
    WHERE oc.bounced AND ${ocFilter(filter)}
    GROUP BY 1 ORDER BY n DESC, k`;
  const out: WhyRow[] = rows.map((r) => ({ key: String(r.k), label: categoryLabel(String(r.k)), remark: categoryRemark(String(r.k)), statusCode: (r.status_code as string | null) ?? null, count: n(r.n) }));
  return { rows: out, total: out.reduce((s, r) => s + r.count, 0) };
}

// ── L3: the records ─────────────────────────────────────────────────────────────────────────────────────

export interface OutreachRecord {
  channel: OutreachChannel;
  id: string;
  refId: string;
  refName: string | null;
  email: string;
  name: string | null;
  subject: string | null;
  sentAt: Date | null;
  mailbox: string | null;
  workspace: string | null;
  launchedBy: string | null;
  delivered: boolean;
  bounced: boolean;
  opened: boolean;
  replied: boolean;
  unsubscribed: boolean;
  /** Only on bounced rows. */
  why: { category: string; statusCode: string | null; remark: string | null } | null;
}

/** One page of the recipients behind a number: the outcome, the facets and the bounce cause narrow the SAME cohort. */
export async function outreachRecords(
  scope: OutreachScope,
  win: MetricWindow,
  filter: OutreachFilter,
  opts: { outcome?: OutreachOutcome | 'all'; why?: string; q?: string; skip: number; take: number },
): Promise<{ total: number; rows: OutreachRecord[] }> {
  const outcome = opts.outcome ?? 'all';
  const needWhy = outcome === 'bounced' || !!opts.why;
  const cohort = outreachCohortSql(scope, win, filter);
  const bw = needWhy ? Prisma.sql`, ${bounceWhySql(scope.organizationId)}` : Prisma.empty;
  const join = needWhy ? Prisma.sql`LEFT JOIN bw ON bw.email = oc.email` : Prisma.empty;
  const conds: Prisma.Sql[] = [ocFilter(filter), outcomeSql(outcome)];
  if (opts.why) conds.push(Prisma.sql`oc.bounced AND COALESCE(bw."category", ${UNCLASSIFIED}) = ${opts.why}`);
  if (opts.q) conds.push(Prisma.sql`oc.email ILIKE ${`%${opts.q.replace(/[%_\\]/g, (c) => `\\${c}`)}%`}`);
  const where = Prisma.join(conds, ' AND ');
  const [count, page] = await Promise.all([
    prisma.$queryRaw<{ n: number }[]>`${cohort}${bw} SELECT count(*)::int AS n FROM oc ${join} WHERE ${where}`,
    prisma.$queryRaw<Record<string, unknown>[]>`${cohort}${bw}
      SELECT oc.*${needWhy ? Prisma.sql`, bw."category" AS why_category, bw."statusCode" AS why_status, bw."remark" AS why_remark` : Prisma.empty}
      FROM oc ${join} WHERE ${where} ORDER BY oc.sent_at DESC NULLS LAST, oc.id LIMIT ${opts.take} OFFSET ${opts.skip}`,
  ]);
  const total = n(count[0]?.n);
  if (!page.length) return { total, rows: [] };

  const jobIds = page.filter((r) => r.channel !== 'RECRUITER').map((r) => String(r.id));
  const recIds = page.filter((r) => r.channel === 'RECRUITER').map((r) => String(r.id));
  const [jobs, recs, accounts, workspaces, users] = await Promise.all([
    jobIds.length ? prisma.emailJob.findMany({ where: { id: { in: jobIds } }, select: { id: true, subject: true, toEmail: true, campaign: { select: { name: true } } } }) : [],
    recIds.length ? prisma.recruiterBlastRecipient.findMany({ where: { id: { in: recIds } }, select: { id: true, name: true, blast: { select: { name: true, subject: true } } } }) : [],
    prisma.emailProviderAccount.findMany({ where: { id: { in: [...new Set(page.map((r) => r.account_id as string | null).filter((x): x is string => !!x))] } }, select: { id: true, emailAddress: true } }),
    prisma.workspace.findMany({ where: { id: { in: [...new Set(page.map((r) => r.ws as string | null).filter((x): x is string => !!x))] } }, select: { id: true, name: true } }),
    prisma.user.findMany({ where: { id: { in: [...new Set(page.map((r) => r.launched_by as string | null).filter((x): x is string => !!x))] } }, select: { id: true, name: true, email: true } }),
  ]);
  const jobBy = new Map(jobs.map((j) => [j.id, j]));
  const recBy = new Map(recs.map((r) => [r.id, r]));
  const accBy = new Map(accounts.map((a) => [a.id, a.emailAddress]));
  const wsBy = new Map(workspaces.map((w) => [w.id, w.name]));
  const userBy = new Map(users.map((u) => [u.id, u.name ? `${u.name} (${u.email})` : u.email]));

  const rows: OutreachRecord[] = page.map((r) => {
    const channel = r.channel as OutreachChannel;
    const job = jobBy.get(String(r.id));
    const rec = recBy.get(String(r.id));
    return {
      channel, id: String(r.id), refId: String(r.ref_id),
      refName: job?.campaign.name ?? rec?.blast.name ?? null,
      email: String(r.email), name: rec?.name ?? null, subject: job?.subject ?? rec?.blast.subject ?? null,
      sentAt: r.sent_at ? new Date(r.sent_at as string) : null,
      mailbox: r.account_id ? accBy.get(String(r.account_id)) ?? null : null,
      workspace: r.ws ? wsBy.get(String(r.ws)) ?? null : null,
      launchedBy: r.launched_by ? userBy.get(String(r.launched_by)) ?? null : null,
      delivered: !!r.delivered, bounced: !!r.bounced, opened: !!r.opened, replied: !!r.replied, unsubscribed: !!r.unsubscribed,
      why: r.bounced ? { category: String(r.why_category ?? UNCLASSIFIED), statusCode: (r.why_status as string | null) ?? null, remark: (r.why_remark as string | null) ?? categoryRemark(String(r.why_category ?? UNCLASSIFIED)) } : null,
    };
  });
  return { total, rows };
}

// ── parsing the drill's URL parameters ──────────────────────────────────────────────────────────────────

const ID = /^[A-Za-z0-9_-]{1,64}$/;
const DAY = /^\d{4}-\d{2}-\d{2}$/;
const DOMAIN = /^[a-z0-9.-]{1,100}$/i;

export class OutreachParamError extends Error {}

/** Facets, outcome, why and dimension from query parameters. Anything malformed is refused, never ignored (a dropped facet would widen the list). */
export function parseOutreachParams(p: URLSearchParams): { filter: OutreachFilter; outcome: OutreachOutcome | 'all'; why?: string; by?: OutreachDimension } {
  const id = (name: string): string | undefined => {
    const v = p.get(name);
    if (!v) return undefined;
    if (!ID.test(v)) throw new OutreachParamError(`Not a valid ${name}.`);
    return v;
  };
  const filter: OutreachFilter = {};
  const channels = (p.get('channel') ?? '').split(',').map((s) => s.trim()).filter(Boolean);
  if (channels.length) {
    if (!channels.every((c): c is OutreachChannel => (OUTREACH_CHANNELS as string[]).includes(c))) throw new OutreachParamError('Not a valid channel.');
    filter.channels = channels as OutreachChannel[];
  }
  const ref = id('ref'); if (ref) filter.refId = ref;
  const mailbox = id('mailbox'); if (mailbox) filter.accountId = mailbox;
  const workspace = id('workspace'); if (workspace) filter.workspaceId = workspace;
  const user = id('user'); if (user) filter.userId = user;
  const domain = p.get('domain');
  if (domain) { if (!DOMAIN.test(domain)) throw new OutreachParamError('Not a valid domain.'); filter.domain = domain.toLowerCase(); }
  const day = p.get('day');
  if (day) { if (!DAY.test(day)) throw new OutreachParamError('Not a valid day.'); filter.day = day; }
  const oc = p.get('outcome') ?? 'all';
  if (oc !== 'all' && !(OUTREACH_OUTCOMES as string[]).includes(oc)) throw new OutreachParamError('Not a valid outcome.');
  const why = p.get('why') || undefined;
  if (why && !/^[A-Z_]{2,30}$/.test(why)) throw new OutreachParamError('Not a valid reason.');
  const by = p.get('by') || undefined;
  if (by && !OUTREACH_DIMENSIONS.some((d) => d.value === by)) throw new OutreachParamError('Not a valid breakdown.');
  return { filter, outcome: oc as OutreachOutcome | 'all', ...(why ? { why } : {}), ...(by ? { by: by as OutreachDimension } : {}) };
}

/** Names for the facets in a breadcrumb. Looked up inside the organisation only, so an id from the URL cannot read someone else's names. */
export async function facetLabels(organizationId: string, filter: OutreachFilter): Promise<Partial<Record<OutreachDimension, string>>> {
  const out: Partial<Record<OutreachDimension, string>> = {};
  const [camp, blast, acc, ws, user] = await Promise.all([
    filter.refId ? prisma.campaign.findFirst({ where: { id: filter.refId, organizationId }, select: { name: true } }) : null,
    filter.refId ? prisma.recruiterBlast.findFirst({ where: { id: filter.refId, organizationId }, select: { name: true } }) : null,
    filter.accountId ? prisma.emailProviderAccount.findFirst({ where: { id: filter.accountId, organizationId }, select: { emailAddress: true } }) : null,
    filter.workspaceId ? prisma.workspace.findFirst({ where: { id: filter.workspaceId, organizationId }, select: { name: true } }) : null,
    filter.userId ? prisma.user.findFirst({ where: { id: filter.userId, organizationId }, select: { name: true, email: true } }) : null,
  ]);
  if (filter.refId) out.send = camp?.name ?? blast?.name ?? 'a send';
  if (filter.accountId) out.mailbox = acc?.emailAddress ?? 'a mailbox';
  if (filter.workspaceId) out.workspace = ws?.name ?? 'a workspace';
  if (filter.userId) out.user = user ? user.name ?? user.email : 'a person';
  if (filter.domain) out.domain = filter.domain;
  if (filter.day) out.day = filter.day;
  if (filter.channels?.length) out.channel = filter.channels.map((c) => CHANNEL_LABEL[c]).join(' + ');
  return out;
}
