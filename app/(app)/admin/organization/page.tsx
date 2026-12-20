import Link from '@/components/ui/AppLink';
import { requireSuperAdminPage } from '@/lib/auth/adminGuard';
import { prisma } from '@/lib/db/client';
import {
  approvalStats,
  campaignPerformance,
  dailySeries,
  orgCounts,
  parseDays,
  totals,
  userActivityReport,
} from '@/lib/analytics/metrics';
import { ApprovalsChart, DailyAreaChart, FailureRateChart } from '@/components/analytics/Charts';
import { ViewWorkspaceButton } from '@/components/admin/ViewWorkspaceButton';
import { SendLedger } from '@/components/admin/SendLedger';
import { Suspense } from 'react';
import { Drill, type DrillSpec } from '@/components/drill/Drill';
import { DefinitionNote } from '@/components/analytics/DefinitionNote';
import { windowStart } from '@/lib/analytics/series';
import { DefinitionChanges } from '@/components/metrics/DefinitionChanges';
import { DefinitionChangedNote } from '@/components/ui/DefinitionChangedNote';

export const dynamic = 'force-dynamic';

const PERIODS = [7, 30, 90];
const n = (v: number) => v.toLocaleString('en-IN');

/** §127 Super Admin analytics. Every number is a live count — see lib/analytics/metrics.ts. */
export default async function AdminOrganizationPage({
  searchParams,
}: {
  searchParams: Record<string, string | string[] | undefined>;
}) {
  const user = await requireSuperAdminPage();
  const organizationId = user.organizationId as string;
  const days = parseDays(searchParams.days);
  // The period links keep every other filter on the page (the ledger's l… filters).
  const keep = new URLSearchParams(Object.entries(searchParams).flatMap(([k, v]) => (k === 'days' || v === undefined ? [] : (Array.isArray(v) ? v : [v]).map((x) => [k, x] as [string, string]))));
  const scope = { organizationId };
  // Every number on this page opens the rows it counted (components/drill/Drill.tsx → /api/drill), organization-wide.
  const sinceIso = windowStart(days).toISOString();
  const drill = (kind: string, title: string, params: Record<string, string | number | undefined> = {}, windowed = true): DrillSpec => ({
    kind,
    title: windowed ? `${title} · last ${days} days` : title,
    params: { scope: 'org', ...(windowed ? { since: sinceIso } : {}), ...params },
  });

  const [org, counts, t, series, campaigns, activity, approvals] = await Promise.all([
    prisma.organization.findUnique({ where: { id: organizationId }, select: { name: true } }),
    orgCounts(organizationId, days),
    totals(scope),
    dailySeries(scope, days),
    campaignPerformance(scope, 10),
    userActivityReport(organizationId, days),
    approvalStats(scope, days),
  ]);

  const stats: { label: string; value: number; warn?: boolean; drill: DrillSpec }[] = [
    { label: 'Users', value: counts.users, drill: drill('users', 'Users', {}, false) },
    { label: `Active (${days}d)`, value: counts.activeUsers, drill: drill('users', 'Active users', { view: 'active' }) },
    { label: 'Workspaces', value: counts.workspaces, drill: drill('workspaces', 'Workspaces', {}, false) },
    { label: 'Contacts', value: counts.contacts, drill: drill('contacts', 'Contacts', {}, false) },
    { label: 'Datasets', value: counts.datasets, drill: drill('datasets', 'Data lists', {}, false) },
    { label: 'Campaigns', value: counts.campaigns, drill: drill('campaigns', 'Campaigns', {}, false) },
    { label: 'Needs reply', value: t.openConversations, warn: t.openConversations > 0, drill: drill('conversations', 'Conversations that need a reply', { view: 'needs-reply' }, false) },
    { label: 'Awaiting reply', value: t.awaitingConversations, drill: drill('conversations', 'Conversations awaiting a reply', { view: 'awaiting-reply' }, false) },
    { label: 'Resolved', value: t.resolvedConversations, drill: drill('conversations', 'Resolved conversations', { view: 'resolved' }, false) },
    { label: 'Unread', value: t.unread, warn: t.unread > 0, drill: drill('conversations', 'Unread conversations', { view: 'unread' }, false) },
    { label: 'Follow-ups due', value: t.followUpsDue, warn: t.followUpsDue > 0, drill: drill('follow-ups', 'Follow-ups due', {}, false) },
    { label: 'Pending sends', value: t.emailsPending, drill: drill('emails-pending', 'Pending sends', {}, false) },
    { label: `AI calls (${days}d)`, value: counts.aiCalls, drill: drill('ai-calls', 'AI calls') },
  ];

  return (
    <div className="p-6">
      <div className="mb-6 flex flex-wrap items-end justify-between gap-4">
        <div>
          <div className="eyebrow mb-2">Super Admin</div>
          <h1 className="font-heading text-2xl font-bold tracking-tight">Organization</h1>
          <p className="mt-1 text-sm text-muted-foreground">
            {org?.name ?? 'Organization'} — every workspace, every mailbox, live.
          </p>
        </div>
        <PeriodPicker days={days} keep={keep.toString()} />
      </div>

      {/* Every email from every workspace, by type, user and mailbox, with filters. */}
      <div className="mb-8">
        <Suspense fallback={null}>
          <SendLedger />
        </Suspense>
      </div>

      <h2 className="mb-3 font-heading text-lg font-bold text-foreground">Organization at a glance</h2>
      <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-6">
        {stats.map((s) => (
          <Drill key={s.label} spec={s.drill} block>
            <div className="panel lift h-full p-4">
              <div
                className={`font-heading text-2xl font-bold ${
                  s.warn ? 'text-warning' : 'text-foreground'
                }`}
              >
                {s.value.toLocaleString('en-IN')}
              </div>
              <div className="mt-0.5 text-xs text-muted-foreground">{s.label}</div>
            </div>
          </Drill>
        ))}
      </div>
      <DefinitionNote changed="14 Dec 2026">
        &ldquo;Active&rdquo; now counts people who made a request or signed in during the period. It used to count sign-ins only, so a person whose session was still open (sessions last about 30 days) showed as inactive.
      </DefinitionNote>

      <div className="mt-3">
        <DefinitionChanges page="organization" />
      </div>

      <div className="mt-6 grid gap-4 lg:grid-cols-2">
        <ChartCard title="Campaign & Quick Send emails by day" hint={<Drill spec={drill('emails-sent', 'Emails sent')}>{`${series.emailsByDay.reduce((a, p) => a + p.value, 0)} sent in ${days} days`}</Drill>}>
          <DailyAreaChart series={series.emailsByDay} label="Sent" />
        </ChartCard>
        <ChartCard title="Replies by day" hint={<Drill spec={drill('replies', 'Replies received')}>{`${series.repliesByDay.reduce((a, p) => a + p.value, 0)} human replies in ${days} days`}</Drill>}>
          <DailyAreaChart series={series.repliesByDay} label="Replies" color="info" />
        </ChartCard>
        <ChartCard
          title="Campaign approvals"
          hint={
            <>
              <Drill spec={drill('approvals', 'Campaigns waiting for approval', { view: 'pending' }, false)}>{approvals.pending} pending</Drill> ·{' '}
              <Drill spec={drill('approvals', 'Approved campaigns', { view: 'approved' })}>{approvals.approved} approved</Drill> ·{' '}
              <Drill spec={drill('approvals', 'Rejected campaigns', { view: 'rejected' })}>{approvals.rejected} rejected</Drill>
              {approvals.medianWaitHours !== null ? ` · median wait ${approvals.medianWaitHours} h` : ''}
            </>
          }
        >
          <ApprovalsChart series={approvals.byDay} />
        </ChartCard>
        <ChartCard
          title="Campaign failure rate"
          hint={series.failurePct === null ? 'Nothing attempted in this window' : <Drill spec={drill('emails-failed', 'Failed emails')}>{`${series.failurePct}% of attempts failed`}</Drill>}
        >
          <FailureRateChart series={series.failureByDay} />
        </ChartCard>
        <div className="panel overflow-hidden">
          <div className="border-b border-border px-4 py-3">
            <div className="font-heading text-sm font-semibold">Campaign performance</div>
            <div className="text-xs text-muted-foreground">Most recently active, all workspaces</div>
          </div>
          {campaigns.length === 0 ? (
            <p className="px-4 py-6 text-sm text-muted-foreground">No campaigns have been sent yet.</p>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-sm">
                <thead className="text-left text-[11px] uppercase tracking-wider text-muted-foreground">
                  <tr>
                    <th className="px-4 py-2">Campaign</th>
                    <th className="px-4 py-2 text-right">Sent</th>
                    <th className="px-4 py-2 text-right">Failed</th>
                    <th className="px-4 py-2 text-right">Skipped</th>
                    <th className="px-4 py-2 text-right">Fail %</th>
                  </tr>
                </thead>
                <tbody>
                  {campaigns.map((c) => (
                    <tr key={c.id} className="border-t border-border-subtle">
                      <td className="px-4 py-2">
                        <Link href={`/campaigns/${c.id}`} className="font-medium hover:text-primary">
                          {c.name}
                        </Link>
                        <div className="text-xs text-faint">
                          {c.workspaceName} · {c.status}
                        </div>
                      </td>
                      <td className="px-4 py-2 text-right tabular-nums">{c.sent ? <Drill spec={drill('emails-sent', `${c.name} · emails sent`, { campaignId: c.id }, false)}>{c.sent}</Drill> : c.sent}</td>
                      <td className={`px-4 py-2 text-right tabular-nums ${c.failed ? 'text-warning' : ''}`}>{c.failed ? <Drill spec={drill('emails-failed', `${c.name} · failed emails`, { campaignId: c.id }, false)}>{c.failed}</Drill> : c.failed}</td>
                      <td className="px-4 py-2 text-right tabular-nums">{c.skipped ? <Drill spec={drill('emails-skipped', `${c.name} · skipped emails`, { campaignId: c.id }, false)}>{c.skipped}</Drill> : c.skipped}</td>
                      <td className="px-4 py-2 text-right tabular-nums">{c.failurePct === null ? '—' : c.failed ? <Drill spec={drill('emails-failed', `${c.name} · failed emails`, { campaignId: c.id }, false)}>{`${c.failurePct}%`}</Drill> : `${c.failurePct}%`}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      </div>

      <div className="panel mt-4 overflow-hidden">
        <div className="border-b border-border px-4 py-3">
          <div className="font-heading text-sm font-semibold">User activity</div>
          <div className="text-xs text-muted-foreground">Audited decisions and changes, and emails sent, in the last {days} days. Emails sent is everything the person launched, from the send ledger: campaigns, Quick Send, Recruiter Bulk Send (a Bcc message is one email) and inbox replies.</div>
        </div>
        <DefinitionChangedNote date="2026-12-14" className="m-3">
          &ldquo;Actions&rdquo; used to count every audit row, and automatic ones (mailbox syncs, recruiter list edits, approval and notification emails) were most of them, so the busiest people were the ones who edit lists. It now counts decisions and changes only; the audit log has the same default view.
        </DefinitionChangedNote>
        <div className="overflow-x-auto">
          <table className="w-full text-sm">
            <thead className="text-left text-[11px] uppercase tracking-wider text-muted-foreground">
              <tr>
                <th className="px-4 py-2">User</th>
                <th className="px-4 py-2">Role</th>
                <th className="px-4 py-2">Last seen</th>
                <th className="px-4 py-2 text-right" title="Decisions and changes by this person. Automatic housekeeping (mailbox syncs, list edits, notification emails) is not counted.">Actions</th>
                <th className="px-4 py-2 text-right">Emails sent</th>
                <th className="px-4 py-2" />
              </tr>
            </thead>
            <tbody>
              {activity.rows.map((u) => (
                <UserRow key={u.id} user={u} drill={drill} days={days} />
              ))}
            </tbody>
            <tfoot>
              <tr className="border-t border-border text-xs text-muted-foreground">
                <td className="px-4 py-2" colSpan={4}>Total sent by everyone (send ledger){activity.emailsUnattributed > 0 ? ` — ${n(activity.emailsUnattributed)} not attributed to a person` : ''}</td>
                <td className="px-4 py-2 text-right font-medium tabular-nums text-foreground">{activity.emailsTotal ? <Drill spec={drill('ledger', 'Everything sent', { days, only: 'sent' }, false)}>{n(activity.emailsTotal)}</Drill> : 0}</td>
                <td className="px-4 py-2" />
              </tr>
            </tfoot>
          </table>
        </div>
      </div>
    </div>
  );
}

function PeriodPicker({ days, keep }: { days: number; keep: string }) {
  return (
    <div className="flex items-center gap-1 rounded-full border border-border bg-card p-1">
      {PERIODS.map((p) => (
        <Link
          key={p}
          href={`?${keep ? `${keep}&` : ''}days=${p}`}
          className={`rounded-full px-3 py-1 text-xs font-medium transition ${
            p === days ? 'bg-primary text-primary-foreground' : 'text-muted-foreground hover:text-foreground'
          }`}
        >
          {p}d
        </Link>
      ))}
    </div>
  );
}

function ChartCard({ title, hint, children }: { title: string; hint: React.ReactNode; children: React.ReactNode }) {
  return (
    <div className="panel p-4">
      <div className="mb-3 flex items-baseline justify-between">
        <div className="font-heading text-sm font-semibold">{title}</div>
        <div className="text-xs text-muted-foreground">{hint}</div>
      </div>
      {children}
    </div>
  );
}

async function UserRow({
  user,
  drill,
  days,
}: {
  user: { id: string; name: string; email: string; role: string; status: string; lastLoginAt: Date | null; lastSeenAt: Date | null; actions: number; emailsSent: number; emailsBySource: { campaign: number; quickSend: number; recruiter: number; inboxReply: number } };
  drill: (kind: string, title: string, params?: Record<string, string | number | undefined>, windowed?: boolean) => DrillSpec;
  days: number;
}) {
  const workspace = await prisma.workspace.findFirst({ where: { ownerId: user.id }, select: { id: true } });
  return (
    <tr className="border-t border-border-subtle">
      <td className="px-4 py-2">
        <div className="font-medium">{user.name}</div>
        <div className="text-xs text-faint">{user.email}</div>
      </td>
      <td className="px-4 py-2">
        <span className={`badge ${user.status === 'ACTIVE' ? 'badge-neutral' : 'badge-danger'}`}>{user.role}</span>
      </td>
      <td className="px-4 py-2 text-muted-foreground">
        {user.lastSeenAt ?? user.lastLoginAt
          ? (user.lastSeenAt ?? user.lastLoginAt)!.toLocaleString('en-IN', { dateStyle: 'medium', timeStyle: 'short', timeZone: 'Asia/Kolkata' })
          : 'never'}
        {!user.lastSeenAt && user.lastLoginAt && <span className="ml-1 text-xs text-faint">(sign-in)</span>}
      </td>
      <td className="px-4 py-2 text-right tabular-nums">{user.actions ? <Drill spec={drill('audit-actions', `${user.name} · actions`, { userId: user.id })}>{user.actions}</Drill> : user.actions}</td>
      <td className="px-4 py-2 text-right tabular-nums" title={`Campaigns ${user.emailsBySource.campaign}, Quick Send ${user.emailsBySource.quickSend}, Recruiter Bulk Send ${user.emailsBySource.recruiter}, inbox replies ${user.emailsBySource.inboxReply}`}>
        {user.emailsSent ? <Drill spec={drill('ledger', `${user.name} · emails sent`, { user: user.id, days, only: 'sent' }, false)}>{n(user.emailsSent)}</Drill> : 0}
      </td>
      <td className="px-4 py-2 text-right">{workspace && <ViewWorkspaceButton workspaceId={workspace.id} />}</td>
    </tr>
  );
}
