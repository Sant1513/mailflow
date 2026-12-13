import type { DrillField, DrillQuery, DrillResult, DrillRow, Tone } from '@/lib/analytics/drill';
import type { DrillBreakdown, DrillCrumb, DrillLevels, DrillWhy } from '@/lib/analytics/drillLevels';
import { istRange } from '@/lib/dates/istRange';
import {
  CHANNEL_LABEL, OUTCOME_LABEL, type FunnelCounts, type OutreachChannel, type OutreachFilter, type OutreachOutcome, type OutreachScope,
} from '@/lib/outreach/definitions';
import {
  FACET_PARAM, OUTREACH_DIMENSIONS, OutreachParamError, categoryLabel, facetLabels, outreachBreakdown, outreachRecords, outreachWhy, parseOutreachParams,
  type OutreachDimension, type OutreachRecord,
} from '@/lib/outreach/levels';

/**
 * The drill kind "outreach" (the Outreach report's numbers, every level of doc 05). One kind, every level: which level you
 * are on is decided by the facets in the URL, and the answer comes with the breadcrumb, the breakdown and the "why" around the
 * list. Registered in lib/analytics/drill.ts with one line (`...outreachLoaders(DrillError)`).
 *
 * This file imports only TYPES from drill.ts: drill.ts imports this one, and a value import back would be circular.
 */

type Loaded = Omit<DrillResult, 'kind' | 'page' | 'pageSize'>;

const IST = 'Asia/Kolkata';
const ist = (d: Date | null | undefined): string | null => (d ? d.toLocaleString('en-IN', { dateStyle: 'medium', timeStyle: 'short', timeZone: IST }) : null);
const fmt = (v: number) => v.toLocaleString('en-IN');
const DAY_MS = 86_400_000;

/** drill.ts passes its own DrillError so the route turns our refusals into JSON (a value import of it would be circular). */
type ErrorCtor = new (message: string, status?: number) => Error;

/** Facet order in the breadcrumb (broad to narrow). */
const FACET_ORDER: OutreachDimension[] = ['channel', 'workspace', 'send', 'user', 'mailbox', 'domain', 'day'];

const COLUMNS: { key: keyof FunnelCounts; label: string }[] = [
  { key: 'sent', label: 'Sent' },
  { key: 'delivered', label: 'Delivered' },
  { key: 'bounced', label: 'Bounced' },
  { key: 'opened', label: 'Opened' },
  { key: 'replied', label: 'Replied' },
];

/** Which funnel column an outcome is (the column whose rows add up to the list). */
const FOCUS: Record<OutreachOutcome | 'all', keyof FunnelCounts> = {
  all: 'sent', sent: 'sent', delivered: 'delivered', bounced: 'bounced', opened: 'opened', unopened: 'delivered', replied: 'replied', unsubscribed: 'unsubscribed',
};

/** The facets of a filter as URL parameters. */
export function facetParams(filter: OutreachFilter): Record<string, string> {
  const p: Record<string, string> = {};
  if (filter.channels?.length) p.channel = filter.channels.join(',');
  if (filter.refId) p.ref = filter.refId;
  if (filter.accountId) p.mailbox = filter.accountId;
  if (filter.workspaceId) p.workspace = filter.workspaceId;
  if (filter.userId) p.user = filter.userId;
  if (filter.domain) p.domain = filter.domain;
  if (filter.day) p.day = filter.day;
  return p;
}

function scopeOf(c: DrillQuery, Fail: ErrorCtor): OutreachScope {
  if (!c.isAdmin) throw new Fail('Outreach numbers are for admins.', 403);
  return 'workspaceId' in c.scope ? { organizationId: c.organizationId, workspaceId: c.scope.workspaceId } : { organizationId: c.organizationId };
}

/** The window of the number: the IST days or instants the page sent; the last 30 days when none came (never unbounded). */
function windowOf(c: DrillQuery, now: Date): { from: Date; to: Date } {
  const r = istRange(c.since, c.until);
  const to = r.lt ?? now;
  return { from: r.gte ?? new Date(to.getTime() - 30 * DAY_MS), to };
}

function crumbsOf(filter: OutreachFilter, outcome: OutreachOutcome | 'all', why: string | undefined, labels: Partial<Record<OutreachDimension, string>>): DrillCrumb[] {
  const crumbs: DrillCrumb[] = [{ label: 'Outreach', params: {} }];
  const acc: Record<string, string> = {};
  const fp = facetParams(filter);
  for (const dim of FACET_ORDER) {
    const param = FACET_PARAM[dim];
    if (!fp[param]) continue;
    acc[param] = fp[param]!;
    crumbs.push({ label: labels[dim] ?? fp[param]!, params: { ...acc } });
  }
  if (outcome !== 'all') {
    acc.outcome = outcome;
    crumbs.push({ label: OUTCOME_LABEL[outcome], params: { ...acc } });
  }
  if (why) {
    acc.why = why;
    crumbs.push({ label: categoryLabel(why), params: { ...acc } });
  }
  return crumbs;
}

const TONE: Record<string, Tone> = { bounced: 'bad', replied: 'good', opened: 'info', delivered: 'neutral', unsubscribed: 'warn' };

function rowOf(r: OutreachRecord): DrillRow {
  const state = r.bounced ? 'bounced' : r.replied ? 'replied' : r.opened ? 'opened' : r.unsubscribed ? 'unsubscribed' : 'delivered';
  const f = (label: string, value: string | number | boolean | null | undefined, extra: Partial<DrillField> = {}): DrillField | null =>
    value === null || value === undefined || value === '' ? null : { label, value: String(value), ...extra };
  const href = r.channel === 'RECRUITER' ? `/recruiter-send/${r.refId}` : `/campaigns/${r.refId}`;
  const yn = (b: boolean) => (b ? 'Yes' : 'No');
  const fields = [
    f('Channel', CHANNEL_LABEL[r.channel]),
    f('Send', r.refName, { href }),
    f('Recipient', r.name ? `${r.name} <${r.email}>` : r.email),
    f('Subject', r.subject),
    f('Sent', ist(r.sentAt)),
    f('Sent from mailbox', r.mailbox),
    f('Workspace', r.workspace),
    f('Launched by', r.launchedBy),
    f('Delivered', yn(r.delivered)),
    f('Opened by a person', r.channel === 'RECRUITER' && !r.opened && r.delivered ? 'Not opened (Bcc messages cannot be tracked per recruiter)' : yn(r.opened)),
    f('Replied', yn(r.replied)),
    r.bounced && r.why ? f('Why it bounced', `${categoryLabel(r.why.category)}${r.why.statusCode ? ` (${r.why.statusCode})` : ''}`) : null,
    r.bounced && r.why?.remark ? f('In plain English', r.why.remark) : null,
  ].filter((x): x is DrillField => !!x);
  return {
    id: r.id,
    title: r.name ? `${r.name} <${r.email}>` : r.email,
    subtitle: [CHANNEL_LABEL[r.channel], r.refName].filter(Boolean).join(' · '),
    badge: { text: state === 'delivered' ? 'Delivered' : state[0]!.toUpperCase() + state.slice(1), tone: TONE[state] ?? 'neutral' },
    at: ist(r.sentAt) ?? undefined,
    href,
    fields,
  };
}

const ROW_COUNTS = (r: FunnelCounts): Record<string, number> => ({ sent: r.sent, delivered: r.delivered, bounced: r.bounced, opened: r.opened, replied: r.replied });

async function outreach(c: DrillQuery, Fail: ErrorCtor): Promise<Loaded> {
  const scope = scopeOf(c, Fail);
  const now = new Date();
  const win = windowOf(c, now);
  let parsed: ReturnType<typeof parseOutreachParams>;
  try {
    parsed = parseOutreachParams(c.params);
  } catch (e) {
    if (e instanceof OutreachParamError) throw new Fail(e.message);
    throw e;
  }
  const { filter, outcome, why } = parsed;
  const focus = FOCUS[outcome];
  const fp = facetParams(filter);

  // The default cut is the next level down: by channel until a channel is chosen, then by send, then by mailbox.
  const faceted = (d: OutreachDimension) => !!fp[FACET_PARAM[d]];
  const by: OutreachDimension = parsed.by ?? (!faceted('channel') ? 'channel' : !faceted('send') ? 'send' : !faceted('mailbox') ? 'mailbox' : 'domain');

  const [records, breakdown, whyRes, labels] = await Promise.all([
    outreachRecords(scope, win, filter, { outcome, ...(why ? { why } : {}), ...(c.q ? { q: c.q } : {}), skip: c.skip, take: c.take }),
    outreachBreakdown(scope, win, filter, by, undefined, focus),
    outcome === 'bounced' ? outreachWhy(scope, win, filter) : Promise.resolve(null),
    facetLabels(scope.organizationId, filter),
  ]);

  const base = { ...fp, ...(outcome !== 'all' ? { outcome } : {}) };
  const rows = [...breakdown.rows, ...(breakdown.other ? [breakdown.other] : [])];
  const breakdownOut: DrillBreakdown = {
    by,
    options: OUTREACH_DIMENSIONS.filter((d) => d.value !== 'channel' || !faceted('channel')).map((d) => ({ value: d.value, label: d.label })),
    columns: COLUMNS.map((col) => ({ key: col.key, label: col.label })),
    focus,
    rows: rows.map((r) => ({
      key: r.key,
      label: r.label,
      counts: ROW_COUNTS(r),
      params: r.key === null ? null : { ...base, [FACET_PARAM[by]]: r.key },
    })),
    total: ROW_COUNTS(breakdown.total),
    note: breakdown.other
      ? `Showing the ${fmt(breakdown.rows.length)} biggest of ${fmt(breakdown.groups)}; the other ${fmt(breakdown.other.merged ?? 0)} are added together in “Other”, so the rows still add up to the total.`
      : null,
  };

  let whyOut: DrillWhy | undefined;
  if (whyRes) {
    whyOut = {
      title: 'Why they bounced',
      total: whyRes.total,
      rows: whyRes.rows.map((w) => ({ key: w.key, label: w.label, remark: w.remark, statusCode: w.statusCode, count: w.count, params: { ...base, why: w.key } })),
      note: 'One cause per address, from the bounce notice we recorded. Click a cause to see those recipients.',
    };
  }

  const levels: DrillLevels = { crumbs: crumbsOf(filter, outcome, why, labels), breakdown: breakdownOut, ...(whyOut ? { why: whyOut } : {}) };
  const channelText = filter.channels?.length ? filter.channels.map((ch: OutreachChannel) => CHANNEL_LABEL[ch]).join(' + ') : 'every channel';
  const what = outcome === 'all' ? 'Recipients of emails sent' : `${OUTCOME_LABEL[outcome]} recipients`;
  return {
    title: levels.crumbs.map((x) => x.label).join(' › '),
    description: `${what} — ${channelText}, ${ist(win.from)} to ${ist(win.to)} (India time). One row per recipient: a campaign email has one, a Recruiter send has one per recruiter.`,
    total: records.total,
    rows: records.rows.map(rowOf),
    levels,
  };
}

/** Registered in lib/analytics/drill.ts: `...outreachLoaders(DrillError)`. */
export function outreachLoaders(Fail: ErrorCtor): Record<string, (c: DrillQuery) => Promise<Loaded>> {
  return { outreach: (c) => outreach(c, Fail) };
}
