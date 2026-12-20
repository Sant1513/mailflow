import Link from '@/components/ui/AppLink';
import { Avatar } from '@/components/ui/Avatar';
import { redirect } from 'next/navigation';
import { Suspense } from 'react';
import { getOptionalSession } from '@/lib/auth/session';
import { prisma } from '@/lib/db/client';
import {
  approvalStats,
  campaignPerformance,
  changePct,
  conversationScope,
  dailySeries,
  jobScope,
  parseDays,
  recruiterSentByDay,
  totals,
  trackingStats,
  type Scope,
} from '@/lib/analytics/metrics';
import { ApprovalsChart } from '@/components/analytics/Charts';
import { DayFilter } from '@/components/dashboard/DayFilter';
import { ScopeFilter } from '@/components/dashboard/ScopeFilter';
import { BarTrend, Donut, Greeting, HeroCard, QuickAction, StatCard, type TrendDetail } from '@/components/dashboard/Widgets';
import { Reveal, Stagger, StaggerItem } from '@/components/motion/Motion';
import { Drill, type DrillSpec } from '@/components/drill/Drill';
import { plural, windowStart } from '@/lib/analytics/series';
import { campaignFunnel } from '@/lib/metrics/funnel';
import { repliesByChannel } from '@/lib/metrics/replies';
import { formatMinutes, responseTimes } from '@/lib/metrics/responseTimes';
import { pct } from '@/lib/metrics/types';
import { DefinitionChanges } from '@/components/metrics/DefinitionChanges';
import { ExceptionsLoader } from '@/components/home/ExceptionsLoader';
import { RecruiterKpiRow } from '@/components/home/KpiRows';
import { recruiterKpis } from '@/lib/home/metricsAdapter';
import { homeScopeOf } from '@/lib/home/scope';
import { SeasonBannerLoader } from '@/components/season/SeasonBannerLoader'; // season

export const dynamic = 'force-dynamic';

const STATUS_BADGE: Record<string, string> = {
  COMPLETED: 'badge-success',
  RUNNING: 'badge-info',
  QUEUED: 'badge-info',
  PREPARING: 'badge-neutral',
  PAUSED: 'badge-warning',
  PARTIALLY_FAILED: 'badge-warning',
  FAILED: 'badge-danger',
  CANCELLED: 'badge-neutral',
};

const n = (v: number) => v.toLocaleString('en-IN');

// The delivery funnel's slices, worst to best.
const FUNNEL_COLOR = { bounced: 'hsl(var(--destructive))', replied: 'hsl(var(--accent-to))', opened: 'hsl(var(--success))', delivered: 'hsl(var(--info))' } as const;

// The sending chart's colours: campaigns and Quick Send in the solid brand red (a half-transparent fill was 2.5:1 on white and
// 1.9:1 in dark, under the 3:1 a chart mark needs: VIS-09), Recruiter Bulk blue, follow-ups green.
const CAMPAIGN_COLOR = 'hsl(var(--primary))';
const RECRUITER_COLOR = 'hsl(var(--info))';
const FOLLOWUP_COLOR = 'hsl(var(--success))';

/** A colour key for the chart's legend; hovering it says how many different people and campaigns are behind the count. */
function Key({ color, title, children }: { color: string; title?: string; children: React.ReactNode }) {
  return (
    <span className="inline-flex items-center gap-1.5" title={title}>
      <span className="h-2 w-2 shrink-0 rounded-full" style={{ background: color }} />
      {children}
    </span>
  );
}

/** "153,438 emails · 151,343 recruiters · 50 sends" for a legend count's hover. */
function hoverText(emails: number, d: TrendDetail | undefined): string {
  const parts = [plural(emails, ['email', 'emails'])];
  if (d) parts.push(plural(d.counts.total.people, d.people), plural(d.counts.total.refs, d.refs));
  return `${parts.join(' · ')}. Click to see the details`;
}

/** §86/§140 dashboard — workspace numbers, FRT/ART, email chart, approvals, campaigns. */
export default async function DashboardPage({ searchParams }: { searchParams: { days?: string; scope?: string } }) {
  const session = await getOptionalSession();
  if (!session) redirect('/login');
  const workspaceId = session.workspaceId;
  const days = parseDays(searchParams.days, 30);
  // A Super Admin can switch from their own workspace to every workspace of the organization (?scope=org).
  // (Not while viewing as someone else: that dashboard is that person's workspace.)
  const canSeeOrg = session.role === 'SUPER_ADMIN' && !session.viewingAs;
  const orgView = canSeeOrg && (searchParams.scope === 'org' || !workspaceId);

  if (!workspaceId && !orgView) {
    return (
      <div className="p-6">
        <h1 className="font-heading text-2xl font-bold tracking-tight">Dashboard</h1>
        <p className="mt-2 text-sm text-muted-foreground">No workspace is attached to your account yet. Ask an administrator.</p>
      </div>
    );
  }

  const scope: Scope = orgView ? { organizationId: session.organizationId } : { workspaceId: workspaceId as string };
  const since = windowStart(days);
  const before = new Date(since.getTime() - (Date.now() - since.getTime()));
  // Every number below opens the rows it counted (components/drill/Drill.tsx → /api/drill), over the same window.
  const sinceIso = since.toISOString();
  const drill = (kind: string, title: string, params: Record<string, string | number | undefined> = {}, windowed = true, openHref?: string): DrillSpec => ({
    kind,
    title: windowed ? `${title} · last ${days} days` : title,
    params: { ...(orgView ? { scope: 'org' } : {}), ...(windowed ? { since: sinceIso } : {}), ...params },
    openHref,
  });

  // Admins also see the Recruiter Bulk Send emails and follow-ups on the sending chart (nobody else can open those sends).
  const canSeeRecruiter = session.role === 'SUPER_ADMIN' || session.role === 'ADMIN';
  const [t, replyNow, replyBefore, funnel, prevSent, series, batches, conversations, activity, approvals, rt, campaigns, tracking, recruiter, recruiterKpi] = await Promise.all([
    totals(scope, new Date(), since),
    // Replies and the reply rate: one cohort per channel (lib/metrics/replies.ts), this period and the one before it.
    repliesByChannel(scope, { from: since }, { includeRecruiter: canSeeRecruiter }),
    repliesByChannel(scope, { from: before, to: since }),
    campaignFunnel(scope, { from: since }),
    prisma.emailJob.count({ where: { ...jobScope(scope), status: 'SENT', sentAt: { gte: before, lt: since } } }),
    dailySeries(scope, days),
    prisma.batch.findMany({
      where: jobScope(scope),
      orderBy: { createdAt: 'desc' },
      take: 5,
      select: { id: true, label: true, status: true, total: true, sentCount: true, failedCount: true, createdAt: true, campaign: { select: { id: true, name: true } } },
    }),
    prisma.conversation.findMany({
      where: conversationScope(scope),
      orderBy: { lastMessageAt: { sort: 'desc', nulls: 'last' } },
      take: 5,
      select: { id: true, subject: true, recipientEmail: true, status: true, unread: true, lastMessageAt: true },
    }),
    prisma.auditLog.findMany({
      where: { organizationId: session.organizationId, actorId: session.viewingAs || orgView ? undefined : session.userId },
      orderBy: { createdAt: 'desc' },
      take: 8,
      select: { id: true, action: true, targetType: true, createdAt: true, actor: { select: { name: true } } },
    }),
    approvalStats(scope, days),
    // First response and answer rate on the human-inbound definition (lib/metrics/responseTimes.ts).
    responseTimes(scope, { from: since }),
    campaignPerformance(scope, 8),
    trackingStats(scope, since),
    canSeeRecruiter
      ? recruiterSentByDay(scope, days).catch((err) => {
          // The chart still shows campaigns if the Recruiter numbers cannot be read.
          console.error('[dashboard] recruiter series', err);
          return null;
        })
      : Promise.resolve(null),
    // The Recruiter Bulk Send row (recruiters emailed, delivered, OPENED, replied): the same numbers, counting rules and lists as Home.
    // The headline tiles above count Campaign and Quick Send mail only, so without this row a period with no campaign mail showed 0 opens
    // while thousands of Recruiter emails were being opened.
    canSeeRecruiter
      ? recruiterKpis(homeScopeOf(session, orgView), { from: since, to: new Date() }).catch((err) => {
          console.error('[dashboard] recruiter kpis', err);
          return null;
        })
      : Promise.resolve(null),
  ]);
  const asOf = new Date().toISOString();

  // "Emails opened" and "Open rate" count every email a person opened: Campaign and Quick Send mail plus (for admins) the Recruiter Bulk
  // Send individual copies with a counted reading, and the list behind them (drill kind `emails-opened`) holds both. A person who cannot
  // open Recruiter sends keeps the campaign-only number and list.
  const openedAll = tracking.uniqueOpens + (recruiterKpi?.openedRecruiters ?? 0);
  const deliveredAll = tracking.delivered + (recruiterKpi?.individualDelivered ?? 0);
  const openRateAll = recruiterKpi ? (deliveredAll > 0 ? Math.round((openedAll / deliveredAll) * 1000) / 10 : null) : tracking.openRate;
  const openedDrill = recruiterKpi ? drill('emails-opened', 'Emails a person opened', { until: asOf }) : drill('emails-sent', 'Emails a person opened', { outcome: 'opened' });

  // What a bar (and a legend count) says on hover besides the emails: different people, different campaigns / sends.
  const campaignDetail: TrendDetail = { counts: series.emailsDetail, people: ['person', 'people'], refs: ['campaign', 'campaigns'] };
  const recruiterDetail: TrendDetail | undefined = recruiter?.sendsDetail ? { counts: recruiter.sendsDetail, people: ['recruiter', 'recruiters'], refs: ['send', 'sends'] } : undefined;
  const followUpDetail: TrendDetail | undefined = recruiter?.followUpsDetail ? { counts: recruiter.followUpsDetail, people: ['recruiter', 'recruiters'], refs: ['follow-up', 'follow-ups'] } : undefined;

  const prev = { emailsSent: prevSent, replies: replyBefore.received.campaign };
  const replies = replyNow.received.campaign;
  const replyRate = replyNow.campaign.replyRate.rate;
  const prevReplyRate = replyBefore.campaign.replyRate.rate;
  const resolutionRate = t.resolutionRate !== null ? Math.round(t.resolutionRate * 100) : null;
  const firstName = session.viewingAs ? session.viewingAs.ownerName : session.name.split(' ')[0] ?? session.name;
  const today = new Date().toLocaleDateString('en-IN', { weekday: 'long', day: 'numeric', month: 'long', timeZone: 'Asia/Kolkata' });
  const todo = [t.unread ? `${n(t.unread)} unread repl${t.unread === 1 ? 'y' : 'ies'}` : null, t.followUpsDue ? `${n(t.followUpsDue)} follow-up${t.followUpsDue === 1 ? '' : 's'} due` : null].filter(Boolean);

  return (
    <div className="space-y-5 p-4 sm:p-6">
      {/* Header */}
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div>
          {session.viewingAs && <div className="eyebrow mb-2">{session.viewingAs.workspaceName}</div>}
          {orgView && <div className="eyebrow mb-2">Whole organization · every workspace</div>}
          {session.viewingAs ? <h1 className="font-heading text-[26px] font-bold tracking-tight sm:text-3xl">{firstName}&apos;s dashboard</h1> : <Greeting name={firstName} />}
          <p className="mt-1 text-sm text-faint">
            {today}
            {todo.length ? ` · ${todo.join(' · ')}` : ' · stay on top of sends, replies and approvals'}
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {canSeeOrg && (
            <Suspense fallback={null}>
              <ScopeFilter orgView={orgView} />
            </Suspense>
          )}
          <Suspense fallback={null}>
            <DayFilter current={days} />
          </Suspense>
          <Link href="/history" className="btn-secondary !py-1.5 text-sm">Activity log</Link>
          <Link href="/campaigns" className="btn-primary !py-1.5 text-sm">+ New campaign</Link>
        </div>
      </div>

      {/* season: the festive greeting (nothing outside 20 Dec to 4 Jan) */}
      <Suspense fallback={null}>
        <SeasonBannerLoader scope={scope} canSeeRecruiter={canSeeRecruiter} orgView={orgView} />
      </Suspense>

      {/* Row 1: highlight card · four headline numbers · email outcomes */}
      <Stagger className="grid gap-4 lg:grid-cols-12">
        <StaggerItem className="lg:col-span-4">
          <HeroCard
            label={`Campaign & Quick Send emails · last ${days} days`}
            value={n(t.emailsSent)}
            valueDrill={drill('emails-sent', 'Campaign & Quick Send emails sent')}
            pct={changePct(t.emailsSent, prev.emailsSent)}
            rows={[
              { label: 'Replies', value: n(replies), drill: drill('replies', 'Replies received', { channel: 'campaign' }, true, '/inbox') },
              { label: 'Reply rate', value: pct(replyRate), drill: drill('emails-sent', 'Emails that got a reply', { outcome: 'replied' }) },
            ]}
            actions={[
              { href: '/quick-send', label: 'Quick Send', icon: 'zap' },
              { href: '/inbox', label: 'Inbox', icon: 'inbox' },
            ]}
          />
        </StaggerItem>
        <StaggerItem className="grid grid-cols-2 gap-4 lg:col-span-4" lift={false}>
          <StatCard icon="reply" label="Replies received" value={n(replies)} pct={changePct(replies, prev.replies)} note={canSeeRecruiter ? `campaign & Quick Send · Recruiter Bulk: ${n(replyNow.received.recruiter)}` : 'campaign & Quick Send, vs the period before'} href="/inbox" drill={drill('replies', 'Replies received', { channel: 'campaign' })} />
          <StatCard icon="percent" label="Reply rate" value={pct(replyRate)} pct={replyRate !== null && prevReplyRate !== null ? Math.round((replyRate - prevReplyRate) * 1000) / 10 : undefined} note={`${n(replyNow.campaign.replied)} of ${n(replyNow.campaign.delivered)} delivered emails got a reply`} drill={drill('emails-sent', 'Emails that got a reply', { outcome: 'replied' })} />
          <StatCard icon="eye" label="Emails opened" value={n(openedAll)} note={recruiterKpi ? `Campaign & Quick Send ${n(tracking.uniqueOpens)} · Recruiter Bulk ${n(recruiterKpi.openedRecruiters)}` : tracking.openRate !== null ? `${tracking.openRate}% of delivered` : 'no delivered emails yet'} drill={openedDrill} />
          <StatCard icon="click" label="Emails clicked" value={n(tracking.uniqueClicks)} note={tracking.clickRate !== null ? `${tracking.clickRate}% of delivered` : 'no delivered emails yet'} drill={drill('emails-sent', 'Emails with a link clicked', { outcome: 'clicked' })} />
        </StaggerItem>
        <StaggerItem className="lg:col-span-4">
          <div className="panel h-full p-5">
            <div className="mb-3 flex items-baseline justify-between gap-2">
              <div>
                <div className="font-heading text-sm font-semibold text-foreground">Delivery funnel</div>
                <div className="text-xs text-faint">Where the {n(funnel.sent)} campaign &amp; Quick Send emails sent in the last {days} days ended up</div>
              </div>
              <Link href="/batches" className="text-xs text-faint hover:text-foreground">Batches</Link>
            </div>
            <Donut
              centerLabel="emails sent"
              slices={funnel.slices.map((sl) => ({
                label: sl.label,
                value: sl.value,
                color: FUNNEL_COLOR[sl.key],
                drill: drill('emails-sent', `${sl.label} · emails`, { outcome: sl.outcome }),
              }))}
            />
            <div className="mt-3 flex flex-wrap items-center gap-x-4 gap-y-1 border-t border-border-subtle pt-3 text-xs text-muted-foreground">
              <span>Not sent: <Drill spec={drill('emails-failed', 'Failed emails')}>{n(t.emailsFailed)}</Drill> failed</span>
              <span><Drill spec={drill('emails-pending', 'Queued emails', {}, false)}>{n(t.emailsPending)}</Drill> queued now</span>
            </div>
          </div>
        </StaggerItem>
      </Stagger>

      {/* Row 1b: Recruiter Bulk Send (admins only), the same row and counting rules as Home */}
      {recruiterKpi && (
        <Reveal>
          <RecruiterKpiRow k={recruiterKpi} win={{ from: since, to: new Date(asOf) }} scopeOrg={orgView} asOf={asOf} />
        </Reveal>
      )}

      {/* Row 2: sending trend · quick actions */}
      <Reveal className="grid gap-4 lg:grid-cols-12">
        <div className="panel p-5 lg:col-span-8">
          <div className="mb-2 flex flex-wrap items-start justify-between gap-2">
            <div>
              <div className="font-heading text-sm font-semibold text-foreground">{recruiter ? 'Campaign, Quick Send & Recruiter emails' : 'Campaign & Quick Send emails'}</div>
              {recruiter && (
                <div className="mt-1 flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-muted-foreground">
                  <Key color={CAMPAIGN_COLOR} title={hoverText(t.emailsSent, campaignDetail)}>
                    Campaign & Quick Send <Drill spec={drill('emails-sent', 'Campaign & Quick Send emails sent')} hint={hoverText(t.emailsSent, campaignDetail)}><span className="font-semibold text-foreground">{n(t.emailsSent)}</span></Drill>
                  </Key>
                  <Key color={RECRUITER_COLOR} title={hoverText(recruiter.sends, recruiterDetail)}>
                    Recruiter Bulk <Drill spec={drill('recruiter-emails-sent', 'Recruiter Bulk emails', { view: 'first' })} hint={hoverText(recruiter.sends, recruiterDetail)}><span className="font-semibold text-foreground">{n(recruiter.sends)}</span></Drill>
                  </Key>
                  <Key color={FOLLOWUP_COLOR} title={hoverText(recruiter.followUps, followUpDetail)}>
                    Recruiter follow-ups <Drill spec={drill('recruiter-emails-sent', 'Recruiter follow-up emails', { view: 'follow-up' })} hint={hoverText(recruiter.followUps, followUpDetail)}><span className="font-semibold text-foreground">{n(recruiter.followUps)}</span></Drill>
                  </Key>
                </div>
              )}
              <div className="mt-0.5 text-xs text-faint">
                {recruiter ? `Last ${days} days` : `${n(t.emailsSent)} in the last ${days} days`}
                {series.emailsByDay.length > 14 ? ', by week' : ', by day'}
                {series.failurePct === null ? '' : ` · ${series.failurePct}% ${recruiter ? 'campaign ' : ''}failure rate`}
              </div>
            </div>
            <Suspense fallback={null}>
              <DayFilter current={days} pillId="day-filter-chart" />
            </Suspense>
          </div>
          <BarTrend
            points={series.emailsByDay}
            height={230}
            label="Campaign & Quick Send"
            color={CAMPAIGN_COLOR}
            drill={drill('emails-sent', 'Emails sent', {}, false)}
            detail={campaignDetail}
            extras={
              recruiter
                ? [
                    { key: 'recruiter', label: 'Recruiter Bulk', color: RECRUITER_COLOR, points: recruiter.sendsByDay, drill: drill('recruiter-emails-sent', 'Recruiter Bulk emails', { view: 'first' }, false), detail: recruiterDetail },
                    { key: 'followUp', label: 'Recruiter follow-ups', color: FOLLOWUP_COLOR, points: recruiter.followUpsByDay, drill: drill('recruiter-emails-sent', 'Recruiter follow-up emails', { view: 'follow-up' }, false), detail: followUpDetail },
                  ]
                : []
            }
          />
        </div>
        <div className="panel p-5 lg:col-span-4">
          <div className="mb-3 font-heading text-sm font-semibold text-foreground">Quick actions</div>
          <div className="grid gap-2">
            <QuickAction href="/data" icon="database" label="Import data" desc="Paste, CSV or XLSX — never sends on import." />
            <QuickAction href="/templates" icon="pen" label="Create template" desc="Versioned, with variables and health checks." />
            <QuickAction href="/campaigns" icon="megaphone" label="Create campaign" desc="Dry run, review, approve, then send." />
            <QuickAction href="/automations" icon="workflow" label="Create automation" desc="Condition-driven follow-ups that stop on reply." />
          </div>
        </div>
      </Reveal>

      {/* Row 3: every other number */}
      <Stagger className="grid grid-cols-2 gap-4 sm:grid-cols-3 xl:grid-cols-6">
        <StaggerItem><StatCard icon="alert" label="Failed emails" value={n(t.emailsFailed)} tone={t.emailsFailed > 0 ? 'warn' : undefined} note={`last ${days} days`} href="/batches" drill={drill('emails-failed', 'Failed emails')} /></StaggerItem>
        <StaggerItem><StatCard icon="hourglass" label="Pending sends" value={n(t.emailsPending)} note="queued or sending" drill={drill('emails-pending', 'Pending sends', {}, false)} /></StaggerItem>
        <StaggerItem><StatCard icon="inbox" label="Unread" value={n(t.unread)} tone={t.unread > 0 ? 'warn' : undefined} note="conversations" href="/inbox?filter=unread" drill={drill('conversations', 'Unread conversations', { view: 'unread' }, false)} /></StaggerItem>
        <StaggerItem><StatCard icon="mail" label="Needs reply" value={n(t.openConversations)} tone={t.openConversations > 0 ? 'warn' : undefined} note="open or in progress (the Inbox Open list)" href="/inbox" drill={drill('conversations', 'Conversations that need a reply', { view: 'needs-reply' }, false)} /></StaggerItem>
        <StaggerItem><StatCard icon="hourglass" label="Awaiting reply" value={n(t.awaitingConversations)} note="we wrote, they have not answered" href="/inbox?filter=waiting" drill={drill('conversations', 'Conversations awaiting a reply', { view: 'awaiting-reply' }, false)} /></StaggerItem>
        <StaggerItem><StatCard icon="check" label="Resolution rate" value={resolutionRate !== null ? `${resolutionRate}%` : '—'} tone="good" note="of conversations a person wrote in" drill={drill('conversations', 'Resolved conversations', { view: 'resolved' }, false)} /></StaggerItem>
        <StaggerItem><StatCard icon="bell" label="Follow-ups due" value={n(t.followUpsDue)} tone={t.followUpsDue > 0 ? 'warn' : undefined} note="due now" drill={drill('follow-ups', 'Follow-ups due', {}, false)} /></StaggerItem>
        <StaggerItem><StatCard icon="timer" label="First response (median)" value={formatMinutes(rt.medianMinutes)} note={rt.answered ? `P90 ${formatMinutes(rt.p90Minutes)} · ${n(rt.answered)} answered` : 'nobody answered yet'} drill={drill('conversations', 'Conversations we answered', { view: 'responded' })} /></StaggerItem>
        <StaggerItem><StatCard icon="reply" label="Answer rate" value={pct(rt.answerRate.rate, 0)} note={`we answered ${n(rt.answered)} of ${n(rt.withHumanInbound)} people who wrote`} drill={drill('conversations', 'Conversations nobody has answered', { view: 'unanswered' })} /></StaggerItem>
        <StaggerItem><StatCard icon="inbox" label="People who wrote back" value={n(rt.withHumanInbound)} note="conversations with a real reply" drill={drill('conversations', 'Conversations a person wrote in', { view: 'with-inbound' })} /></StaggerItem>
        <StaggerItem><StatCard icon="eye" label="Open rate" value={openRateAll !== null ? `${openRateAll}%` : '—'} note={recruiterKpi ? `of delivered · Campaign & Quick Send ${tracking.openRate !== null ? `${tracking.openRate}%` : '—'} · Recruiter Bulk ${recruiterKpi.openedPct !== null ? `${recruiterKpi.openedPct}%` : '—'}` : 'of delivered emails'} drill={openedDrill} /></StaggerItem>
        <StaggerItem><StatCard icon="click" label="Click rate" value={tracking.clickRate !== null ? `${tracking.clickRate}%` : '—'} note="of delivered emails" drill={drill('emails-sent', 'Emails with a link clicked', { outcome: 'clicked' })} /></StaggerItem>
        <StaggerItem><StatCard icon="unsub" label="Unsubscribes" value={n(tracking.unsubscribes)} tone={tracking.unsubscribes > 0 ? 'warn' : undefined} note={`people who opted out, last ${days} days`} href="/suppressions" drill={drill('suppressions', 'People who unsubscribed', { view: 'unsubscribed' })} /></StaggerItem>
        <StaggerItem><StatCard icon="alert" label="Bounced addresses blocked" value={n(tracking.bouncedBlocked)} note={`last ${days} days`} href="/suppressions" drill={drill('suppressions', 'Bounced addresses blocked', { view: 'bounced-blocked' })} /></StaggerItem>
      </Stagger>

      <DefinitionChanges page="dashboard" />

      {/* Approvals */}
      <Reveal>
        <div className="panel p-5">
          <div className="mb-3 flex flex-wrap items-baseline justify-between gap-2">
            <div className="font-heading text-sm font-semibold text-foreground">Campaign approvals · last {days} days</div>
            <div className="flex flex-wrap gap-3 text-xs text-muted-foreground">
              <span><Drill spec={drill('approvals', 'Campaigns waiting for approval', { view: 'pending' }, false, '/approvals')} className="font-semibold text-warning">{approvals.pending}</Drill> pending{approvals.oldestPendingHours !== null ? ` (oldest ${approvals.oldestPendingHours} h)` : ''}</span>
              <span><Drill spec={drill('approvals', 'Approved campaigns', { view: 'approved' })} className="font-semibold text-success">{approvals.approved}</Drill> approved</span>
              <span><Drill spec={drill('approvals', 'Rejected campaigns', { view: 'rejected' })} className="font-semibold text-destructive">{approvals.rejected}</Drill> rejected</span>
              {approvals.medianWaitHours !== null && <span>median wait {approvals.medianWaitHours} h</span>}
              {(session.role === 'ADMIN' || session.role === 'SUPER_ADMIN') && <Link href="/approvals" className="font-medium text-foreground hover:underline">Open approvals</Link>}
            </div>
          </div>
          <ApprovalsChart series={approvals.byDay} height={160} />
        </div>
      </Reveal>

      {/* Campaign performance */}
      {campaigns.length > 0 && (
        <Reveal>
          <div className="panel overflow-hidden">
            <div className="flex items-center justify-between px-5 py-4">
              <div className="font-heading text-sm font-semibold text-foreground">Campaign performance</div>
              <Link href="/campaigns" className="text-xs text-faint hover:text-foreground">View all</Link>
            </div>
            <div className="overflow-x-auto">
              <table className="w-full min-w-[720px] text-sm">
                <thead className="text-left text-[11px] uppercase tracking-wide text-faint">
                  <tr className="border-y border-border-subtle">
                    <th className="px-5 py-2 font-medium">Campaign</th>
                    <th className="px-4 py-2 font-medium">Status</th>
                    <th className="px-4 py-2 text-right font-medium">Sent</th>
                    <th className="px-4 py-2 text-right font-medium" title="Delivered emails a person opened, once per email">Opened</th>
                    <th className="px-4 py-2 text-right font-medium" title="Delivered emails a person clicked a link in, once per email">Clicked</th>
                    <th className="px-4 py-2 text-right font-medium" title="Delivered emails with a reply in their thread">Replied</th>
                    <th className="px-4 py-2 text-right font-medium">Failed</th>
                    <th className="px-5 py-2 text-right font-medium">Failure %</th>
                  </tr>
                </thead>
                <tbody>
                  {campaigns.map((c) => (
                    <tr key={c.id} className="border-b border-border-subtle transition-colors last:border-0 hover:bg-elevated/60">
                      <td className="px-5 py-2.5">
                        <Link href={`/campaigns/${c.id}`} className="font-medium text-foreground hover:underline">{c.name}</Link>
                        <div className="text-xs text-faint">{c.workspaceName}</div>
                      </td>
                      <td className="px-4 py-2.5"><span className={`badge rounded-full ${STATUS_BADGE[c.status] ?? 'badge-neutral'}`}>{c.status.replace(/_/g, ' ').toLowerCase()}</span></td>
                      <td className="px-4 py-2.5 text-right">{c.sent > 0 ? <Drill spec={drill('emails-sent', `${c.name} · emails sent`, { campaignId: c.id }, false, `/campaigns/${c.id}`)}>{n(c.sent)}</Drill> : n(c.sent)}</td>
                      <td className="px-4 py-2.5 text-right text-muted-foreground">
                        {c.opens > 0 ? <span title={`${c.openRate ?? 0}% of ${n(c.delivered)} delivered · ${n(c.totalOpens)} total opens including repeats`}><Drill spec={drill('emails-sent', `${c.name} · emails opened`, { campaignId: c.id, outcome: 'opened' }, false, `/campaigns/${c.id}`)}>{n(c.opens)}</Drill>{c.openRate !== null && <>{' '}<span className="ml-1 text-xs text-faint">{c.openRate}%</span></>}</span> : '—'}
                      </td>
                      <td className="px-4 py-2.5 text-right text-muted-foreground">
                        {c.clicks > 0 ? <span title={`${c.clickRate ?? 0}% of ${n(c.delivered)} delivered`}><Drill spec={drill('emails-sent', `${c.name} · emails with a link clicked`, { campaignId: c.id, outcome: 'clicked' }, false, `/campaigns/${c.id}`)}>{n(c.clicks)}</Drill>{c.clickRate !== null && <>{' '}<span className="ml-1 text-xs text-faint">{c.clickRate}%</span></>}</span> : '—'}
                      </td>
                      <td className="px-4 py-2.5 text-right text-muted-foreground">
                        {c.replied > 0 ? <span title={`${c.replyRate ?? 0}% of ${n(c.delivered)} delivered`}><Drill spec={drill('emails-sent', `${c.name} · emails that got a reply`, { campaignId: c.id, outcome: 'replied' }, false, `/campaigns/${c.id}`)}>{n(c.replied)}</Drill>{c.replyRate !== null && <>{' '}<span className="ml-1 text-xs text-faint">{c.replyRate}%</span></>}</span> : '—'}
                      </td>
                      <td className={`px-4 py-2.5 text-right ${c.failed > 0 ? 'text-warning' : ''}`}>{c.failed > 0 ? <Drill spec={drill('emails-failed', `${c.name} · failed emails`, { campaignId: c.id }, false, `/campaigns/${c.id}`)}>{c.failed}</Drill> : c.failed}</td>
                      <td className={`px-5 py-2.5 text-right ${c.failurePct !== null && c.failurePct > 5 ? 'font-medium text-destructive' : 'text-muted-foreground'}`}>{c.failurePct !== null && c.failed > 0 ? <Drill spec={drill('emails-failed', `${c.name} · failed emails`, { campaignId: c.id }, false, `/campaigns/${c.id}`)}>{c.failurePct}%</Drill> : c.failurePct !== null ? `${c.failurePct}%` : '—'}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        </Reveal>
      )}

      {/* Recent */}
      <Stagger className="grid gap-4 lg:grid-cols-3">
        <StaggerItem lift={false}>
          <Card title="Recent batches" href="/batches">
            {batches.length === 0 ? (
              <Empty>No batches yet — send a campaign to see them here.</Empty>
            ) : (
              <ul className="divide-y divide-border-subtle">
                {batches.map((b) => (
                  <li key={b.id} className="flex items-center justify-between gap-3 px-5 py-2.5 text-sm">
                    <div className="min-w-0">
                      <Link href={`/campaigns/${b.campaign.id}`} className="block truncate font-medium text-foreground hover:underline">{b.campaign.name}</Link>
                      <div className="text-xs text-faint">{b.label} · <Drill spec={drill('emails-sent', `${b.campaign.name} · ${b.label} · sent`, { batchId: b.id }, false, `/campaigns/${b.campaign.id}`)}>{b.sentCount}</Drill>/{b.total} sent{b.failedCount ? <> · <Drill spec={drill('emails-failed', `${b.campaign.name} · ${b.label} · failed`, { batchId: b.id }, false, `/campaigns/${b.campaign.id}`)}>{b.failedCount}</Drill> failed</> : ''}</div>
                    </div>
                    <span className={`badge rounded-full ${STATUS_BADGE[b.status] ?? 'badge-neutral'}`}>{b.status.replace(/_/g, ' ').toLowerCase()}</span>
                  </li>
                ))}
              </ul>
            )}
          </Card>
        </StaggerItem>
        <StaggerItem lift={false}>
          <Card title="Recent conversations" href="/inbox">
            {conversations.length === 0 ? (
              <Empty>No conversations yet — replies land here after Gmail sync.</Empty>
            ) : (
              <ul className="divide-y divide-border-subtle">
                {conversations.map((c) => (
                  <li key={c.id} className="flex items-center gap-3 px-5 py-2.5 text-sm">
                    <Avatar email={c.recipientEmail} size={30} />
                    <div className="min-w-0 flex-1">
                    <Link href={`/inbox/${c.id}`} className="flex items-center gap-2 text-foreground hover:underline">
                      {c.unread && <span className="h-2 w-2 shrink-0 rounded-full bg-gradient-to-br from-accent-from to-accent-to" aria-label="unread" />}
                      <span className={`truncate ${c.unread ? 'font-semibold' : ''}`}>{c.subject || '(no subject)'}</span>
                    </Link>
                    <div className="truncate text-xs text-faint">{c.recipientEmail} · {c.status.replace(/_/g, ' ').toLowerCase()}</div>
                    </div>
                  </li>
                ))}
              </ul>
            )}
          </Card>
        </StaggerItem>
        <StaggerItem lift={false}>
          <Card title="Recent activity" href="/history">
            {activity.length === 0 ? (
              <Empty>Nothing audited yet.</Empty>
            ) : (
              <ul className="divide-y divide-border-subtle">
                {activity.map((a) => (
                  <li key={a.id} className="px-5 py-2.5 text-sm">
                    <div className="truncate">
                      <span className="font-medium text-foreground">{a.action.replace(/_/g, ' ').toLowerCase()}</span>
                      {a.targetType && <span className="text-muted-foreground"> · {a.targetType}</span>}
                    </div>
                    <div className="text-xs text-faint">{a.actor?.name ?? 'system'} · {a.createdAt.toLocaleString('en-IN', { dateStyle: 'medium', timeStyle: 'short', timeZone: 'Asia/Kolkata' })}</div>
                  </li>
                ))}
              </ul>
            )}
          </Card>
        </StaggerItem>
      </Stagger>

      {/* What needs you today: the same exceptions strip as on Home (DASH-10). It sits below the dashboard on purpose:
          the numbers come first, the list of things to look at follows. Home still opens on it. */}
      <Suspense fallback={null}>
        <ExceptionsLoader orgView={orgView} />
      </Suspense>
    </div>
  );
}

function Card({ title, href, children }: { title: string; href: string; children: React.ReactNode }) {
  return (
    <div className="panel h-full overflow-hidden">
      <div className="flex items-center justify-between px-5 py-4">
        <div className="font-heading text-sm font-semibold text-foreground">{title}</div>
        <Link href={href} className="text-xs text-faint hover:text-foreground">View all</Link>
      </div>
      <div className="border-t border-border-subtle">{children}</div>
    </div>
  );
}

function Empty({ children }: { children: React.ReactNode }) {
  return <p className="px-5 py-6 text-sm text-muted-foreground">{children}</p>;
}
