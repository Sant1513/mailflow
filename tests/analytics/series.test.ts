import { describe, it, expect } from 'vitest';
import {
  barWidth,
  bucketByDay,
  dayKey,
  dayRange,
  distinctByBar,
  failureRateByDay,
  overallFailurePct,
  plural,
  windowStart,
} from '@/lib/analytics/series';

// 2026-09-05 12:00 IST == 06:30 UTC
const NOW = new Date('2026-09-05T06:30:00Z');

describe('dayKey', () => {
  it('formats in IST by default', () => {
    expect(dayKey(NOW)).toBe('2026-09-05');
    // 23:00 UTC on the 4th is already the 5th in IST (+05:30)
    expect(dayKey(new Date('2026-09-04T23:00:00Z'))).toBe('2026-09-05');
    expect(dayKey(new Date('2026-09-04T23:00:00Z'), 'UTC')).toBe('2026-09-04');
  });
});

describe('dayRange', () => {
  it('returns consecutive keys ending today', () => {
    expect(dayRange(3, NOW)).toEqual(['2026-09-03', '2026-09-04', '2026-09-05']);
  });

  it('crosses month boundaries', () => {
    expect(dayRange(2, new Date('2026-10-01T06:30:00Z'))).toEqual(['2026-09-30', '2026-10-01']);
  });

  it('rejects non-positive or fractional windows', () => {
    expect(() => dayRange(0, NOW)).toThrow();
    expect(() => dayRange(1.5, NOW)).toThrow();
  });
});

describe('bucketByDay', () => {
  it('zero-fills every day and counts within the window', () => {
    const points = bucketByDay(
      [
        new Date('2026-09-05T01:00:00Z'),
        new Date('2026-09-05T03:00:00Z'),
        new Date('2026-09-03T10:00:00Z'),
        null,
        undefined,
      ],
      3,
      NOW
    );
    expect(points).toEqual([
      { day: '2026-09-03', value: 1 },
      { day: '2026-09-04', value: 0 },
      { day: '2026-09-05', value: 2 },
    ]);
  });

  it('ignores timestamps outside the window instead of adding buckets', () => {
    const points = bucketByDay([new Date('2026-01-01T00:00:00Z'), new Date('2027-01-01T00:00:00Z')], 2, NOW);
    expect(points.map((p) => p.value)).toEqual([0, 0]);
    expect(points).toHaveLength(2);
  });

  it('buckets by the reporting timezone, not UTC', () => {
    // 22:00 UTC on the 4th is 03:30 IST on the 5th.
    const points = bucketByDay([new Date('2026-09-04T22:00:00Z')], 2, NOW);
    expect(points).toEqual([
      { day: '2026-09-04', value: 0 },
      { day: '2026-09-05', value: 1 },
    ]);
  });
});

describe('failure rate', () => {
  it('is null (not 0) on days with nothing attempted', () => {
    const sent = [
      { day: 'd1', value: 0 },
      { day: 'd2', value: 9 },
      { day: 'd3', value: 3 },
    ];
    const failed = [
      { day: 'd2', value: 1 },
      { day: 'd3', value: 3 },
    ];
    expect(failureRateByDay(sent, failed)).toEqual([
      { day: 'd1', sent: 0, failed: 0, ratePct: null },
      { day: 'd2', sent: 9, failed: 1, ratePct: 10 },
      { day: 'd3', sent: 3, failed: 3, ratePct: 50 },
    ]);
  });

  it('rounds to one decimal', () => {
    expect(overallFailurePct(2, 1)).toBe(33.3);
    expect(overallFailurePct(0, 0)).toBeNull();
    expect(overallFailurePct(0, 4)).toBe(100);
  });
});

describe('windowStart', () => {
  it('covers the whole window', () => {
    expect(windowStart(30, NOW).getTime()).toBe(NOW.getTime() - 30 * 86_400_000);
  });
});

describe('distinctByBar', () => {
  // NOW is 5 Sep 2026 12:00 IST. A 7-day window is one bar per day (30 Aug .. 5 Sep).
  const at = (iso: string) => new Date(iso);

  it('counts different people and different campaigns per day bar and over the window', () => {
    const r = distinctByBar(
      [
        { at: at('2026-09-04T05:00:00Z'), person: 'a@x.com', ref: 'c1' },
        { at: at('2026-09-04T06:00:00Z'), person: 'A@X.com ', ref: 'c1' }, // same person (case, spaces), same campaign
        { at: at('2026-09-04T07:00:00Z'), person: 'b@x.com', ref: 'c2' },
        { at: at('2026-09-05T01:00:00Z'), person: 'a@x.com', ref: 'c3' }, // next day: counted again in that bar, once in the window
      ],
      7,
      NOW
    );
    expect(r.byBar['2026-09-04']).toEqual({ people: 2, refs: 2 });
    expect(r.byBar['2026-09-05']).toEqual({ people: 1, refs: 1 });
    expect(r.total).toEqual({ people: 2, refs: 3 });
  });

  it('puts a long window into 7-day bars keyed by the bar\'s first day, counting a person once per week', () => {
    // 30 days ending 5 Sep: first day 7 Aug, bars start 7 Aug, 14 Aug, 21 Aug, 28 Aug, 4 Sep.
    const r = distinctByBar(
      [
        { at: at('2026-08-29T05:00:00Z'), person: 'a@x.com', ref: 'c1' }, // bar 28 Aug
        { at: at('2026-09-02T05:00:00Z'), person: 'a@x.com', ref: 'c1' }, // same bar
        { at: at('2026-09-03T05:00:00Z'), person: 'b@x.com', ref: 'c2' }, // same bar
        { at: at('2026-09-04T05:00:00Z'), person: 'a@x.com', ref: 'c1' }, // next bar (4 Sep)
      ],
      30,
      NOW
    );
    expect(Object.keys(r.byBar).sort()).toEqual(['2026-08-28', '2026-09-04']);
    expect(r.byBar['2026-08-28']).toEqual({ people: 2, refs: 2 });
    expect(r.byBar['2026-09-04']).toEqual({ people: 1, refs: 1 });
    expect(r.total).toEqual({ people: 2, refs: 2 });
  });

  it('counts the partial first day in the window total but not in any bar, and ignores rows without a time', () => {
    const r = distinctByBar(
      [
        { at: at('2026-08-29T05:00:00Z'), person: 'old@x.com', ref: 'c0' }, // before the 7 bars (30 Aug..)
        { at: at('2026-09-03T05:00:00Z'), person: 'a@x.com', ref: 'c1' },
        { at: null, person: 'z@x.com', ref: 'c9' },
      ],
      7,
      NOW
    );
    expect(Object.keys(r.byBar)).toEqual(['2026-09-03']);
    expect(r.total).toEqual({ people: 2, refs: 2 });
  });

  it('is empty for nothing', () => {
    expect(distinctByBar([], 30, NOW)).toEqual({ byBar: {}, total: { people: 0, refs: 0 } });
  });
});

describe('barWidth and plural', () => {
  it('is a week per bar when the window is longer than 14 days', () => {
    expect(barWidth(14)).toBe(1);
    expect(barWidth(15)).toBe(7);
    expect(barWidth(30)).toBe(7);
  });
  it('says one or many, with Indian digit grouping', () => {
    expect(plural(1, ['campaign', 'campaigns'])).toBe('1 campaign');
    expect(plural(0, ['campaign', 'campaigns'])).toBe('0 campaigns');
    expect(plural(151343, ['recruiter', 'recruiters'])).toBe('1,51,343 recruiters');
  });
});
