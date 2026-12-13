import { StatCard } from '@/components/dashboard/Widgets';
import type { DrillSpec } from '@/components/drill/Drill';
import { istDate } from '@/components/home/format';
import { fmtInt, fmtPct } from '@/components/home/format';
import { deltaPct, deltaPoints, type Channel, type TimeWindow } from '@/lib/home/filters';
import { homeDrillParams, type HomeMetric } from '@/lib/home/drillParams';
import type { KpiPair, RecruiterKpis } from '@/lib/home/metricsAdapter';
import { FOLLOW_UP_AFTER_DAYS } from '@/lib/home/recruiterRows';
import { bounceLevel } from '@/lib/home/thresholds';

/**
 * The Home KPI rows. Every tile is a count over the send cohort (lib/home/cohort.ts) or the metric dictionary's Opened / Replies received, except the Recruiter Replied tile, which says it is provisional,
 * and every tile opens the list it counted (drill kinds home-cohort, home-replies, emails-sent, home-recruiter). The change pills
 * compare with the period chosen in the filter bar, counted the same way.
 */
interface Props {
  pair: KpiPair;
  channel: Channel;
  win: TimeWindow;
  scopeOrg: boolean;
  asOf: string;
}

export function KpiRow({ pair, channel, win, scopeOrg }: Props) {
  const { current: k, previous: p } = pair;
  const dr = (kind: string, title: string, params: Record<string, string | boolean | undefined>, openHref?: string): DrillSpec => ({ kind, title, params, openHref });
  const cohort = (metric: HomeMetric, title: string): DrillSpec => dr('home-cohort', title, homeDrillParams({ metric, channel, from: win.from, to: win.to, scopeOrg }));
  const mailOnly = k.channels.some((c) => c !== 'recruiter');
  const level = bounceLevel(k.bounced, k.sends);
  const span = `${istDate(win.from)} to ${istDate(new Date(win.to.getTime() - 1))}`;
  const range = { since: win.from.toISOString(), until: win.to.toISOString(), scope: scopeOrg ? 'org' : undefined };
  // One mail channel in view opens that channel's emails; both (or All) open every campaign and Quick Send email.
  const openedChannel = channel === 'campaign' ? 'CAMPAIGN' : channel === 'quick' ? 'QUICK_SEND' : undefined;

  return (
    <div className="grid grid-cols-2 gap-4 lg:grid-cols-4 xl:grid-cols-7" data-testid="kpi-row">
      <StatCard icon="send" label="Emails sent" value={fmtInt(k.sends)} pct={p ? deltaPct(k.sends, p.sends) : undefined} note={p ? 'vs the comparison period' : 'one per person per send'} drill={cohort('sent', `Emails sent · ${span}`)} />
      <StatCard icon="mail" label="People emailed" value={fmtInt(k.people)} pct={p ? deltaPct(k.people, p.people) : undefined} note="different people" drill={cohort('people', `People emailed · ${span}`)} />
      <StatCard
        icon="check"
        label="Delivered"
        value={fmtPct(k.deliveredPct)}
        pct={p ? deltaPoints(k.deliveredPct, p.deliveredPct) : undefined}
        note={`${fmtInt(k.delivered)} of ${fmtInt(k.sends)} emails not bounced`}
        tone={k.deliveredPct !== null && k.deliveredPct >= 98 ? 'good' : undefined}
        drill={cohort('delivered', `Delivered · ${span}`)}
      />
      <StatCard
        icon="alert"
        label="Bounced"
        value={fmtInt(k.bounced)}
        pct={p ? deltaPct(k.bounced, p.bounced) : undefined}
        invert
        note={k.bouncedPct === null ? 'too few sends for a rate' : `${fmtPct(k.bouncedPct)} of emails sent`}
        tone={level === 'high' || level === 'rest' ? 'warn' : undefined}
        drill={cohort('bounced', `Bounced · ${span}`)}
      />
      <StatCard icon="unsub" label="Unsubscribed" value={fmtInt(k.unsubscribed)} pct={p ? deltaPct(k.unsubscribed, p.unsubscribed) : undefined} invert note={k.unsubscribedPct === null ? 'people who opted out after being emailed' : `${fmtPct(k.unsubscribedPct)} of people emailed`} drill={cohort('unsub', `Unsubscribed · ${span}`)} />
      {mailOnly && (
        <StatCard
          icon="eye"
          label="Opened"
          value={fmtInt(k.opened.count)}
          pct={p ? deltaPct(k.opened.count, p.opened.count) : undefined}
          note={`${k.opened.pct === null ? '' : `${fmtPct(k.opened.pct)} of delivered emails · `}a person opened, scanners left out`}
          drill={dr('emails-sent', `Emails a person opened · ${span}`, { ...range, outcome: 'opened', channel: openedChannel })}
        />
      )}
      {(mailOnly || channel === 'recruiter') && (
        <StatCard
          icon="reply"
          label="Replies received"
          value={fmtInt(k.replied.count)}
          pct={p ? deltaPct(k.replied.count, p.replied.count) : undefined}
          note={channel === 'campaign' || channel === 'quick' ? 'human replies · campaigns and Quick Send together' : 'human replies received'}
          drill={dr('home-replies', `Replies received · ${span}`, { ...range, channel }, '/inbox')}
        />
      )}
    </div>
  );
}

export function RecruiterKpiRow({ k, win, scopeOrg, asOf }: { k: RecruiterKpis; win: TimeWindow; scopeOrg: boolean; asOf: string }) {
  const span = `${istDate(win.from)} to ${istDate(new Date(win.to.getTime() - 1))}`;
  const range = { since: win.from.toISOString(), until: win.to.toISOString(), scope: scopeOrg ? 'org' : undefined, asOf };
  const cohort = (metric: HomeMetric, title: string): DrillSpec => ({ kind: 'home-cohort', title, params: homeDrillParams({ metric, channel: 'recruiter', from: win.from, to: win.to, scopeOrg }) });
  const rec = (metric: 'opened' | 'replied' | 'followup', title: string, openHref?: string): DrillSpec => ({ kind: 'home-recruiter', title, params: { ...range, metric }, openHref });
  return (
    <section aria-labelledby="recruiter-kpi-title" data-testid="recruiter-kpis">
      <div className="mb-2 flex flex-wrap items-baseline justify-between gap-2">
        <h2 id="recruiter-kpi-title" className="font-heading text-base font-semibold text-foreground">
          Recruiter Bulk Send
        </h2>
        <span className="text-xs text-faint">Admins only · {span}</span>
      </div>
      <div className="grid grid-cols-2 gap-4 lg:grid-cols-5">
        <StatCard icon="mail" label="Recruiters emailed" value={fmtInt(k.people)} note={`${fmtInt(k.sends)} emails sent`} href="/recruiter-send" drill={cohort('people', `Recruiters emailed · ${span}`)} />
        <StatCard icon="check" label="Delivered" value={fmtPct(k.deliveredPct)} note={`${fmtInt(k.delivered)} of ${fmtInt(k.sends)} not bounced`} drill={cohort('delivered', `Recruiter emails delivered · ${span}`)} />
        <StatCard icon="eye" label="Opened" value={fmtInt(k.openedRecruiters)} note={`${k.openedPct === null ? '' : `${fmtPct(k.openedPct)} of `}${fmtInt(k.individualDelivered)} individual copies delivered`} drill={rec('opened', `Recruiters who opened · ${span}`)} />
        <StatCard icon="reply" label="Replied (provisional)" value={fmtInt(k.replied)} note={k.repliedPct === null ? 'recruiters who answered' : `${fmtPct(k.repliedPct)} of recruiters emailed`} drill={rec('replied', `Recruiters who replied · ${span}`)} />
        <StatCard icon="clock" label="Due a follow-up" value={fmtInt(k.followUpCandidates)} tone={k.followUpCandidates > 0 ? 'warn' : undefined} note={`no reply after ${FOLLOW_UP_AFTER_DAYS}+ days`} href="/recruiter-send" drill={rec('followup', `Recruiters due a follow-up · ${span}`, '/recruiter-send')} />
      </div>
      <ul className="mt-2 space-y-0.5 text-[11px] text-faint">
        {k.notes.map((t) => (
          <li key={t}>{t}</li>
        ))}
      </ul>
    </section>
  );
}
