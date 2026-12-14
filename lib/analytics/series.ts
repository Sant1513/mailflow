/**
 * Pure helpers for the §85/§127 charts. No database access here so the
 * bucketing logic is unit-testable and shared by the org and workspace
 * dashboards.
 */

export interface DayPoint {
  /** ISO date, YYYY-MM-DD, in the reporting timezone. */
  day: string;
  value: number;
}

const DEFAULT_TZ = 'Asia/Kolkata';

// Building an Intl.DateTimeFormat is slow (about 70 µs); doing it for every row cost 0.7 s of the dashboard's
// load time at 10,000 rows (audit DASH-18). One formatter per time zone is enough.
const dayFormats = new Map<string, Intl.DateTimeFormat>();

/** YYYY-MM-DD for `date` in `timeZone` (default IST — the org's timezone). */
export function dayKey(date: Date, timeZone = DEFAULT_TZ): string {
  let f = dayFormats.get(timeZone);
  if (!f) {
    // en-CA formats as YYYY-MM-DD, which sorts lexically.
    f = new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' });
    dayFormats.set(timeZone, f);
  }
  return f.format(date);
}

/** The `days` consecutive day keys ending today (inclusive). */
export function dayRange(days: number, now = new Date(), timeZone = DEFAULT_TZ): string[] {
  if (!Number.isInteger(days) || days <= 0) throw new Error('days must be a positive integer');
  const out: string[] = [];
  for (let i = days - 1; i >= 0; i--) {
    out.push(dayKey(new Date(now.getTime() - i * 86_400_000), timeZone));
  }
  return out;
}

/**
 * The instant `days` x 24 h before `now`. No extra day is added here: `dayRange(days)` starts a day
 * after this instant's day, so this window already reaches back past the first bucket's midnight and a
 * time-zone offset cannot chop it (rows from the day before are ignored by `bucketByDay`).
 */
export function windowStart(days: number, now = new Date()): Date {
  return new Date(now.getTime() - days * 86_400_000);
}

/**
 * Counts timestamps per day over a fixed range. Every day in the range is
 * present (zero-filled) so charts never have gaps; timestamps outside the
 * range are ignored rather than creating stray buckets.
 */
export function bucketByDay(
  timestamps: Iterable<Date | null | undefined>,
  days: number,
  now = new Date(),
  timeZone = DEFAULT_TZ
): DayPoint[] {
  const keys = dayRange(days, now, timeZone);
  const counts = new Map<string, number>(keys.map((k) => [k, 0]));
  for (const t of timestamps) {
    if (!t) continue;
    const k = dayKey(t, timeZone);
    if (counts.has(k)) counts.set(k, (counts.get(k) ?? 0) + 1);
  }
  return keys.map((day) => ({ day, value: counts.get(day) ?? 0 }));
}

/** How many days one bar of the dashboard's sending chart covers: a week when the window is long, else a day. */
export const barWidth = (days: number): number => (days > 14 ? 7 : 1);

/** "1 campaign", "12 campaigns" (Indian digit grouping). */
export const plural = (n: number, words: readonly [string, string]): string => `${n.toLocaleString('en-IN')} ${n === 1 ? words[0] : words[1]}`;

export interface DistinctCount {
  /** Different individual people emailed. */
  people: number;
  /** Different campaigns / sends those emails belong to. */
  refs: number;
}

export interface DistinctCounts {
  /** Per bar, keyed by the bar's first day (the `from` of the bar in BarTrend). */
  byBar: Record<string, DistinctCount>;
  /** The whole window, including the partial first day the bars leave out (what the legend count shows). */
  total: DistinctCount;
}

/**
 * Different people and different campaigns behind each bar of the sending chart (and the whole window).
 * A person emailed on three days of one week counts once in that week's bar; a person who got a campaign
 * email and also a Recruiter email counts once in each series. Addresses are compared case-insensitively.
 */
export function distinctByBar(
  rows: Iterable<{ at: Date | null | undefined; person: string; ref: string }>,
  days: number,
  now = new Date(),
  timeZone = DEFAULT_TZ
): DistinctCounts {
  const keys = dayRange(days, now, timeZone);
  const width = barWidth(days);
  const index = new Map(keys.map((k, i) => [k, i]));
  const bars = new Map<string, { people: Set<string>; refs: Set<string> }>();
  const all = { people: new Set<string>(), refs: new Set<string>() };
  for (const r of rows) {
    if (!r.at) continue;
    const person = r.person.trim().toLowerCase();
    all.people.add(person);
    all.refs.add(r.ref);
    const i = index.get(dayKey(r.at, timeZone));
    if (i === undefined) continue;
    const first = keys[i - (i % width)]!;
    let bar = bars.get(first);
    if (!bar) bars.set(first, (bar = { people: new Set(), refs: new Set() }));
    bar.people.add(person);
    bar.refs.add(r.ref);
  }
  const byBar: Record<string, DistinctCount> = {};
  for (const [first, bar] of bars) byBar[first] = { people: bar.people.size, refs: bar.refs.size };
  return { byBar, total: { people: all.people.size, refs: all.refs.size } };
}

export interface FailureRatePoint {
  day: string;
  sent: number;
  failed: number;
  /** 0–100, null when nothing was attempted that day (not 0 — see §117). */
  ratePct: number | null;
}

/** Per-day failure rate = failed / (sent + failed). */
export function failureRateByDay(sent: DayPoint[], failed: DayPoint[]): FailureRatePoint[] {
  const failedByDay = new Map(failed.map((p) => [p.day, p.value]));
  return sent.map((p) => {
    const f = failedByDay.get(p.day) ?? 0;
    const attempted = p.value + f;
    return {
      day: p.day,
      sent: p.value,
      failed: f,
      ratePct: attempted === 0 ? null : Math.round((f / attempted) * 1000) / 10,
    };
  });
}

/** Overall percentage with the same "null when nothing attempted" rule. */
export function overallFailurePct(sent: number, failed: number): number | null {
  const attempted = sent + failed;
  return attempted === 0 ? null : Math.round((failed / attempted) * 1000) / 10;
}
