import { describe, expect, it } from 'vitest';
import { formatTimeToSign, signRatePct, signingTotals, signingTrend, signingViewStatusWhere, timeToSign, type SigningRow } from '@/lib/signing/analytics';

// ADM-05 / ADM-06: the signing tiles on Documents → Analytics.
const T = (iso: string) => new Date(iso);
const row = (over: Partial<SigningRow>): SigningRow => ({ status: 'SENT', sentAt: T('2026-12-01T05:00:00Z'), viewedAt: null, signedAt: null, ...over });

describe('signing tiles', () => {
  // Shaped like production on 13 Dec: 15 sent, every one opened, 10 signed, 2 voided, 1 expired.
  const rows: SigningRow[] = [
    ...Array.from({ length: 10 }, (_, i) => row({ status: 'SIGNED', viewedAt: T('2026-12-01T05:01:00Z'), signedAt: new Date(T('2026-12-01T05:00:00Z').getTime() + (i + 1) * 60_000 * 3) })),
    row({ status: 'EXPIRED', viewedAt: T('2026-12-01T06:00:00Z') }),
    row({ status: 'VOIDED', viewedAt: T('2026-12-01T06:00:00Z') }),
    row({ status: 'VOIDED', viewedAt: T('2026-12-01T06:00:00Z') }),
    row({ status: 'SENT', viewedAt: T('2026-12-02T06:00:00Z') }),
    row({ status: 'SENT', viewedAt: T('2026-12-02T06:00:00Z') }),
    row({ status: 'DRAFT', sentAt: null }),
  ];

  it('counts Viewed from viewedAt, not from the VIEWED status (which is empty once signed)', () => {
    const t = signingTotals(rows);
    expect(t.viewed).toBe(15); // none of them has status VIEWED
    expect(rows.filter((r) => r.status === 'VIEWED')).toHaveLength(0);
    expect(t.sent).toBe(15); // the draft is not sent
  });

  it('states the sign-rate denominator: sent minus voided', () => {
    const t = signingTotals(rows);
    expect(t).toMatchObject({ signed: 10, voided: 2, expired: 1, eligible: 13 });
    expect(signRatePct(t)).toBe(77); // 10 / 13, not 10 / 15 = 67
    expect(signRatePct({ signed: 0, eligible: 0 })).toBe(0);
  });

  it('shows time to sign as a median in a unit that fits, not "0 days"', () => {
    const t = timeToSign(rows);
    expect(t.sample).toBe(10);
    expect(t.medianMs).toBe(16.5 * 60_000); // 3,6,…,30 minutes
    expect(formatTimeToSign(t.medianMs)).toBe('17 min'); // 16.5 rounds to 17
    expect(formatTimeToSign(2.88 * 60_000)).toBe('3 min'); // the 0.048 h average in production
  });

  it('ignores a signed request whose stamps are out of order, and an empty sample', () => {
    expect(timeToSign([row({ status: 'SIGNED', sentAt: T('2026-12-02T00:00:00Z'), signedAt: T('2026-12-01T00:00:00Z') })]).sample).toBe(0);
    expect(timeToSign([])).toEqual({ medianMs: null, avgMs: null, sample: 0 });
    expect(formatTimeToSign(null)).toBe('—');
  });

  it('formats every size of duration', () => {
    expect(formatTimeToSign(40_000)).toBe('40 s');
    expect(formatTimeToSign(90 * 60_000)).toBe('1.5 h');
    expect(formatTimeToSign(3 * 86_400_000)).toBe('3 days');
  });
});

describe('the list behind each tile is the same set of rows', () => {
  it('Viewed list = requests with viewedAt that left Draft', () => {
    expect(signingViewStatusWhere('viewed', false)).toEqual({ status: { not: 'DRAFT' }, viewedAt: { not: null } });
  });
  it('keeps the other views as they were', () => {
    expect(signingViewStatusWhere('signed', false)).toEqual({ status: 'SIGNED' });
    expect(signingViewStatusWhere('pending', false)).toEqual({ status: { in: ['SENT', 'VIEWED'] } });
    expect(signingViewStatusWhere('expired', false)).toEqual({ status: 'EXPIRED' });
    expect(signingViewStatusWhere('all', false)).toEqual({ status: { not: 'DRAFT' } });
    expect(signingViewStatusWhere('all', true)).toEqual({});
  });
});

describe('30-day trend in India days, today included', () => {
  // 13 Dec 2026 23:00 IST = 17:30 UTC.
  const now = T('2026-12-13T17:30:00Z');

  it('has 30 India days ending today', () => {
    const trend = signingTrend([], 30, now);
    expect(trend).toHaveLength(30);
    expect(trend[0]!.day).toBe('2026-11-14');
    expect(trend[29]!.day).toBe('2026-12-13');
  });

  it("shows a document signed minutes ago (today's bar was missing)", () => {
    const signed = row({ status: 'SIGNED', sentAt: T('2026-12-13T16:00:00Z'), signedAt: T('2026-12-13T17:20:00Z') });
    const trend = signingTrend([signed], 30, now);
    expect(trend[29]).toEqual({ day: '2026-12-13', sent: 1, signed: 1 });
  });

  it('puts a late-evening IST event on the IST day, not the UTC day', () => {
    // 12 Dec 23:30 IST = 12 Dec 18:00 UTC; 13 Dec 00:30 IST = 12 Dec 19:00 UTC (still 12 Dec in UTC).
    const a = row({ sentAt: T('2026-12-12T18:00:00Z') });
    const b = row({ sentAt: T('2026-12-12T19:00:00Z') });
    const trend = signingTrend([a, b], 30, now);
    expect(trend.find((p) => p.day === '2026-12-12')!.sent).toBe(1);
    expect(trend.find((p) => p.day === '2026-12-13')!.sent).toBe(1);
  });

  it('bars add up to the number of requests in the window', () => {
    const inWindow = [row({ sentAt: T('2026-12-01T05:00:00Z') }), row({ sentAt: T('2026-12-13T10:00:00Z') })];
    const old = row({ sentAt: T('2026-09-01T05:00:00Z') });
    const trend = signingTrend([...inWindow, old], 30, now);
    expect(trend.reduce((s, p) => s + p.sent, 0)).toBe(2);
  });
});
