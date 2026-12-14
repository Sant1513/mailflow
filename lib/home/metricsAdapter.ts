import { FOLLOW_UP_AFTER_DAYS, followUpCount, individualDelivered, openedRecipients, repliedCount } from '@/lib/home/recruiterRows';
import type { Channel, TimeWindow } from '@/lib/home/filters';
import { canSeeRecruiter, metricScopeOf, type HomeScope } from '@/lib/home/scope';
import { channelsFor, cohortTotals, type ChannelTotals, type SendChannel } from '@/lib/home/cohort';
import { ratePct } from '@/lib/home/thresholds';
import { campaignEngagement, type EngagementChannel } from '@/lib/metrics/engagement';
import { repliesByChannel } from '@/lib/metrics/replies';

/**
 * THE ONE FILE that connects Home to the numbers. Opened and Replied come from the metric dictionary (lib/metrics, package B), the
 * same functions the Dashboard, Reports and Deliverability call; the send cohort (sent, people, bounced, delivered, unsubscribed) is
 * lib/home/cohort.ts, whose bounce rule is the dictionary's. The UI only sees the shapes below.
 *
 *   Opened   lib/metrics/engagement.ts campaignEngagement(): emails SENT in the window that were delivered and opened by a person
 *            (not a scanner, at least 60 s after the send), ÷ delivered. Campaign and Quick Send can be told apart.
 *   Replies  lib/metrics/replies.ts repliesByChannel().received: human reply messages received in the window, split mail / Recruiter.
 *            Campaign and Quick Send replies cannot be separated (a Conversation has no campaignId), so they are always counted together.
 *   Recruiter row  Opened is the counted-reading rule of lib/recruiterSend/openStats.ts (the one the Recruiter pages use); Replied is
 *            the dictionary's one Recruiter "Replied" (lib/metrics/recruiter.ts): delivered recruiters whose own address wrote back,
 *            one per recruiter per message, ÷ delivered. Same number as the Recruiter pages and /reports/outreach for the same send.
 */

const num = (v: unknown): number => Number(v ?? 0);

export interface KpiSnapshot {
  channel: Channel;
  channels: SendChannel[];
  /** Different people emailed in the window. */
  people: number;
  /** One per person per send (campaign emails; recruiters emailed). Rates divide by this. */
  sends: number;
  bounced: number;
  delivered: number;
  deliveredPct: number | null;
  bouncedPct: number | null;
  /** People who opted out after being emailed in the window. */
  unsubscribed: number;
  unsubscribedPct: number | null;
  /** Delivered emails a person opened (campaign and Quick Send), and the share of delivered emails. */
  opened: KpiCount & { pct: number | null };
  /** Human reply messages received in the window. */
  replied: KpiCount;
}

export interface KpiCount {
  count: number;
  /** One line: what is counted. */
  basis: string;
  /** Set when the number cannot be shown for the chosen channel. */
  unavailable?: string;
}

// ── the dictionary's Opened and Replied, for the Home window ─────────────────────────────────

const ENGAGEMENT_OF: Record<SendChannel, EngagementChannel | null> = { campaign: 'CAMPAIGN', quick: 'QUICK_SEND', recruiter: null };

/** Opened (lib/metrics/engagement.ts): delivered emails sent in the window that a person opened ≥ 60 s after the send, ÷ delivered. */
export async function openedFromDictionary(scope: HomeScope, win: TimeWindow, channels: SendChannel[]): Promise<KpiCount & { pct: number | null }> {
  const mail = channels.filter((c) => c !== 'recruiter');
  const basis = 'Delivered campaign and Quick Send emails that a person opened (not a link scanner, not within a minute of sending), divided by delivered emails.';
  if (!mail.length) return { count: 0, pct: null, basis, unavailable: 'Recruiter opens are shown in the Recruiter row below.' };
  const wanted = mail.map((c) => ENGAGEMENT_OF[c]!);
  const e = await campaignEngagement(metricScopeOf(scope), { from: win.from, to: win.to }, wanted.length === 2 ? {} : { channels: wanted });
  return { count: e.opened, pct: e.openRate.rate === null ? null : Math.round(e.openRate.rate * 1000) / 10, basis };
}

/** Replies received (lib/metrics/replies.ts): the same function the Dashboard's "Replies received" tile uses, split mail / Recruiter. */
export async function repliedFromDictionary(scope: HomeScope, win: TimeWindow, channels: SendChannel[]): Promise<KpiCount> {
  const basis = 'Human replies received in the period (not out-of-office, auto-replies or bounces), as the Dashboard counts them.';
  const mail = channels.some((c) => c !== 'recruiter');
  const recruiter = channels.includes('recruiter');
  if (!mail && !recruiter) return { count: 0, basis };
  const r = await repliesByChannel(metricScopeOf(scope), { from: win.from, to: win.to }, { includeRecruiter: recruiter });
  const count = (mail ? r.received.campaign : 0) + (recruiter ? r.received.recruiter : 0);
  const single = channels.length === 1 && channels[0] !== 'recruiter';
  return { count, basis: single ? `${basis} Campaign and Quick Send replies cannot be told apart: this is both.` : basis };
}

// ── the KPI row ───────────────────────────────────────────────────────────────────────────

export async function kpiSnapshot(scope: HomeScope, win: TimeWindow, channel: Channel): Promise<KpiSnapshot> {
  const channels = channelsFor(channel, scope);
  const totals = await cohortTotals(scope, win, channels);
  const t = totals.all;
  const [opened, replied] = await Promise.all([openedFromDictionary(scope, win, channels), repliedFromDictionary(scope, win, channels)]);
  const delivered = t.sends - t.bounced;
  return {
    channel,
    channels,
    people: t.people,
    sends: t.sends,
    bounced: t.bounced,
    delivered,
    deliveredPct: ratePct(delivered, t.sends),
    bouncedPct: ratePct(t.bounced, t.sends),
    unsubscribed: t.unsubscribedPeople,
    unsubscribedPct: ratePct(t.unsubscribedPeople, t.people),
    opened,
    replied,
  };
}

// ── Recruiter KPI row ─────────────────────────────────────────────────────────────────────

export interface RecruiterKpis {
  /** Different recruiters emailed (cohort: SENT or BOUNCED later). */
  people: number;
  sends: number;
  bounced: number;
  delivered: number;
  deliveredPct: number | null;
  /** Recruiters (individual copies) with a counted reading, and the delivered individual copies it is measured against. */
  openedRecruiters: number;
  individualDelivered: number;
  openedPct: number | null;
  /** Recruiters who replied: delivered, and the address that was emailed wrote back (the dictionary's one definition; a colleague's address is not counted). */
  replied: number;
  repliedPct: number | null;
  /** First-round recruiters with no reply, not bounced, sent 3+ days ago and not yet followed up. */
  followUpCandidates: number;
  /** Scope notes printed under the row. */
  notes: string[];
}

export { FOLLOW_UP_AFTER_DAYS };

export async function recruiterKpis(scope: HomeScope, win: TimeWindow, now = new Date()): Promise<RecruiterKpis | null> {
  if (!canSeeRecruiter(scope)) return null;
  // Each count shares its query with the list behind it (lib/home/recruiterRows.ts → drill kind home-recruiter).
  const [totals, opened, individual, replied, candidates] = await Promise.all([
    cohortTotals(scope, win, ['recruiter']),
    openedRecipients(scope, win),
    individualDelivered(scope, win),
    repliedCount(scope, win),
    followUpCount(scope, win, now),
  ]);
  const t = totals.byChannel.recruiter;
  const delivered = t.sends - t.bounced;
  return {
    people: t.people,
    sends: t.sends,
    bounced: t.bounced,
    delivered,
    deliveredPct: ratePct(delivered, t.sends),
    openedRecruiters: opened.length,
    individualDelivered: individual,
    openedPct: ratePct(opened.length, individual),
    replied,
    repliedPct: ratePct(replied, delivered),
    followUpCandidates: candidates,
    notes: [
      'Opened counts recruiters who got an individual copy, by the same counted-reading rule as the Recruiter pages (a Bcc message is one email for up to 250 people, so it has no one to count).',
      'Recruiters who replied counts delivered recruiters whose own address wrote back, out of those delivered, the same count as the Recruiter pages and the Outreach report. A reply from a colleague or an alias is not counted here (it is in the Inbox).',
    ],
  };
}

/** Change of a count between two windows, for the pills. */
export interface KpiPair {
  current: KpiSnapshot;
  previous: KpiSnapshot | null;
}

export async function kpiPair(scope: HomeScope, win: TimeWindow, prev: TimeWindow | null, channel: Channel): Promise<KpiPair> {
  const [current, previous] = await Promise.all([kpiSnapshot(scope, win, channel), prev ? kpiSnapshot(scope, prev, channel) : Promise.resolve(null)]);
  return { current, previous };
}

export type { ChannelTotals };
