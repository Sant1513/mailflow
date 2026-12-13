import { describe, expect, it } from 'vitest';
import {
  addDays,
  compareWindowOf,
  daysInclusive,
  deltaPct,
  deltaPoints,
  describeCompare,
  describeRange,
  pickGlobalQuery,
  resolveFilters,
  serializeFilters,
  windowOf,
  withFilterQuery,
} from '@/lib/home/filters';

// 14 Dec 2026, 02:50 IST (= 13 Dec 21:20 UTC): the IST day is already the 14th, the UTC day is still the 13th.
const now = new Date('2026-12-13T21:20:00Z');
const base = { now, canSeeOrg: false };

describe('resolveFilters', () => {
  it('defaults to the last 30 India-time days, today included, comparing with the period before', () => {
    const f = resolveFilters({}, base);
    expect(f).toMatchObject({ days: 30, preset: 30, from: '2026-11-15', to: '2026-12-14', compare: 'prev', scope: 'workspace', channel: 'all' });
  });

  it('takes the legacy ?days= presets and falls back to 30 for anything else', () => {
    expect(resolveFilters({ days: '7' }, base)).toMatchObject({ days: 7, from: '2026-12-08', to: '2026-12-14' });
    expect(resolveFilters({ days: '90' }, base).days).toBe(90);
    expect(resolveFilters({ days: '3650' }, base).days).toBe(30);
    expect(resolveFilters({ days: 'abc' }, base).days).toBe(30);
  });

  it('a custom range beats ?days, is inclusive at both ends and is not a preset', () => {
    const f = resolveFilters({ days: '7', from: '2026-12-01', to: '2026-12-10' }, base);
    expect(f).toMatchObject({ from: '2026-12-01', to: '2026-12-10', days: 10, preset: null });
  });

  it('repairs a bad custom range: swapped ends, future end, absurd length, one end only, junk', () => {
    expect(resolveFilters({ from: '2026-12-10', to: '2026-12-01' }, base)).toMatchObject({ from: '2026-12-01', to: '2026-12-10' });
    expect(resolveFilters({ from: '2026-12-10', to: '2027-03-01' }, base).to).toBe('2026-12-14');
    expect(resolveFilters({ from: '2000-01-01', to: '2026-12-14' }, base).days).toBe(366);
    expect(resolveFilters({ from: '2026-12-05' }, base)).toMatchObject({ from: '2026-12-05', to: '2026-12-14' });
    expect(resolveFilters({ to: '2026-12-05' }, base)).toMatchObject({ to: '2026-12-05', days: 30 });
    expect(resolveFilters({ from: '2026-02-31', to: 'x' }, base)).toMatchObject({ days: 30, preset: 30 });
  });

  it('only a Super Admin can pick the organisation, and the page chooses the default', () => {
    expect(resolveFilters({ scope: 'org' }, base).scope).toBe('workspace');
    expect(resolveFilters({ scope: 'org' }, { ...base, canSeeOrg: true }).scope).toBe('org');
    expect(resolveFilters({}, { ...base, canSeeOrg: true }).scope).toBe('workspace');
    expect(resolveFilters({}, { ...base, canSeeOrg: true, defaultOrg: true }).scope).toBe('org');
    expect(resolveFilters({ scope: 'ws' }, { ...base, canSeeOrg: true, defaultOrg: true }).scope).toBe('workspace');
    expect(resolveFilters({}, { ...base, defaultOrg: true }).scope).toBe('workspace');
  });

  it('validates compare and channel', () => {
    expect(resolveFilters({ compare: 'off', channel: 'recruiter' }, base)).toMatchObject({ compare: 'off', channel: 'recruiter' });
    expect(resolveFilters({ compare: 'bogus', channel: 'fax' }, base)).toMatchObject({ compare: 'prev', channel: 'all' });
  });

  it('accepts array values (Next hands over arrays for repeated keys)', () => {
    expect(resolveFilters({ days: ['7', '90'] }, base).days).toBe(7);
  });
});

describe('windows', () => {
  it('is India midnight to India midnight', () => {
    const w = windowOf({ from: '2026-12-08', to: '2026-12-14' });
    expect(w.from.toISOString()).toBe('2026-12-07T18:30:00.000Z');
    expect(w.to.toISOString()).toBe('2026-12-14T18:30:00.000Z');
  });

  it('compare "prev" is the same length straight before; "week" is the same weekdays a whole number of weeks earlier', () => {
    const f = resolveFilters({ days: '7' }, base);
    const prev = compareWindowOf({ ...f, compare: 'prev' })!;
    expect(prev.from.toISOString()).toBe('2026-11-30T18:30:00.000Z');
    expect(prev.to.toISOString()).toBe('2026-12-07T18:30:00.000Z');
    const week = compareWindowOf({ ...f, compare: 'week' })!;
    expect(week.from.getTime()).toBe(prev.from.getTime()); // for 7 days they coincide
    const f30 = resolveFilters({ days: '30' }, base);
    const w30 = compareWindowOf({ ...f30, compare: 'week' })!;
    // 30 days -> shifted by 35 days, so it ends before the current window starts
    expect(w30.to.getTime()).toBeLessThanOrEqual(windowOf(f30).from.getTime());
    expect(compareWindowOf({ ...f30, compare: 'off' })).toBeNull();
  });

  it('describes the range with its dates and the time zone', () => {
    expect(describeRange({ from: '2026-11-15', to: '2026-12-14', days: 30 })).toBe('15 Nov – 14 Dec 2026 · 30 days · India time');
    expect(describeRange({ from: '2026-12-14', to: '2026-12-14', days: 1 })).toBe('14 Dec 2026 · 1 day · India time');
    expect(describeRange({ from: '2025-12-20', to: '2026-01-05', days: 17 })).toContain('20 Dec 2025 – 5 Jan 2026');
    expect(describeCompare({ from: '2026-12-08', to: '2026-12-14', compare: 'prev' })).toBe('1 Dec – 7 Dec 2026');
    expect(describeCompare({ from: '2026-12-08', to: '2026-12-14', compare: 'off' })).toBeNull();
  });

  it('date arithmetic crosses months and years', () => {
    expect(addDays('2026-12-31', 1)).toBe('2027-01-01');
    expect(addDays('2026-03-01', -1)).toBe('2026-02-28');
    expect(daysInclusive('2026-12-01', '2026-12-01')).toBe(1);
  });
});

describe('serializeFilters / pickGlobalQuery / withFilterQuery', () => {
  const opts = { canSeeOrg: true, defaultOrg: true };
  it('leaves out every default so URLs stay short', () => {
    expect(serializeFilters(resolveFilters({}, { ...base, ...opts }), opts)).toBe('');
  });

  it('round-trips a non-default view', () => {
    const f = resolveFilters({ from: '2026-12-01', to: '2026-12-10', compare: 'week', scope: 'ws', channel: 'recruiter' }, { ...base, ...opts });
    const qs = serializeFilters(f, opts);
    expect(qs).toBe('from=2026-12-01&to=2026-12-10&compare=week&scope=ws&channel=recruiter');
    const again = resolveFilters(Object.fromEntries(new URLSearchParams(qs)), { ...base, ...opts });
    expect(again).toEqual(f);
  });

  it('writes scope=org only when the page default is the workspace', () => {
    const f = resolveFilters({ scope: 'org' }, { ...base, canSeeOrg: true });
    expect(serializeFilters(f, { canSeeOrg: true })).toBe('scope=org');
  });

  it('keeps extra keys (a tab) and never writes scope for a non-Super-Admin', () => {
    const f = resolveFilters({ days: '7', scope: 'org' }, base);
    expect(serializeFilters(f, { canSeeOrg: false }, { tab: 'mailboxes' })).toBe('tab=mailboxes&days=7');
  });

  it('picks only filter keys from a query string and appends them to filterable paths only', () => {
    const sp = new URLSearchParams('tab=x&days=7&scope=org&junk=1');
    expect(pickGlobalQuery(sp)).toBe('days=7&scope=org');
    expect(withFilterQuery('/home', 'days=7')).toBe('/home?days=7');
    expect(withFilterQuery('/campaigns', 'days=7')).toBe('/campaigns');
    expect(withFilterQuery('/home', '')).toBe('/home');
    expect(withFilterQuery('/home?tab=a', 'days=7')).toBe('/home?tab=a');
  });
});

describe('deltas', () => {
  it('no comparison without a baseline; points for rates', () => {
    expect(deltaPct(150, 100)).toBe(50);
    expect(deltaPct(5, 0)).toBeNull();
    expect(deltaPct(5, null)).toBeNull();
    expect(deltaPct(5, 20, 30)).toBeNull(); // baseline under the minimum
    expect(deltaPoints(12.5, 10)).toBe(2.5);
    expect(deltaPoints(null, 10)).toBeNull();
  });
});
