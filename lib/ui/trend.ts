import { fmtDayMonth, todayIstYmd } from '@/lib/format';

/** One measure on a day-by-day chart. `values` has one number per day, in the same order as `days`. */
export type TrendSeries = {
  key: string;
  name: string;
  /** A CSS colour, normally `hsl(var(--primary))` so the chart follows the light/dark theme. */
  color: string;
  values: readonly number[];
  /** SVG dash pattern, so a line is never told apart by colour alone ("6 3"). */
  dash?: string;
};

export type TrendRow = { day: string; label: string } & Record<string, number | string>;

/** The rows a chart draws, one per x-axis point (a day, or any text `labels` when the points are weeks): `{ day: '2026-12-05', label: '5 Dec', sent: 410, opened: 120 }`. */
export function buildTrendRows(days: readonly string[], series: readonly TrendSeries[], labels?: readonly string[]): TrendRow[] {
  return days.map((day, i) => {
    const row: TrendRow = { day, label: labels?.[i] ?? fmtDayMonth(day) };
    for (const s of series) row[s.key] = s.values[i] ?? 0;
    return row;
  });
}

/**
 * Grouped bars read well for a handful of days; with more days the bars shrink to slivers
 * (audit VIS-11, VIS-22: 90 daily bars of 1-2 px), so a line is used instead.
 */
export function pickTrendKind(points: number, kind: 'auto' | 'bars' | 'lines' = 'auto'): 'bars' | 'lines' {
  if (kind !== 'auto') return kind;
  return points <= 14 ? 'bars' : 'lines';
}

/**
 * A caption for what the picture cannot say by itself: today is not over, so its point is partial
 * (a dip at the right edge is "so far today", not a collapse). Empty when the last day is a past day.
 */
export function trendNote(days: readonly string[], now: Date = new Date()): string | null {
  const last = days[days.length - 1];
  if (!last) return null;
  return last === todayIstYmd(now) ? `${fmtDayMonth(last)} (today) is not over yet, so its point shows what has happened so far.` : null;
}

/** Every YYYY-MM-DD day from the earliest to the latest of `days`, so a quiet day shows as a zero instead of being skipped. */
export function fillDays(days: readonly string[]): string[] {
  if (days.length === 0) return [];
  const sorted = [...days].sort();
  const out: string[] = [];
  const end = Date.parse(`${sorted[sorted.length - 1]}T12:00:00Z`);
  for (let t = Date.parse(`${sorted[0]}T12:00:00Z`); t <= end; t += 86_400_000) out.push(new Date(t).toISOString().slice(0, 10));
  return out;
}
