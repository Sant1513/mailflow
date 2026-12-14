'use client';

import { useMemo } from 'react';
import { Bar, BarChart, CartesianGrid, Line, LineChart, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts';
import { ChartFrame, ChartLegend } from '@/components/ui/ChartFrame';
import { fmtNumber, fmtWeekdayDay } from '@/lib/format';
import { buildTrendRows, pickTrendKind, trendNote, type TrendSeries } from '@/lib/ui/trend';

export type { TrendSeries } from '@/lib/ui/trend';

/** The colours every trend chart uses; CSS variables resolve inside SVG attributes, so dark mode follows. */
export const TREND_COLORS = {
  primary: 'hsl(var(--primary))',
  info: 'hsl(var(--info))',
  success: 'hsl(var(--success))',
  warning: 'hsl(var(--warning))',
  destructive: 'hsl(var(--destructive))',
  /** Neutral series for plain counts (VIS-26): red, amber and green are kept for good and bad. */
  neutral: 'hsl(var(--muted-foreground))',
  strong: 'hsl(var(--foreground))',
} as const;

const GRID = 'hsl(var(--border))';
const AXIS = 'hsl(var(--muted-foreground))'; // not --faint: axis text must be readable (audit VIS-18, G11)

/**
 * A day-by-day chart with a visible Y axis, labelled days, a tooltip, a swatch legend and the same
 * numbers as a table (audit VIS-17, VIS-18). Several measures are drawn side by side (bars) or as
 * separate lines, never stacked: opened, clicked and failed are parts of "sent", so a stack's height
 * would mean nothing. `days` are YYYY-MM-DD India calendar days.
 */
export function TrendChart({
  label,
  days,
  labels: givenLabels,
  series,
  height = 220,
  kind = 'auto',
  note,
  className = '',
}: {
  /** What the chart shows ("Conversations opened and resolved per day"). Read out by screen readers. */
  label: string;
  days: readonly string[];
  /** Text for each x-axis point when the points are not days ("9 Nov" for a week). Days are labelled automatically. */
  labels?: readonly string[];
  series: readonly TrendSeries[];
  height?: number;
  kind?: 'auto' | 'bars' | 'lines';
  note?: React.ReactNode;
  className?: string;
}) {
  const rows = useMemo(() => buildTrendRows(days, series, givenLabels), [days, series, givenLabels]);
  const labels = useMemo(() => rows.map((r) => r.label), [rows]);
  const shape = pickTrendKind(days.length, kind);
  const auto = useMemo(() => trendNote(days), [days]);
  const frameSeries = useMemo(() => series.map((s) => ({ name: s.name, values: s.values as number[] })), [series]);

  const common = { data: rows, margin: { top: 8, right: 12, left: 0, bottom: 0 } };
  const axisTick = { fill: AXIS, fontSize: 11 };
  const axes = (
    <>
      <CartesianGrid stroke={GRID} vertical={false} />
      <XAxis dataKey="label" tick={axisTick} tickLine={false} axisLine={{ stroke: GRID }} minTickGap={20} />
      <YAxis allowDecimals={false} width={48} tick={axisTick} tickLine={false} axisLine={false} tickFormatter={(v) => fmtNumber(Number(v))} />
      <Tooltip
        cursor={{ fill: 'hsl(var(--muted))', opacity: 0.6 }}
        content={({ active, payload }) => {
          if (!active || !payload?.length) return null;
          const row = payload[0]!.payload as { day: string; label: string };
          return (
            <div className="rounded-lg border bg-card px-3 py-2 text-xs shadow-card">
              <div className="mb-1 font-semibold text-foreground">{givenLabels ? row.label : fmtWeekdayDay(row.day)}</div>
              {series.map((s) => {
                const hit = payload.find((p) => p.dataKey === s.key);
                return (
                  <div key={s.key} className="flex items-center gap-2 text-muted-foreground">
                    <span aria-hidden className="inline-block h-2 w-2 rounded-sm" style={{ background: s.color }} />
                    <span>{s.name}</span>
                    <span className="ml-auto pl-3 font-medium tabular-nums text-foreground">{fmtNumber(Number(hit?.value ?? 0))}</span>
                  </div>
                );
              })}
            </div>
          );
        }}
      />
    </>
  );

  return (
    <ChartFrame
      label={label}
      labels={labels}
      series={frameSeries}
      className={className}
      note={note && auto ? <>{note} {auto}</> : (note ?? auto)}
      legend={<ChartLegend items={series.map((s) => ({ label: s.name, color: s.color, dashed: !!s.dash }))} />}
    >
      <ResponsiveContainer width="100%" height={height}>
        {shape === 'bars' ? (
          <BarChart {...common} barGap={2}>
            {axes}
            {series.map((s) => (
              <Bar key={s.key} dataKey={s.key} name={s.name} fill={s.color} radius={[3, 3, 0, 0]} maxBarSize={28} isAnimationActive={false} />
            ))}
          </BarChart>
        ) : (
          <LineChart {...common}>
            {axes}
            {series.map((s) => (
              <Line
                key={s.key}
                type="monotone"
                dataKey={s.key}
                name={s.name}
                stroke={s.color}
                strokeWidth={2}
                strokeDasharray={s.dash}
                dot={false}
                activeDot={{ r: 4 }}
                isAnimationActive={false}
              />
            ))}
          </LineChart>
        )}
      </ResponsiveContainer>
    </ChartFrame>
  );
}
