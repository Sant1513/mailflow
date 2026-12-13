'use client';

import { useEffect, useState, useCallback } from 'react';
import { DateInput } from '@/components/ui/DateInput';
import { istYmd } from '@/lib/dates/istRange';
import { LoadGate } from '@/components/loading/LoadingScreen';
import { Drill, type DrillSpec } from '@/components/drill/Drill';
import { DefinitionChanges } from '@/components/metrics/DefinitionChanges';
import { TrendChart, TREND_COLORS } from '@/components/analytics/TrendChart';
import { fmtNumber } from '@/lib/format';

// ─── Types ────────────────────────────────────────────────────────────────────

interface WeekPoint {
  week: string;
  sent: number;
  signed: number;
}

interface ReportData {
  period: { from: string; to: string };
  signing: {
    sent: number;
    signed: number;
    signRate: number;
    avgTimeToSignHours: number;
    pendingCount: number;
    expiredCount: number;
    byWeek: WeekPoint[];
  };
  campaigns: {
    total: number;
    emailsSent: number;
    delivered: number;
    openRate: number;
    clickRate: number;
    failureRate: number;
    bounceRate: number;
    channels: { channel: 'campaign' | 'quick-send' | 'recruiter'; label: string; unit: 'emails' | 'recruiters'; messages: number; sent: number; bounced: number }[];
  };
  inbox: {
    totalConversations: number;
    openCount: number;
    awaitingCount: number;
    resolvedCount: number;
    resolutionRate: number;
    withHumanReply: number;
  };
}

// ─── KPI Tile ─────────────────────────────────────────────────────────────────

function KpiTile({
  title,
  value,
  subtitle,
  drill,
}: {
  title: string;
  value: string | number;
  subtitle?: React.ReactNode;
  drill?: DrillSpec;
}) {
  // The subtitle sits OUTSIDE the tile's own drill button: it often holds drills of its own ("12 pending"), and a button inside a
  // button cannot be reached or announced properly (axe nested-interactive, VIS-12).
  const head = (
    <>
      <div className="font-heading text-2xl font-bold text-foreground">{value}</div>
      <div className="mt-0.5 text-sm font-medium text-foreground">{title}</div>
    </>
  );
  return (
    <div className={`rounded-lg border border-border bg-card p-4 ${drill ? 'transition hover:border-foreground/30 hover:shadow-card' : ''}`}>
      {drill ? <Drill spec={drill} block>{head}</Drill> : head}
      {subtitle && <div className="mt-0.5 text-xs text-muted-foreground">{subtitle}</div>}
    </div>
  );
}

function SkeletonTile() {
  return (
    <div className="animate-pulse rounded-lg border border-border bg-card p-4 opacity-50">
      <div className="h-8 w-16 rounded bg-muted" />
      <div className="mt-2 h-4 w-24 rounded bg-muted" />
    </div>
  );
}

// ─── Weekly chart ─────────────────────────────────────────────────────────────

// Axis text is 11 px and does not shrink with the screen (audit VIS-18); the same numbers are one tap away as a table.
function WeeklyBarChart({ data }: { data: WeekPoint[] }) {
  if (data.length === 0) return null;
  return (
    <TrendChart
      label="Documents sent for signing and signed, per week"
      days={data.map((d) => d.week)}
      labels={data.map((d) => d.week)}
      kind="bars"
      height={200}
      series={[
        { key: 'sent', name: 'Sent', color: TREND_COLORS.info, values: data.map((d) => d.sent) },
        { key: 'signed', name: 'Signed', color: TREND_COLORS.success, values: data.map((d) => d.signed) },
      ]}
    />
  );
}

// ─── Helpers ──────────────────────────────────────────────────────────────────

function toDateInput(d: Date): string {
  return istYmd(d);
}

function preset(days: number): { from: string; to: string } {
  const now = new Date();
  const from = new Date(now.getTime() - days * 24 * 60 * 60 * 1000);
  return { from: toDateInput(from), to: toDateInput(now) };
}

// ─── Page ─────────────────────────────────────────────────────────────────────

export default function ReportsPage() {
  const initial = preset(30);
  const [from, setFrom] = useState(initial.from);
  const [to, setTo] = useState(initial.to);
  const [data, setData] = useState<ReportData | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [settled, setSettled] = useState(false);

  const fetchData = useCallback(async (fromDate: string, toDate: string) => {
    setLoading(true);
    setError(null);
    try {
      const res = await fetch(`/api/reports?from=${fromDate}&to=${toDate}`);
      if (!res.ok) {
        const json = await res.json().catch(() => ({}));
        throw new Error((json as { error?: string }).error ?? `Request failed (${res.status})`);
      }
      setData(await res.json());
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Unknown error');
    } finally {
      setLoading(false);
      setSettled(true);
    }
  }, []);

  useEffect(() => {
    fetchData(from, to);
  }, [from, to, fetchData]);

  function applyPreset(days: number) {
    const p = preset(days);
    setFrom(p.from);
    setTo(p.to);
  }

  const exportUrl = `/api/reports/export?from=${from}&to=${to}`;
  // Every number opens the rows it counted (components/drill/Drill.tsx → /api/drill), over the dates picked above.
  const rd = (kind: string, title: string, params: Record<string, string> = {}): DrillSpec => ({ kind, title: `${title} · ${from} to ${to}`, params: { from, to, ...params } });

  return (
    <LoadGate loading={!settled} context={[`Looking at ${from} to ${to}…`]}>
    <div className="p-6">
      {/* Header */}
      <div className="mb-6 flex flex-wrap items-start justify-between gap-4">
        <div>
          <div className="eyebrow mb-2">Workspace</div>
          <h1 className="font-heading text-2xl font-bold tracking-tight">Reports</h1>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {/* Preset buttons */}
          <div className="flex items-center gap-1">
            {[7, 30, 90].map((days) => (
              <button
                key={days}
                onClick={() => applyPreset(days)}
                className="btn-secondary !py-1.5 text-xs"
              >
                {days}d
              </button>
            ))}
          </div>

          {/* Date range pickers */}
          <DateInput
                        value={from}
            max={to}
            onChange={(e) => setFrom(e.target.value)}
            className="rounded-md border border-border bg-card px-2 py-1.5 text-xs text-foreground"
          />
          <span className="text-xs text-muted-foreground">to</span>
          <DateInput
                        value={to}
            min={from}
            max={toDateInput(new Date())}
            onChange={(e) => setTo(e.target.value)}
            className="rounded-md border border-border bg-card px-2 py-1.5 text-xs text-foreground"
          />

          {/* Outreach report (admins): Campaigns, Quick Send and Recruiter Bulk Send side by side */}
          <a href={`/reports/outreach?from=${from}&to=${to}`} className="btn-secondary !py-1.5 text-xs">
            Outreach report
          </a>

          {/* Export */}
          <a
            href={exportUrl}
            target="_blank"
            rel="noopener noreferrer"
            className="btn-primary !py-1.5 text-xs"
          >
            Export CSV
          </a>
        </div>
      </div>

      {/* Error state */}
      {error && (
        <div className="mb-6 rounded-lg border border-destructive/30 bg-destructive/10 p-4 text-sm text-destructive">
          Failed to load report: {error}
        </div>
      )}

      {/* ── Section 2: Campaigns ─────────────────────────────────────────── */}
      <div className="mb-8">
        <h2 className="mb-3 font-heading text-sm font-semibold uppercase tracking-wider text-muted-foreground">
          Campaigns
        </h2>

        <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
          {loading ? (
            Array.from({ length: 3 }).map((_, i) => <SkeletonTile key={i} />)
          ) : data ? (
            <>
              <KpiTile title="Emails Sent (all channels)" value={fmtNumber(data.campaigns.emailsSent)} subtitle={<Drill spec={rd('campaigns', 'Campaigns created')}>{`${data.campaigns.total} campaign${data.campaigns.total === 1 ? '' : 's'} created`}</Drill>} />
              {data.campaigns.channels.map((c) => {
                const recruiter = c.channel === 'recruiter';
                const spec = recruiter ? rd('recruiter-emails-sent', 'Recruiter Bulk Send: recruiters emailed') : rd('emails-sent', `${c.label}: emails sent`, { channel: c.channel === 'quick-send' ? 'QUICK_SEND' : 'CAMPAIGN' });
                return (
                  <KpiTile
                    key={c.channel}
                    title={recruiter ? 'Recruiter Bulk Send messages' : `${c.label} emails`}
                    value={fmtNumber(c.messages)}
                    drill={c.sent > 0 ? spec : undefined}
                    subtitle={recruiter ? `reaching ${fmtNumber(c.sent)} recruiters (a Bcc message reaches many)` : c.bounced > 0 ? `${fmtNumber(c.bounced)} bounced` : undefined}
                  />
                );
              })}
              <KpiTile title="Open Rate" value={`${data.campaigns.openRate}%`} drill={rd('emails-sent', 'Emails a person opened', { outcome: 'opened' })} subtitle="of delivered campaign and Quick Send emails" />
              <KpiTile title="Click Rate" value={`${data.campaigns.clickRate}%`} drill={rd('emails-sent', 'Emails with a link clicked', { outcome: 'clicked' })} subtitle={data.campaigns.failureRate > 0 ? <Drill spec={rd('emails-failed', 'Failed emails')}>{`${data.campaigns.failureRate}% failure rate`}</Drill> : 'of delivered campaign and Quick Send emails'} />
              <KpiTile title="Bounce Rate (all channels)" value={`${data.campaigns.bounceRate}%`} subtitle="bounced ÷ sent, each channel on its own sends: see Deliverability" />
            </>
          ) : null}
        </div>
        <p className="mt-2 text-xs text-muted-foreground" data-definition-note>
          Failed emails are counted by the day they failed (changed 14 Dec 2026: they were missing from this page before).
        </p>
      </div>

      {/* ── Section 3: Inbox ─────────────────────────────────────────────── */}
      <div className="mb-8">
        <h2 className="mb-3 font-heading text-sm font-semibold uppercase tracking-wider text-muted-foreground">
          Inbox
        </h2>

        <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
          {loading ? (
            Array.from({ length: 3 }).map((_, i) => <SkeletonTile key={i} />)
          ) : data ? (
            <>
              <KpiTile title="Total Conversations" value={data.inbox.totalConversations} drill={rd('conversations', 'Conversations started')} />
              <KpiTile title="Needs reply" value={data.inbox.openCount} drill={rd('conversations', 'Conversations that need a reply', { view: 'needs-reply' })} subtitle="open or in progress (the Inbox Open list)" />
              <KpiTile title="Awaiting reply" value={data.inbox.awaitingCount} drill={rd('conversations', 'Conversations awaiting a reply', { view: 'awaiting-reply' })} subtitle="we wrote, they have not answered" />
              <KpiTile title="Resolution Rate" value={`${data.inbox.resolutionRate}%`} drill={rd('conversations', 'Resolved conversations', { view: 'resolved' })} subtitle={`${data.inbox.resolvedCount} resolved · of conversations a person wrote in`} />
            </>
          ) : null}
        </div>
      </div>

      {/* ── Section 1: Document Signing ──────────────────────────────────── */}
      <div className="mb-8">
        <h2 className="mb-3 font-heading text-sm font-semibold uppercase tracking-wider text-muted-foreground">
          Document Signing
        </h2>

        <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
          {loading ? (
            Array.from({ length: 4 }).map((_, i) => <SkeletonTile key={i} />)
          ) : data ? (
            <>
              <KpiTile title="Documents Sent" value={data.signing.sent} drill={rd('signing', 'Documents sent for signing')} />
              <KpiTile title="Signed" value={data.signing.signed} drill={rd('signing', 'Signed documents', { view: 'signed' })} subtitle={<><Drill spec={rd('signing', 'Documents waiting to be signed', { view: 'pending' })}>{data.signing.pendingCount} pending</Drill> · <Drill spec={rd('signing', 'Expired documents', { view: 'expired' })}>{data.signing.expiredCount} expired</Drill></>} />
              <KpiTile title="Sign Rate" value={`${data.signing.signRate}%`} drill={rd('signing', 'Signed documents', { view: 'signed' })} />
              <KpiTile
                title="Avg Time to Sign"
                value={data.signing.avgTimeToSignHours > 0 ? `${data.signing.avgTimeToSignHours}h` : '—'}
                subtitle="hours from sent to signed"
                drill={rd('signing', 'Signed documents', { view: 'signed' })}
              />
            </>
          ) : null}
        </div>

        {/* Weekly trend chart */}
        {!loading && data && data.signing.byWeek.length > 0 && (
          <div className="mt-4 rounded-lg border border-border bg-card p-4">
            <div className="mb-2 font-heading text-sm font-semibold">Weekly signing trend · last 8 weeks</div>
            <WeeklyBarChart data={data.signing.byWeek} />
          </div>
        )}
      </div>

      <DefinitionChanges page="reports" />
    </div>
    </LoadGate>
  );
}
