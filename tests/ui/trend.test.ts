import { describe, expect, it } from 'vitest';
import { buildTrendRows, fillDays, pickTrendKind, trendNote } from '@/lib/ui/trend';
import { istDayOf } from '@/lib/format';

describe('buildTrendRows', () => {
  it('makes one row per day with a readable label and every series value', () => {
    const rows = buildTrendRows(
      ['2026-12-05', '2026-12-06'],
      [
        { key: 'sent', name: 'Sent', color: 'x', values: [410, 120] },
        { key: 'opens', name: 'Opens', color: 'y', values: [5] },
      ],
    );
    expect(rows).toEqual([
      { day: '2026-12-05', label: '5 Dec', sent: 410, opens: 5 },
      { day: '2026-12-06', label: '6 Dec', sent: 120, opens: 0 },
    ]);
  });
});

describe('pickTrendKind', () => {
  it('uses grouped bars for a short range and lines for a long one, unless told', () => {
    expect(pickTrendKind(7)).toBe('bars');
    expect(pickTrendKind(14)).toBe('bars');
    expect(pickTrendKind(15)).toBe('lines');
    expect(pickTrendKind(90)).toBe('lines');
    expect(pickTrendKind(90, 'bars')).toBe('bars');
  });
});

describe('trendNote', () => {
  it('says today is partial only when the last day is today in India', () => {
    // 13 Dec 2026, 23:30 IST = 18:00 UTC; 14 Dec 00:10 IST = 13 Dec 18:40 UTC
    expect(trendNote(['2026-12-12', '2026-12-13'], new Date('2026-12-13T18:00:00Z'))).toMatch(/13 Dec \(today\) is not over/);
    expect(trendNote(['2026-12-12', '2026-12-13'], new Date('2026-12-13T18:40:00Z'))).toBeNull();
    expect(trendNote([])).toBeNull();
  });
});

describe('fillDays', () => {
  it('adds the quiet days between the first and last day', () => {
    expect(fillDays(['2026-12-07', '2026-12-05'])).toEqual(['2026-12-05', '2026-12-06', '2026-12-07']);
    expect(fillDays(['2026-12-31', '2027-01-02'])).toEqual(['2026-12-31', '2027-01-01', '2027-01-02']);
    expect(fillDays([])).toEqual([]);
  });
});

describe('India day buckets (CAMP-15, INS-17)', () => {
  it('puts a late-evening India send on the India day, not the UTC day', () => {
    // 5 Dec 2026, 11:45 pm IST = 18:15 UTC the same day; 6 Dec 00:30 IST = 5 Dec 19:00 UTC
    expect(istDayOf(new Date('2026-12-05T18:15:00Z'))).toBe('2026-12-05');
    expect(istDayOf(new Date('2026-12-05T19:00:00Z'))).toBe('2026-12-06');
    expect(new Date('2026-12-05T19:00:00Z').toISOString().slice(0, 10)).toBe('2026-12-05'); // what the old code did
  });

  it('walks 24 h steps from an India midnight through the To day without skipping or repeating a day', () => {
    const from = new Date('2026-11-14T00:00:00+05:30'); // the instant the Performance route uses for From = 2026-11-14
    const to = new Date(new Date('2026-11-16T00:00:00+05:30').getTime() + 86_400_000 - 1); // To = 2026-11-16, whole day
    const days: string[] = [];
    for (let t = from.getTime(); t <= to.getTime(); t += 86_400_000) days.push(istDayOf(t)!);
    expect(days).toEqual(['2026-11-14', '2026-11-15', '2026-11-16']);
  });
});
