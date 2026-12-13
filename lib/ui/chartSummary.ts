import { fmtNumber } from '@/lib/format';

/** One measure drawn on a chart, one value per x-axis label (null = no data for that point). */
export type ChartSeries = { name: string; values: (number | null | undefined)[] };

export type SummaryOptions = {
  /** How a value is written; defaults to the en-IN number format. */
  format?: (n: number) => string;
  /** Include the total over all points. Leave off for rates, where a sum means nothing. */
  total?: boolean;
};

/**
 * A short plain-language description of a chart for screen readers (and the print version):
 * for each measure its total (optional), the highest point and the latest point. Everything is
 * computed from the same arrays the chart draws, so the text can never disagree with the chart.
 *
 *   "Sent: total 3,155; highest 410 on 5 Dec; latest 120 on 13 Dec. Opened: ..."
 */
export function summarizeSeries(labels: readonly string[], series: readonly ChartSeries[], opts: SummaryOptions = {}): string {
  const fmt = opts.format ?? ((n: number) => fmtNumber(n));
  if (labels.length === 0 || series.length === 0) return 'No data in this period.';
  const parts: string[] = [];
  for (const s of series) {
    let total = 0;
    let have = 0;
    let hi: { v: number; i: number } | null = null;
    let last: { v: number; i: number } | null = null;
    s.values.forEach((raw, i) => {
      if (typeof raw !== 'number' || !Number.isFinite(raw)) return;
      have += 1;
      total += raw;
      if (!hi || raw > hi.v) hi = { v: raw, i };
      last = { v: raw, i };
    });
    if (have === 0) {
      parts.push(`${s.name}: no data.`);
      continue;
    }
    const bits: string[] = [];
    if (opts.total !== false) bits.push(`total ${fmt(total)}`);
    // `hi` / `last` are assigned inside the callback; read them through a local so TypeScript keeps their type.
    const h = hi as { v: number; i: number } | null;
    const l = last as { v: number; i: number } | null;
    if (h) bits.push(`highest ${fmt(h.v)} on ${labels[h.i] ?? '—'}`);
    if (l) bits.push(`latest ${fmt(l.v)} on ${labels[l.i] ?? '—'}`);
    parts.push(`${s.name}: ${bits.join('; ')}.`);
  }
  return parts.join(' ');
}
