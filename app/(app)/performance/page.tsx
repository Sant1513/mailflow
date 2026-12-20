'use client';

import { useEffect, useState } from 'react';
import { DateInput } from '@/components/ui/DateInput';
import { istYmd } from '@/lib/dates/istRange';
import Link from '@/components/ui/AppLink';
import { LoadGate } from '@/components/loading/LoadingScreen';
import { Drill, type DrillSpec } from '@/components/drill/Drill';
import { DefinitionChanges } from '@/components/metrics/DefinitionChanges';
import { TrendChart, TREND_COLORS } from '@/components/analytics/TrendChart';
import { ResponsiveTable } from '@/components/ui/ResponsiveTable';
import { fmtNumber } from '@/lib/format';

interface Kpis {
  total: number;
  openCount: number;
  resolvedCount: number;
  unreadCount: number;
  awaitingCount: number;
  resolutionRate: number | null;
  resolvedWhereWrote: number;
  /** Conversations in which a person wrote in, how many we answered, and the median / P90 minutes to our first answer. */
  withHumanInbound: number;
  answered: number;
  answerRate: number | null;
  frtFormatted: string;
  frtP90Formatted: string;
  resolutionFormatted: string;
  /** Resolved conversations that have a recorded resolution moment (the average's sample). */
  resolutionSample: number;
}

interface AgentRow {
  userId: string;
  name: string;
  email: string;
  total: number;
  responded: number;
  resolvedCount: number;
  resolutionRate: number;
  withHumanInbound: number;
  frtFormatted: string;
  frtP90Formatted: string;
}

interface TrendPoint {
  day: string;
  opened: number;
  resolved: number;
}

interface Member { id: string; name: string; email: string; }
interface Tag { id: string; name: string; }

function KpiCard({ label, value, sub, tone, drill }: { label: string; value: string | number; sub?: string; tone?: 'good' | 'warn' | 'neutral'; drill?: DrillSpec }) {
  const color = tone === 'good' ? 'text-success' : tone === 'warn' ? 'text-warning' : 'text-foreground';
  const card = (
    <div className={`rounded-lg border bg-card p-4 ${drill ? 'transition hover:border-foreground/30 hover:shadow-card' : ''}`}>
      <div className="mb-1 text-xs font-medium uppercase tracking-wider text-muted-foreground">{label}</div>
      <div className={`text-2xl font-bold tabular-nums ${color}`}>{value}</div>
      {sub && <div className="mt-0.5 text-xs text-faint">{sub}</div>}
    </div>
  );
  return drill ? <Drill spec={drill} block>{card}</Drill> : card;
}

// Conversations opened and resolved per day: axis, tooltip, swatch legend and a table view (audit VIS-17).
function ConversationTrend({ data }: { data: TrendPoint[] }) {
  if (!data.length) return null;
  const days = data.map((d) => d.day);
  return (
    <div className="mt-4 rounded-lg border bg-card p-4">
      <h2 className="mb-3 text-sm font-semibold">Conversation trend</h2>
      <TrendChart
        label="Conversations opened and resolved per day"
        days={days}
        series={[
          { key: 'opened', name: 'Opened', color: TREND_COLORS.info, values: data.map((d) => d.opened) },
          { key: 'resolved', name: 'Resolved', color: TREND_COLORS.success, values: data.map((d) => d.resolved) },
        ]}
        height={200}
      />
    </div>
  );
}

export default function PerformancePage() {
  const today = istYmd();
  const thirtyAgo = istYmd(new Date(Date.now() - 30 * 86_400_000));

  const [from, setFrom] = useState(thirtyAgo);
  const [to, setTo] = useState(today);
  const [assigneeId, setAssigneeId] = useState('');
  const [status, setStatus] = useState('');
  const [tag, setTag] = useState('');

  const [kpis, setKpis] = useState<Kpis | null>(null);
  const [agents, setAgents] = useState<AgentRow[]>([]);
  const [trend, setTrend] = useState<TrendPoint[]>([]);
  const [loading, setLoading] = useState(false);
  const [settled, setSettled] = useState(false);

  const [members, setMembers] = useState<Member[]>([]);
  const [tags, setTags] = useState<Tag[]>([]);

  useEffect(() => {
    fetch('/api/members').then((r) => r.json()).then((j) => setMembers(j.members ?? []));
    fetch('/api/tags').then((r) => r.json()).then((j) => setTags(j.tags ?? [])).catch(() => undefined);
  }, []);

  useEffect(() => {
    load();
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [from, to, assigneeId, status, tag]);

  async function load() {
    setLoading(true);
    const params = new URLSearchParams({ from, to });
    if (assigneeId) params.set('assigneeId', assigneeId);
    if (status) params.set('status', status);
    if (tag) params.set('tag', tag);
    const res = await fetch(`/api/performance?${params}`);
    setLoading(false);
    setSettled(true);
    if (!res.ok) return;
    const j = await res.json();
    setKpis(j.kpis);
    setAgents(j.agents);
    setTrend(j.trend);
  }

  // Every number opens the conversations it counted (components/drill/Drill.tsx → /api/drill), with the filters now on screen.
  const pd = (view: string, title: string, extra: Record<string, string> = {}): DrillSpec => ({
    kind: 'performance',
    title: `${title} · ${from} to ${to}`,
    params: { from, to, view, assigneeId, status, tag, ...extra },
  });

  function setPreset(days: number) {
    const t = istYmd();
    const f = istYmd(new Date(Date.now() - days * 86_400_000));
    setFrom(f);
    setTo(t);
  }

  return (
    <LoadGate loading={!settled} context={[`Looking at ${from} to ${to}…`]}>
    <div className="p-6">
      <div className="mb-4 flex items-start justify-between">
        <div>
          <h1 className="font-heading text-2xl font-bold tracking-tight">Team Performance</h1>
          <p className="text-sm text-muted-foreground">Response times, resolution rates, and per-agent breakdown.</p>
        </div>
        {loading && <span className="text-xs text-muted-foreground">Loading…</span>}
      </div>

      {/* Filters */}
      <div className="mb-6 flex flex-wrap items-end gap-3 rounded-lg border bg-card p-4">
        <div>
          <label className="mb-1 block text-xs font-medium text-muted-foreground">From</label>
          <DateInput value={from} max={to} onChange={(e) => setFrom(e.target.value)} className="!py-1 text-sm" />
        </div>
        <div>
          <label className="mb-1 block text-xs font-medium text-muted-foreground">To</label>
          <DateInput value={to} min={from} onChange={(e) => setTo(e.target.value)} className="!py-1 text-sm" />
        </div>
        <div>
          <label className="mb-1 block text-xs font-medium text-muted-foreground">Quick range</label>
          <div className="flex gap-1">
            {[7, 14, 30, 90].map((d) => (
              <button key={d} onClick={() => setPreset(d)} className="rounded border border-border px-2 py-1 text-xs hover:bg-elevated">
                {d}d
              </button>
            ))}
          </div>
        </div>
        <div>
          <label className="mb-1 block text-xs font-medium text-muted-foreground">Agent</label>
          <select value={assigneeId} onChange={(e) => setAssigneeId(e.target.value)} aria-label="Agent" className="!py-1 text-sm">
            <option value="">All agents</option>
            <option value="none">Unassigned</option>
            {members.map((m) => <option key={m.id} value={m.id}>{m.name}</option>)}
          </select>
        </div>
        <div>
          <label className="mb-1 block text-xs font-medium text-muted-foreground">Status</label>
          <select value={status} onChange={(e) => setStatus(e.target.value)} aria-label="Status" className="!py-1 text-sm">
            <option value="">All statuses</option>
            <option value="open">Open</option>
            <option value="resolved">Resolved</option>
            <option value="WAITING_FOR_STUDENT">Waiting</option>
          </select>
        </div>
        <div>
          <label className="mb-1 block text-xs font-medium text-muted-foreground">Tag</label>
          {tags.length > 0 ? (
            <select value={tag} onChange={(e) => setTag(e.target.value)} aria-label="Tag" className="!py-1 text-sm">
              <option value="">All tags</option>
              {tags.map((t) => <option key={t.id} value={t.name}>{t.name}</option>)}
            </select>
          ) : (
            <input value={tag} onChange={(e) => setTag(e.target.value)} placeholder="tag name" aria-label="Tag" className="!py-1 text-sm w-28" />
          )}
        </div>
        <button onClick={() => { setAssigneeId(''); setStatus(''); setTag(''); setPreset(30); }}
          className="btn-secondary !px-3 !py-1 text-xs">
          Reset
        </button>
      </div>

      {/* KPI tiles */}
      {kpis && (
        <div className="mb-6 grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-5">
          <KpiCard label="Total conversations" value={kpis.total} drill={pd('total', 'Total conversations')} />
          <KpiCard label="Needs reply" value={kpis.openCount} tone={kpis.openCount > 0 ? 'warn' : 'good'} sub="open or in progress (the Inbox Open list)" drill={pd('open', 'Conversations that need a reply')} />
          <KpiCard label="Awaiting reply" value={kpis.awaitingCount} sub="we wrote, they have not answered" drill={pd('awaiting', 'Conversations awaiting a reply')} />
          <KpiCard label="Resolved" value={kpis.resolvedCount} tone="good" sub={kpis.resolutionRate === null ? 'no replies yet' : `${kpis.resolutionRate}% of people who wrote`} drill={pd('resolved', 'Resolved conversations')} />
          <KpiCard label="Unread" value={kpis.unreadCount} tone={kpis.unreadCount > 0 ? 'warn' : 'neutral'} drill={pd('unread', 'Unread conversations')} />
        </div>
      )}

      {kpis && (
        <>
        <div className="mb-6 grid grid-cols-1 gap-3 sm:grid-cols-4">
          <KpiCard label="First response (median)" value={kpis.frtFormatted} sub={kpis.answered ? `P90 ${kpis.frtP90Formatted} · ${kpis.answered} answered` : 'nobody answered yet'} tone="neutral" drill={pd('responded', 'Conversations we answered')} />
          <KpiCard label="Answer rate" value={kpis.answerRate === null ? '—' : `${kpis.answerRate}%`} sub={`we answered ${kpis.answered} of ${kpis.withHumanInbound} people who wrote`} tone={kpis.answerRate !== null && kpis.answerRate >= 80 ? 'good' : 'warn'} drill={pd('unanswered', 'Conversations nobody has answered')} />
          <KpiCard label="People who wrote" value={kpis.withHumanInbound} sub="conversations with a real reply" tone="neutral" drill={pd('with-inbound', 'Conversations a person wrote in')} />
          <KpiCard label="Avg resolution time" value={kpis.resolutionFormatted} sub={kpis.resolvedCount === 0 ? 'nothing resolved yet' : `Created → resolved · ${fmtNumber(kpis.resolutionSample)} of ${fmtNumber(kpis.resolvedCount)} have a recorded time`} tone="neutral" drill={pd('resolution-timed', 'Conversations behind the resolution time')} />
        </div>
        <div className="mb-6"><DefinitionChanges page="performance" /></div>
        </>
      )}

      {/* Trend chart */}
      {trend.length > 0 && <ConversationTrend data={trend} />}

      {/* Per-agent table */}
      {agents.length > 0 && (
        <div className="mt-6 rounded-lg border bg-card">
          <div className="border-b border-border-subtle px-4 py-3">
            <h2 className="text-sm font-semibold">Agent breakdown</h2>
          </div>
          <ResponsiveTable
            label="Agent breakdown"
            rows={agents}
            rowKey={(a) => a.userId}
            columns={[
              { key: 'agent', header: 'Agent', role: 'title', cell: (a) => (<><div className="font-medium">{a.name}</div><div className="text-xs text-muted-foreground">{a.email}</div></>) },
              { key: 'total', header: 'Assigned', role: 'key', align: 'right', className: 'tabular-nums', cell: (a) => (a.total ? <Drill spec={pd('total', `${a.name} · assigned`, { assigneeId: a.userId })}>{fmtNumber(a.total)}</Drill> : fmtNumber(a.total)) },
              { key: 'responded', header: 'Answered', role: 'key', align: 'right', className: 'tabular-nums', cell: (a) => (<>{a.responded ? <Drill spec={pd('responded', `${a.name} · answered`, { assigneeId: a.userId })}>{fmtNumber(a.responded)}</Drill> : fmtNumber(a.responded)}<span className="ml-1 text-xs text-muted-foreground">of {fmtNumber(a.withHumanInbound)}</span></>) },
              { key: 'resolved', header: 'Resolved', role: 'key', align: 'right', className: 'tabular-nums text-success', cell: (a) => (a.resolvedCount ? <Drill spec={pd('resolved', `${a.name} · resolved`, { assigneeId: a.userId })}>{fmtNumber(a.resolvedCount)}</Drill> : fmtNumber(a.resolvedCount)) },
              { key: 'rate', header: 'Resolution %', align: 'right', className: 'tabular-nums', cell: (a) => (
                <span className={a.resolutionRate >= 70 ? 'text-success' : a.resolutionRate >= 40 ? 'text-warning' : 'text-destructive'}>
                  {a.resolvedCount ? <Drill spec={pd('resolved', `${a.name} · resolved`, { assigneeId: a.userId })}>{a.resolutionRate}%</Drill> : `${a.resolutionRate}%`}
                </span>
              ) },
              { key: 'frt', header: 'First response (median)', align: 'right', className: 'tabular-nums text-muted-foreground', cell: (a) => (a.responded ? <Drill spec={pd('responded', `${a.name} · answered`, { assigneeId: a.userId })}>{a.frtFormatted}</Drill> : a.frtFormatted) },
              { key: 'p90', header: 'P90', align: 'right', className: 'tabular-nums text-muted-foreground', cell: (a) => a.frtP90Formatted },
            ]}
          />
        </div>
      )}

      {kpis && agents.length === 0 && (
        <div className="mt-6 rounded-lg border bg-card p-8 text-center text-sm text-muted-foreground">
          No agent data for the selected filters.
          <Link href="/inbox" className="ml-2 underline">Go to inbox</Link>
        </div>
      )}
    </div>
    </LoadGate>
  );
}
