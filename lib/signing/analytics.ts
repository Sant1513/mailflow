/**
 * Signing analytics (Documents → Analytics): one place for what each tile counts, so the tile,
 * the list behind it (lib/analytics/drill.ts) and the numbers in the tests cannot drift apart.
 *
 * Definitions (changed 14 Dec 2026, audit findings ADM-05 and ADM-06):
 *  - Total sent  = every request that left Draft (voided ones included, as before).
 *  - Viewed      = requests the signer opened (`viewedAt` set). Before this it counted only requests
 *                  still in the VIEWED status, which is empty once they are signed, so it read 0.
 *  - Sign rate   = signed ÷ (sent − voided). A request the sender cancelled can no longer be signed,
 *                  so it is not counted against the rate; expired ones are (they were not signed in time).
 *  - Time to sign = median (and mean) of sentAt → signedAt, shown in the unit that fits (min, h, days).
 *  - Trend       = the last 30 India calendar days including today (it used UTC days ending 24 h ago).
 */
import type { Prisma } from '@prisma/client';
import { bucketByDay, type DayPoint } from '@/lib/analytics/series';

export const SIGNING_DEFINITION_CHANGED_ON = '14 Dec 2026';

export interface SigningRow {
  status: string;
  sentAt: Date | null;
  viewedAt: Date | null;
  signedAt: Date | null;
}

export interface SigningTotals {
  sent: number;
  viewed: number;
  signed: number;
  expired: number;
  voided: number;
  /** The sign-rate denominator: sent − voided. */
  eligible: number;
}

export function signingTotals(rows: readonly SigningRow[]): SigningTotals {
  const sentRows = rows.filter((r) => r.status !== 'DRAFT');
  const voided = sentRows.filter((r) => r.status === 'VOIDED').length;
  return {
    sent: sentRows.length,
    viewed: sentRows.filter((r) => r.viewedAt !== null).length,
    signed: sentRows.filter((r) => r.status === 'SIGNED').length,
    expired: sentRows.filter((r) => r.status === 'EXPIRED').length,
    voided,
    eligible: sentRows.length - voided,
  };
}

/** Whole-number percent of the eligible requests that were signed; 0 when nothing is eligible. */
export function signRatePct(t: Pick<SigningTotals, 'signed' | 'eligible'>): number {
  return t.eligible > 0 ? Math.round((t.signed / t.eligible) * 100) : 0;
}

export interface TimeToSign {
  medianMs: number | null;
  avgMs: number | null;
  /** How many signed requests the figures are built from. */
  sample: number;
}

/** sentAt → signedAt for signed requests that have both stamps in order. */
export function timeToSign(rows: readonly SigningRow[]): TimeToSign {
  const spans = rows
    .filter((r) => r.status === 'SIGNED' && r.signedAt && r.sentAt && r.signedAt.getTime() >= r.sentAt.getTime())
    .map((r) => r.signedAt!.getTime() - r.sentAt!.getTime())
    .sort((a, b) => a - b);
  if (spans.length === 0) return { medianMs: null, avgMs: null, sample: 0 };
  const mid = Math.floor(spans.length / 2);
  const median = spans.length % 2 ? spans[mid]! : (spans[mid - 1]! + spans[mid]!) / 2;
  return { medianMs: Math.round(median), avgMs: Math.round(spans.reduce((s, v) => s + v, 0) / spans.length), sample: spans.length };
}

/** "45 s", "3 min", "2.5 h", "1.4 days": the unit that fits the size, not always days. */
export function formatTimeToSign(ms: number | null | undefined): string {
  if (ms === null || ms === undefined || !Number.isFinite(ms)) return '—';
  const round1 = (n: number) => String(Math.round(n * 10) / 10);
  if (ms < 60_000) return `${Math.round(ms / 1000)} s`;
  if (ms < 3_600_000) return `${Math.round(ms / 60_000)} min`;
  if (ms < 2 * 86_400_000) return `${round1(ms / 3_600_000)} h`;
  return `${round1(ms / 86_400_000)} days`;
}

export interface SigningTrendPoint { day: string; sent: number; signed: number }

/** Sent and signed per India calendar day for the `days` days ending today (today included). */
export function signingTrend(rows: readonly SigningRow[], days = 30, now = new Date()): SigningTrendPoint[] {
  const sent: DayPoint[] = bucketByDay(rows.map((r) => r.sentAt), days, now);
  const signed: DayPoint[] = bucketByDay(rows.filter((r) => r.status === 'SIGNED').map((r) => r.signedAt), days, now);
  return sent.map((p, i) => ({ day: p.day, sent: p.value, signed: signed[i]!.value }));
}

/**
 * The list behind each tile. `windowed` is the date-range case of the Reports page (any status
 * counts inside the window); the analytics tiles have no window.
 */
export type SigningView = 'all' | 'viewed' | 'signed' | 'pending' | 'expired';

export function signingViewStatusWhere(view: SigningView | string, windowed: boolean): Prisma.SigningRequestWhereInput {
  switch (view) {
    case 'signed': return { status: 'SIGNED' };
    // Opened by the signer, whatever happened next: the same rows the Viewed tile counts.
    case 'viewed': return { status: { not: 'DRAFT' }, viewedAt: { not: null } };
    case 'pending': return { status: { in: ['SENT', 'VIEWED'] } };
    case 'expired': return { status: 'EXPIRED' };
    default: return windowed ? {} : { status: { not: 'DRAFT' } };
  }
}
