import { describe, expect, it } from 'vitest';
import {
  fmtDate, fmtDateTime, fmtDateTimeShort, fmtDayMonth, fmtDuration, fmtNumber, fmtPct, fmtPercent, fmtTime, fmtWeekdayDay, fmtYmd, istDayOf, pctOf, todayIstYmd,
} from '@/lib/format';

describe('fmtNumber', () => {
  it('groups thousands the Indian way', () => {
    expect(fmtNumber(2035)).toBe('2,035');
    expect(fmtNumber(1485)).toBe('1,485');
    expect(fmtNumber(165568)).toBe('1,65,568');
    expect(fmtNumber(0)).toBe('0');
    expect(fmtNumber(-1200)).toBe('-1,200');
  });
  it('shows a dash for missing values instead of NaN', () => {
    expect(fmtNumber(null)).toBe('—');
    expect(fmtNumber(undefined)).toBe('—');
    expect(fmtNumber(Number.NaN)).toBe('—');
    expect(fmtNumber(Number.POSITIVE_INFINITY)).toBe('—');
  });
  it('honours decimal places', () => {
    expect(fmtNumber(1234.567, { digits: 1 })).toBe('1,234.6');
    expect(fmtNumber(5, { digits: 2, minDigits: 2 })).toBe('5.00');
  });
});

describe('percentages', () => {
  it('divides part by whole and never invents 0% for an empty whole', () => {
    expect(fmtPct(734, 2035)).toBe('36%');
    expect(fmtPct(1, 3, 1)).toBe('33.3%');
    expect(fmtPct(5, 0)).toBe('—');
    expect(fmtPct(null, 10)).toBe('—');
    expect(fmtPercent(12.34, 1)).toBe('12.3%');
    expect(pctOf(1, 4)).toBe(25);
    expect(pctOf(1, 0)).toBeNull();
  });
});

describe('dates are written in India time whatever the host zone', () => {
  // 2026-12-13 17:36:00 UTC is 23:06 on 13 Dec in India.
  const d = new Date('2026-12-13T17:36:00Z');
  it('date and date-time', () => {
    expect(fmtDate(d)).toBe('13 Dec 2026');
    expect(fmtDateTime(d)).toBe('13 Dec 2026, 11:06 pm');
    expect(fmtDateTimeShort(d)).toBe('13 Dec, 11:06 pm');
    expect(fmtTime(d)).toBe('11:06 pm');
  });
  it('a late-evening UTC instant lands on the next India day', () => {
    const late = new Date('2026-12-13T20:00:00Z'); // 01:30 on 14 Dec in India
    expect(fmtDate(late)).toBe('14 Dec 2026');
    expect(fmtDayMonth(late)).toBe('14 Dec');
    expect(istDayOf(late)).toBe('2026-12-14');
  });
  it('accepts ISO strings and timestamps; rejects junk', () => {
    expect(fmtDate('2026-12-13T17:36:00Z')).toBe('13 Dec 2026');
    expect(fmtDate(d.getTime())).toBe('13 Dec 2026');
    expect(fmtDate(null)).toBe('—');
    expect(fmtDate('')).toBe('—');
    expect(fmtDate('not a date')).toBe('—');
    expect(fmtDateTime(undefined)).toBe('—');
  });
  it('a calendar day is never shifted by a time zone', () => {
    expect(fmtYmd('2026-12-13')).toBe('13 Dec 2026');
    expect(fmtDayMonth('2026-12-01')).toBe('1 Dec');
    expect(fmtWeekdayDay('2026-12-13')).toBe('Sun, 13 Dec');
    expect(fmtYmd('13/12/2026')).toBe('—');
  });
  it('today in India', () => {
    expect(todayIstYmd(new Date('2026-12-13T19:00:00Z'))).toBe('2026-12-14');
    expect(todayIstYmd(new Date('2026-12-13T17:00:00Z'))).toBe('2026-12-13');
  });
});

describe('fmtDuration', () => {
  it('uses the unit that fits', () => {
    expect(fmtDuration(45_000)).toBe('45s');
    expect(fmtDuration(5 * 60_000)).toBe('5m');
    expect(fmtDuration(200 * 60_000)).toBe('3h 20m');
    expect(fmtDuration(3 * 86_400_000 + 4 * 3_600_000)).toBe('3d 4h');
    expect(fmtDuration(null)).toBe('—');
    expect(fmtDuration(-5)).toBe('—');
  });
});
