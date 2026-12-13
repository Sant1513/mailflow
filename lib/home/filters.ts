import { istDayEndExclusive, istDayStart, istYmd } from '@/lib/dates/istRange';

/**
 * The global filter model (DASH-13, VIS-04, INS-23, ADM-23): one period + compare + scope + channel, held in the URL so a view
 * can be shared, survives reload / back, and is carried by the sidebar links to every page that reads it.
 *
 *   ?days=7|30|90            a preset: the last N India-time calendar days, today included (30 when absent)
 *   ?from=YYYY-MM-DD&to=...  a custom range, India-time calendar days, both ends included (beats ?days)
 *   ?compare=off|prev|week   the comparison period: the same length just before ('prev', the default), the same weekdays
 *                            one week earlier ('week'), or none
 *   ?scope=org|ws            Super Admin only: the whole organisation or their own workspace (the page decides the default)
 *   ?channel=all|campaign|quick|recruiter
 *
 * `days`, `from`/`to` and `scope=org` are the keys the old Dashboard already used, so a link works on both.
 * Pure: no database, no clock except the `now` you pass.
 */

export const CHANNELS = ['all', 'campaign', 'quick', 'recruiter'] as const;
export type Channel = (typeof CHANNELS)[number];
export const CHANNEL_LABEL: Record<Channel, string> = { all: 'All channels', campaign: 'Campaigns', quick: 'Quick Send', recruiter: 'Recruiter Bulk Send' };

export const COMPARES = ['off', 'prev', 'week'] as const;
export type Compare = (typeof COMPARES)[number];
export const COMPARE_LABEL: Record<Compare, string> = { off: 'No comparison', prev: 'vs the period before', week: 'vs the same days a week earlier' };

export const PRESET_DAYS = [7, 30, 90] as const;
export const DEFAULT_DAYS = 30;
/** The longest range a URL can ask for. */
export const MAX_RANGE_DAYS = 366;
export const DEFAULT_COMPARE: Compare = 'prev';

/** Every query key the filter bar owns (what the sidebar carries, what a saved view stores). */
export const GLOBAL_FILTER_KEYS = ['days', 'from', 'to', 'compare', 'scope', 'channel'] as const;

/** Pages that read the global filters: the sidebar keeps the filters when you move between them. */
export const FILTERABLE_PATHS = ['/home', '/dashboard', '/deliverability-health', '/deliverability', '/reports', '/performance'];

export interface RawFilters {
  days?: string | string[] | null;
  from?: string | string[] | null;
  to?: string | string[] | null;
  compare?: string | string[] | null;
  scope?: string | string[] | null;
  channel?: string | string[] | null;
}

export interface ResolveOptions {
  now?: Date;
  /** Super Admin outside view-as: may look at the whole organisation. */
  canSeeOrg: boolean;
  /** What a page shows when the URL says nothing about scope (Home: the organisation for a Super Admin). */
  defaultOrg?: boolean;
  defaultCompare?: Compare;
}

export interface ResolvedFilters {
  /** Length of the range in India-time days. */
  days: number;
  /** 7, 30 or 90 when the range is a preset ending today; null for a custom range. */
  preset: (typeof PRESET_DAYS)[number] | null;
  /** First and last India-time day of the range, both included. */
  from: string;
  to: string;
  compare: Compare;
  /** 'org' only ever for a Super Admin. */
  scope: 'org' | 'workspace';
  channel: Channel;
}

export interface TimeWindow {
  /** UTC instants: [from, to). */
  from: Date;
  to: Date;
}

const YMD = /^\d{4}-\d{2}-\d{2}$/;
const first = (v: string | string[] | null | undefined): string | undefined => (Array.isArray(v) ? v[0] : v ?? undefined);

/** True for a real calendar date written YYYY-MM-DD. */
export function isYmd(v: string | undefined | null): v is string {
  if (!v || !YMD.test(v)) return false;
  const d = new Date(`${v}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === v;
}

/** `ymd` moved by `n` calendar days (the India calendar has no daylight saving, so plain day arithmetic is exact). */
export function addDays(ymd: string, n: number): string {
  const d = new Date(`${ymd}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}

/** How many calendar days from `from` to `to`, both included. */
export function daysInclusive(from: string, to: string): number {
  return Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86_400_000) + 1;
}

export function resolveFilters(raw: RawFilters, opts: ResolveOptions): ResolvedFilters {
  const now = opts.now ?? new Date();
  const today = istYmd(now);

  let from: string;
  let to: string;
  let preset: ResolvedFilters['preset'] = null;
  const rawFrom = first(raw.from);
  const rawTo = first(raw.to);
  if (isYmd(rawFrom) || isYmd(rawTo)) {
    // A custom range. One end alone means "that day to today" / "the default span up to that day".
    to = isYmd(rawTo) ? rawTo : today;
    from = isYmd(rawFrom) ? rawFrom : addDays(to, -(DEFAULT_DAYS - 1));
    if (to > today) to = today; // the future has no data
    if (from > to) [from, to] = [to, from];
    if (daysInclusive(from, to) > MAX_RANGE_DAYS) from = addDays(to, -(MAX_RANGE_DAYS - 1));
  } else {
    const n = Number(first(raw.days));
    const days = (PRESET_DAYS as readonly number[]).includes(n) ? n : DEFAULT_DAYS;
    preset = days as ResolvedFilters['preset'];
    to = today;
    from = addDays(today, -(days - 1));
  }

  const compareRaw = first(raw.compare);
  const compare = (COMPARES as readonly string[]).includes(compareRaw ?? '') ? (compareRaw as Compare) : opts.defaultCompare ?? DEFAULT_COMPARE;

  const scopeRaw = first(raw.scope);
  const scope: ResolvedFilters['scope'] = !opts.canSeeOrg ? 'workspace' : scopeRaw === 'org' ? 'org' : scopeRaw === 'ws' ? 'workspace' : opts.defaultOrg ? 'org' : 'workspace';

  const channelRaw = first(raw.channel);
  const channel = (CHANNELS as readonly string[]).includes(channelRaw ?? '') ? (channelRaw as Channel) : 'all';

  return { days: daysInclusive(from, to), preset: preset && to === today ? preset : null, from, to, compare, scope, channel };
}

/** The range as UTC instants, [from, to): India midnight to India midnight. */
export function windowOf(f: Pick<ResolvedFilters, 'from' | 'to'>): TimeWindow {
  return { from: istDayStart(f.from), to: istDayEndExclusive(f.to) };
}

/** The window to compare with, or null when comparison is off. */
export function compareWindowOf(f: Pick<ResolvedFilters, 'from' | 'to' | 'compare'>): TimeWindow | null {
  if (f.compare === 'off') return null;
  const w = windowOf(f);
  const length = w.to.getTime() - w.from.getTime();
  // 'prev': the same length straight before. 'week': the same weekdays, shifted back by whole weeks so it never overlaps.
  const shift = f.compare === 'prev' ? length : Math.ceil(length / (7 * 86_400_000)) * 7 * 86_400_000;
  return { from: new Date(w.from.getTime() - shift), to: new Date(w.to.getTime() - shift) };
}

const DAY_FMT: Intl.DateTimeFormatOptions = { day: 'numeric', month: 'short', timeZone: 'UTC' };
const fmtDay = (ymd: string, withYear: boolean) => new Date(`${ymd}T00:00:00Z`).toLocaleDateString('en-IN', withYear ? { ...DAY_FMT, year: 'numeric' } : DAY_FMT);

/** "15 Nov – 14 Dec 2026 · 30 days · India time", printed under every title so nobody has to guess the window. */
export function describeRange(f: Pick<ResolvedFilters, 'from' | 'to' | 'days'>): string {
  const sameYear = f.from.slice(0, 4) === f.to.slice(0, 4);
  const span = f.from === f.to ? fmtDay(f.to, true) : `${fmtDay(f.from, !sameYear)} – ${fmtDay(f.to, true)}`;
  return `${span} · ${f.days} ${f.days === 1 ? 'day' : 'days'} · India time`;
}

/** The comparison range as text, or null. */
export function describeCompare(f: Pick<ResolvedFilters, 'from' | 'to' | 'compare'>): string | null {
  const w = compareWindowOf(f);
  if (!w) return null;
  const from = istYmd(w.from);
  const to = istYmd(new Date(w.to.getTime() - 1));
  return from === to ? fmtDay(to, true) : `${fmtDay(from, false)} – ${fmtDay(to, true)}`;
}

export interface SerializeOptions {
  canSeeOrg: boolean;
  defaultOrg?: boolean;
  defaultCompare?: Compare;
}

/**
 * The filters as a query string, leaving out whatever the page would assume anyway (so URLs stay short and the defaults can
 * change later without breaking old links). `extra` keys (a tab, a mailbox) are copied through untouched.
 */
export function serializeFilters(f: ResolvedFilters, opts: SerializeOptions, extra?: Record<string, string | undefined>): string {
  const p = new URLSearchParams();
  for (const [k, v] of Object.entries(extra ?? {})) if (v !== undefined && v !== '') p.set(k, v);
  if (f.preset !== null) {
    if (f.preset !== DEFAULT_DAYS) p.set('days', String(f.preset));
  } else {
    p.set('from', f.from);
    p.set('to', f.to);
  }
  if (f.compare !== (opts.defaultCompare ?? DEFAULT_COMPARE)) p.set('compare', f.compare);
  if (opts.canSeeOrg) {
    if (f.scope === 'org' && !opts.defaultOrg) p.set('scope', 'org');
    if (f.scope === 'workspace' && opts.defaultOrg) p.set('scope', 'ws');
  }
  if (f.channel !== 'all') p.set('channel', f.channel);
  return p.toString();
}

/** Just the filter keys of a query string (what the sidebar appends, what a saved view keeps); "" when there are none. */
export function pickGlobalQuery(source: URLSearchParams | { get(name: string): string | null }): string {
  const p = new URLSearchParams();
  for (const k of GLOBAL_FILTER_KEYS) {
    const v = source.get(k);
    if (v) p.set(k, v);
  }
  return p.toString();
}

/** Pages that open on the whole organization for a Super Admin when the address says nothing (the Dashboard opens on their workspace). */
const ORG_BY_DEFAULT = ['/home', '/deliverability-health'];

/**
 * What the sidebar appends when you leave `pathname`: the filter keys of the address, plus, for a Super Admin, the scope you are
 * actually looking at even when the address leaves it out (Home opens on the organization, the Dashboard on the workspace), so the
 * next page shows the same thing. Nothing from a page that does not read the filters.
 */
export function carryQuery(pathname: string | null | undefined, source: URLSearchParams | { get(name: string): string | null }, o: { canSeeOrg: boolean }): string {
  if (!pathname || !FILTERABLE_PATHS.includes(pathname)) return '';
  const p = new URLSearchParams(pickGlobalQuery(source));
  if (o.canSeeOrg && !p.has('scope')) p.set('scope', ORG_BY_DEFAULT.includes(pathname) ? 'org' : 'ws');
  return p.toString();
}

/** Appends the filters to a path, unless the page does not read them or there are none. */
export function withFilterQuery(href: string, query: string): string {
  if (!query) return href;
  const path = href.split('?')[0]!;
  return FILTERABLE_PATHS.includes(path) && !href.includes('?') ? `${href}?${query}` : href;
}

/** A change in percent between two counts, or null when there is nothing to compare with (a zero baseline). */
export function deltaPct(current: number, previous: number | null | undefined, minBaseline = 1): number | null {
  if (previous === null || previous === undefined || previous < minBaseline) return null;
  return Math.round(((current - previous) / previous) * 100);
}

/** The change of a rate in percentage points; null when either side has no sample. */
export function deltaPoints(current: number | null, previous: number | null | undefined): number | null {
  if (current === null || previous === null || previous === undefined) return null;
  return Math.round((current - previous) * 10) / 10;
}
