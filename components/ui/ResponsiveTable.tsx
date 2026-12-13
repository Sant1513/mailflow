import type { ReactNode } from 'react';
import { ScrollRegion } from '@/components/ui/ScrollRegion';

/**
 * A table that stays readable on a phone (audit VIS-05).
 *
 *  - From 640 px up it is an ordinary table in a labelled, focusable scroll region with an edge
 *    fade and a "swipe sideways" hint when it is wider than its box (tablets, narrow windows).
 *  - Below 640 px each row becomes a card: the `title` column(s) as the heading, up to a handful of
 *    `key` columns as label/value pairs that are visible without scrolling, and the `detail`
 *    columns folded under a native "More" toggle.
 *  - Printing always uses the table layout (app/print.css).
 *
 * It holds no state, so a server component can use it; the cell functions run wherever it renders.
 *
 *   <ResponsiveTable label="Campaign performance" rows={rows} rowKey={(r) => r.id} columns={[
 *     { key: 'name',   header: 'Campaign', role: 'title',  cell: (r) => <Link href=...>{r.name}</Link> },
 *     { key: 'sent',   header: 'Sent',     role: 'key',    align: 'right', cell: (r) => fmtNumber(r.sent) },
 *     { key: 'opens',  header: 'Opens',    role: 'key',    align: 'right', cell: ... },
 *     { key: 'when',   header: 'Updated',  role: 'detail', cell: ... },
 *   ]} />
 */
export type RTColumn<T> = {
  key: string;
  header: ReactNode;
  cell: (row: T, index: number) => ReactNode;
  /** `title`: heading of the phone card; `key`: always visible on a phone; `detail` (default): under "More". */
  role?: 'title' | 'key' | 'detail';
  align?: 'left' | 'right';
  /** Plain-text name for the card label when `header` is not a string. */
  label?: string;
  /** Extra classes for the table cell (for example `whitespace-nowrap`). */
  className?: string;
};

export function ResponsiveTable<T>({
  label,
  columns,
  rows,
  rowKey,
  empty,
  caption,
  className = '',
  tableClassName = '',
  footer,
}: {
  /** Names the scroll region and the table (for screen readers). */
  label: string;
  columns: RTColumn<T>[];
  rows: readonly T[];
  rowKey: (row: T, index: number) => string;
  /** Shown instead of the table when there are no rows. */
  empty?: ReactNode;
  caption?: string;
  className?: string;
  tableClassName?: string;
  footer?: ReactNode;
}) {
  if (rows.length === 0 && empty) return <>{empty}</>;
  const titles = columns.filter((c) => c.role === 'title');
  const keys = columns.filter((c) => c.role === 'key');
  const details = columns.filter((c) => !c.role || c.role === 'detail');
  const nameOf = (c: RTColumn<T>) => c.label ?? (typeof c.header === 'string' ? c.header : c.key);

  return (
    <div className={className}>
      {/* Desktop and tablet: a real table. */}
      <div className="rt-table hidden sm:block">
        <ScrollRegion label={label}>
          <table className={`w-full text-sm ${tableClassName}`}>
            <caption className="sr-only">{caption ?? label}</caption>
            <thead>
              <tr className="border-b text-left text-xs text-muted-foreground">
                {columns.map((c) => (
                  <th key={c.key} scope="col" className={`px-3 py-2 font-medium ${c.align === 'right' ? 'text-right' : ''}`}>
                    {c.header}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {rows.map((r, i) => (
                <tr key={rowKey(r, i)} className="border-b last:border-0">
                  {columns.map((c) => (
                    <td key={c.key} className={`px-3 py-2 ${c.align === 'right' ? 'text-right tabular-nums' : ''} ${c.className ?? ''}`}>
                      {c.cell(r, i)}
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </ScrollRegion>
      </div>

      {/* Phone: one card per row. */}
      <ul role="list" aria-label={label} className="rt-cards divide-y divide-border-subtle sm:hidden">
        {rows.map((r, i) => (
          <li key={rowKey(r, i)} className="px-3 py-3">
            {titles.length > 0 && <div className="min-w-0 break-words text-sm font-medium text-foreground">{titles.map((c) => <div key={c.key}>{c.cell(r, i)}</div>)}</div>}
            {keys.length > 0 && (
              <dl className={`mt-2 grid gap-x-3 gap-y-2 ${keys.length >= 3 ? 'grid-cols-3' : keys.length === 2 ? 'grid-cols-2' : 'grid-cols-1'}`}>
                {keys.map((c) => (
                  <div key={c.key} className="min-w-0">
                    <dt className="text-[11px] font-medium text-faint">{c.header}</dt>
                    <dd className="mt-0.5 break-words text-sm tabular-nums text-foreground">{c.cell(r, i)}</dd>
                  </div>
                ))}
              </dl>
            )}
            {details.length > 0 && (
              <details className="group mt-2">
                <summary className="cursor-pointer list-none text-xs text-muted-foreground hover:text-foreground [&::-webkit-details-marker]:hidden">
                  <span className="group-open:hidden">More details</span>
                  <span className="hidden group-open:inline">Fewer details</span>
                </summary>
                <dl className="mt-2 grid grid-cols-2 gap-x-3 gap-y-2">
                  {details.map((c) => (
                    <div key={c.key} className="min-w-0">
                      <dt className="text-[11px] font-medium text-faint">{nameOf(c)}</dt>
                      <dd className="mt-0.5 break-words text-sm text-foreground">{c.cell(r, i)}</dd>
                    </div>
                  ))}
                </dl>
              </details>
            )}
          </li>
        ))}
      </ul>
      {footer}
    </div>
  );
}
