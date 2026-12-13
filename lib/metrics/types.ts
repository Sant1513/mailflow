import type { Scope } from '@/lib/analytics/metrics';

/**
 * Shared vocabulary of the metric dictionary (lib/metrics, doc 04 of the dashboard audit).
 *
 * Every number MailFlow shows about sending, bouncing, opening, replying and answering is one function
 * in this folder. Tiles, charts, drills, exports and reports call the same function (or the same SQL
 * fragment it exports), so "tile = drill = independent SQL" holds by construction and a test
 * (tests/metrics/*.test.ts, run against a scratch Postgres) checks it.
 */

/** Whose numbers: one workspace, or the whole organisation (Super Admin). */
export type MetricScope = Scope;

/**
 * The period a number covers, as UTC instants, half-open: from <= t < to. Either end may be left out
 * (open). What `t` is depends on the metric and is part of its definition: the SEND time for send
 * cohorts (emails sent, delivered, opened, replied, bounced), the RECEIVE time for replies counted
 * as messages, the CREATION time for suppression rows.
 */
export interface MetricWindow {
  from?: Date;
  to?: Date;
}

/** Which product sent the mail. Quick Send is a campaign with a marker description (lib/quickSend/stats.ts). */
export type SendChannel = 'CAMPAIGN' | 'QUICK_SEND' | 'RECRUITER';

/** A count and the cohort it was taken from, so a rate can never leave its own denominator. */
export interface Rated {
  count: number;
  /** The cohort the rate divides by (delivered unless stated). */
  of: number;
  /** count / of as a fraction 0..1, null when the cohort is empty. Never above 1. */
  rate: number | null;
}

/** A rate that cannot exceed 100% because the numerator is a subset of the denominator. */
export function rated(count: number, of: number): Rated {
  const c = Math.max(0, Math.min(count, of));
  return { count: c, of, rate: of > 0 ? c / of : null };
}

/** A fraction as a percentage string ("21.6%"), or "—" for none. */
export function pct(rate: number | null, digits = 1): string {
  return rate === null ? '—' : `${(rate * 100).toFixed(digits).replace(/\.0+$/, '')}%`;
}

/** The IST date a definition last changed on, shown next to every number that moved (doc 06 rule 6). */
export const DEFINITIONS_CHANGED_ON = '14 Dec 2026';
