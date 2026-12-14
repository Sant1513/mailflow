'use client';

import { useId, useMemo, useState } from 'react';
import { ScrollRegion } from '@/components/ui/ScrollRegion';
import { fmtNumber } from '@/lib/format';
import { summarizeSeries, type ChartSeries } from '@/lib/ui/chartSummary';

/**
 * Wraps a chart so that people who cannot see it, or cannot use a mouse, get the same facts
 * (audit VIS-08, G11, DASH-17, INS-34):
 *  - the chart is one image with a name and a written summary (role="img"), so a screen reader
 *    reads "Sent: total 3,155; highest 410 on 5 Dec; ..." instead of a pile of unlabelled shapes,
 *  - a "View as table" button swaps the chart for the numbers behind it (a real table), which is
 *    also where keyboard users find the same drill-down a mouse user gets by clicking a bar
 *    (`rowAction` renders a button per row),
 *  - an optional note says what the chart cannot show on its own ("last bar covers 2 of 7 days").
 * The table and the summary are built from the arrays the chart is drawn from, so they cannot drift.
 */
export function ChartFrame({
  label,
  labels,
  series,
  xLabel = 'Day',
  format,
  total = true,
  note,
  legend,
  rowAction,
  actionHeader = 'Details',
  className = '',
  children,
}: {
  /** What the chart shows, for example "Emails sent per day, last 30 days". */
  label: string;
  /** One text per x-axis point ("5 Dec"), in the order drawn. */
  labels: readonly string[];
  series: readonly ChartSeries[];
  xLabel?: string;
  format?: (n: number) => string;
  /** Add a total row and a total in the summary. Off for rates and percentages. */
  total?: boolean;
  note?: React.ReactNode;
  legend?: React.ReactNode;
  /** A control for point `i` in the table (for example a button that opens the day's drill-down). */
  rowAction?: (index: number) => React.ReactNode;
  actionHeader?: string;
  className?: string;
  children: React.ReactNode;
}) {
  const [asTable, setAsTable] = useState(false);
  const id = useId();
  const fmt = format ?? ((n: number) => fmtNumber(n));
  const summary = useMemo(() => summarizeSeries(labels, series, { format: fmt, total }), [labels, series, fmt, total]);
  const sums = useMemo(
    () => series.map((s) => s.values.reduce<number>((a, v) => (typeof v === 'number' && Number.isFinite(v) ? a + v : a), 0)),
    [series],
  );
  const hasData = labels.length > 0 && series.length > 0;

  return (
    <figure className={`avoid-break m-0 ${className}`}>
      {hasData && (
        <div className="no-print mb-1 flex justify-end">
          <button
            type="button"
            aria-pressed={asTable}
            aria-controls={id}
            onClick={() => setAsTable((v) => !v)}
            className="inline-flex min-h-[24px] items-center rounded px-2 text-xs text-muted-foreground underline-offset-2 hover:text-foreground hover:underline"
          >
            {asTable ? 'View as chart' : 'View as table'}
          </button>
        </div>
      )}
      <div id={id}>
        {asTable && hasData ? (
          <ScrollRegion label={`${label}, as a table`} className="max-h-80 overflow-y-auto">
            <table className="w-full text-sm">
              <caption className="sr-only">{label}</caption>
              <thead>
                <tr className="border-b text-left text-xs text-muted-foreground">
                  <th scope="col" className="px-3 py-1.5 font-medium">{xLabel}</th>
                  {series.map((s) => (
                    <th key={s.name} scope="col" className="px-3 py-1.5 text-right font-medium">{s.name}</th>
                  ))}
                  {rowAction && <th scope="col" className="px-3 py-1.5 font-medium">{actionHeader}</th>}
                </tr>
              </thead>
              <tbody>
                {labels.map((l, i) => (
                  <tr key={`${l}-${i}`} className="border-b last:border-0">
                    <th scope="row" className="px-3 py-1.5 text-left font-normal text-foreground">{l}</th>
                    {series.map((s) => {
                      const v = s.values[i];
                      return (
                        <td key={s.name} className="px-3 py-1.5 text-right tabular-nums">
                          {typeof v === 'number' && Number.isFinite(v) ? fmt(v) : '—'}
                        </td>
                      );
                    })}
                    {rowAction && <td className="px-3 py-1.5">{rowAction(i)}</td>}
                  </tr>
                ))}
              </tbody>
              {total && (
                <tfoot>
                  <tr className="border-t font-medium text-foreground">
                    <th scope="row" className="px-3 py-1.5 text-left">Total</th>
                    {sums.map((t, i) => (
                      <td key={series[i]!.name} className="px-3 py-1.5 text-right tabular-nums">{fmt(t)}</td>
                    ))}
                    {rowAction && <td />}
                  </tr>
                </tfoot>
              )}
            </table>
          </ScrollRegion>
        ) : (
          <div role="img" aria-label={`${label}. ${summary}`}>
            {children}
          </div>
        )}
      </div>
      {legend}
      {note && <p className="mt-1 text-[11px] text-faint">{note}</p>}
    </figure>
  );
}

/** A legend with colour swatches (and optional dash patterns), so a series is never named by colour alone. */
export function ChartLegend({ items, className = '' }: { items: { label: string; color: string; dashed?: boolean }[]; className?: string }) {
  return (
    <ul role="list" className={`mt-2 flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-muted-foreground ${className}`}>
      {items.map((it) => (
        <li key={it.label} className="inline-flex items-center gap-1.5">
          <span
            aria-hidden
            className="inline-block h-2.5 w-2.5 shrink-0 rounded-sm"
            style={it.dashed ? { border: `2px dashed ${it.color}`, background: 'transparent' } : { background: it.color }}
          />
          {it.label}
        </li>
      ))}
    </ul>
  );
}
