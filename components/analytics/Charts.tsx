'use client';

import {
  Area,
  AreaChart,
  Bar,
  BarChart,
  CartesianGrid,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import type { DayPoint, FailureRatePoint } from '@/lib/analytics/series';
import { ChartFrame, ChartLegend } from '@/components/ui/ChartFrame';
import { fmtDayMonth } from '@/lib/format';

// Chart colours come from the same tokens as the rest of the UI so the
// charts follow the Masai palette without a second colour system.
// CSS variables resolve inside SVG presentation attributes, so the charts
// follow the light/dark theme with no JS colour switching.
const C = {
  primary: 'hsl(var(--primary))',
  info: 'hsl(var(--info))',
  warning: 'hsl(var(--warning))',
  success: 'hsl(var(--success))',
  grid: 'hsl(var(--border))',
  axis: 'hsl(var(--faint))',
  tooltipBg: 'hsl(var(--elevated))',
  tooltipBorder: 'hsl(var(--border))',
  text: 'hsl(var(--foreground))',
};

function shortDay(day: string) {
  // "2026-09-05" -> "5 Sep" (a calendar day, never shifted by the browser's time zone)
  return fmtDayMonth(day);
}

const tooltipStyle = {
  contentStyle: {
    background: C.tooltipBg,
    border: `1px solid ${C.tooltipBorder}`,
    borderRadius: 8,
    fontSize: 12,
    color: C.text,
  },
  labelStyle: { color: C.text, fontWeight: 600 },
  itemStyle: { color: C.text },
};

const axisProps = {
  tick: { fill: C.axis, fontSize: 11 },
  axisLine: { stroke: C.grid },
  tickLine: false as const,
};

function DailyAreaPlain({
  series,
  label,
  color = 'primary',
  height = 220,
}: {
  series: DayPoint[];
  label: string;
  color?: 'primary' | 'info';
  height?: number;
}) {
  const stroke = color === 'info' ? C.info : C.primary;
  const id = `fill-${color}`;
  return (
    <ResponsiveContainer width="100%" height={height}>
      <AreaChart data={series} margin={{ top: 8, right: 8, left: -18, bottom: 0 }}>
        <defs>
          <linearGradient id={id} x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stopColor={stroke} stopOpacity={0.35} />
            <stop offset="100%" stopColor={stroke} stopOpacity={0} />
          </linearGradient>
        </defs>
        <CartesianGrid stroke={C.grid} vertical={false} />
        <XAxis dataKey="day" tickFormatter={shortDay} minTickGap={24} {...axisProps} />
        <YAxis allowDecimals={false} {...axisProps} />
        <Tooltip {...tooltipStyle} labelFormatter={(d) => shortDay(String(d))} formatter={(v) => [v, label]} />
        <Area type="monotone" dataKey="value" name={label} stroke={stroke} strokeWidth={2} fill={`url(#${id})`} />
      </AreaChart>
    </ResponsiveContainer>
  );
}

function FailureRatePlain({ series, height = 220 }: { series: FailureRatePoint[]; height?: number }) {
  return (
    <ResponsiveContainer width="100%" height={height}>
      <BarChart data={series} margin={{ top: 8, right: 8, left: -18, bottom: 0 }}>
        <CartesianGrid stroke={C.grid} vertical={false} />
        <XAxis dataKey="day" tickFormatter={shortDay} minTickGap={24} {...axisProps} />
        <YAxis domain={[0, 100]} unit="%" {...axisProps} />
        <Tooltip
          {...tooltipStyle}
          labelFormatter={(d) => shortDay(String(d))}
          formatter={(v, _n, item) => {
            const p = item.payload as FailureRatePoint;
            return [`${v ?? '—'}% (${p.failed} failed / ${p.sent + p.failed} attempted)`, 'Failure rate'];
          }}
        />
        <Bar dataKey="ratePct" name="Failure rate" fill={C.warning} radius={[3, 3, 0, 0]} />
      </BarChart>
    </ResponsiveContainer>
  );
}

/** §36 approvals: requests, approvals and rejections per day (stacked). */
function ApprovalsPlain({
  series,
  height = 200,
}: {
  series: { day: string; submitted: number; approved: number; rejected: number }[];
  height?: number;
}) {
  return (
    <ResponsiveContainer width="100%" height={height}>
      <BarChart data={series} margin={{ top: 8, right: 8, left: -18, bottom: 0 }}>
        <CartesianGrid stroke={C.grid} vertical={false} />
        <XAxis dataKey="day" tickFormatter={shortDay} minTickGap={24} {...axisProps} />
        <YAxis allowDecimals={false} {...axisProps} />
        <Tooltip {...tooltipStyle} labelFormatter={(d) => shortDay(String(d))} />
        <Bar dataKey="submitted" name="Requested" fill={C.info} radius={[3, 3, 0, 0]} />
        <Bar dataKey="approved" name="Approved" fill={C.success} radius={[3, 3, 0, 0]} />
        <Bar dataKey="rejected" name="Rejected" fill={C.primary} radius={[3, 3, 0, 0]} />
      </BarChart>
    </ResponsiveContainer>
  );
}

// ── Accessible versions (audit VIS-08, G11, VIS-22): each chart is one named image with a written
// summary, offers "View as table", and names its series with colour swatches. The drawing code above
// is unchanged.

export function DailyAreaChart(props: { series: DayPoint[]; label: string; color?: 'primary' | 'info'; height?: number }) {
  return (
    <ChartFrame
      label={`${props.label} per day`}
      labels={props.series.map((p) => shortDay(p.day))}
      series={[{ name: props.label, values: props.series.map((p) => p.value) }]}
    >
      <DailyAreaPlain {...props} />
    </ChartFrame>
  );
}

export function FailureRateChart({ series, height }: { series: FailureRatePoint[]; height?: number }) {
  return (
    <ChartFrame
      label="Failure rate per day"
      labels={series.map((p) => shortDay(p.day))}
      series={[{ name: 'Failure rate (%)', values: series.map((p) => p.ratePct) }]}
      total={false}
      format={(n) => `${n}%`}
    >
      <FailureRatePlain series={series} height={height} />
    </ChartFrame>
  );
}

/** Approvals per day: requested, approved and rejected side by side (not stacked), with a swatch legend. */
export function ApprovalsChart({
  series,
  height,
}: {
  series: { day: string; submitted: number; approved: number; rejected: number }[];
  height?: number;
}) {
  return (
    <ChartFrame
      label="Approval requests, approvals and rejections per day"
      labels={series.map((p) => shortDay(p.day))}
      series={[
        { name: 'Requested', values: series.map((p) => p.submitted) },
        { name: 'Approved', values: series.map((p) => p.approved) },
        { name: 'Rejected', values: series.map((p) => p.rejected) },
      ]}
      legend={<ChartLegend items={[{ label: 'Requested', color: C.info }, { label: 'Approved', color: C.success }, { label: 'Rejected', color: C.primary }]} />}
    >
      <ApprovalsPlain series={series} height={height} />
    </ChartFrame>
  );
}
