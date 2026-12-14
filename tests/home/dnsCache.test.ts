import { beforeEach, describe, expect, it, vi } from 'vitest';
import { AUTH_KEEP_GOOD_MS, AUTH_TTL_MS, clearDnsCache, getDomainAuth, interpretAuth, mergeWithPrevious, type DomainAuth, type TxtResolver } from '@/lib/home/dnsCache';

const GOOD: Record<string, string[][]> = {
  'masai.test': [['v=spf1 include:_spf.google.com ~all']],
  'google._domainkey.masai.test': [['v=DKIM1; k=rsa; p=ABC']],
  '_dmarc.masai.test': [['v=DMARC1; p=quarantine']],
};
const answering = (table: Record<string, string[][]>): TxtResolver =>
  vi.fn(async (name: string) => {
    if (name in table) return table[name]!;
    throw Object.assign(new Error('nx'), { code: 'ENODATA' });
  });
const failing = (): TxtResolver => vi.fn(async () => { throw Object.assign(new Error('timed out'), { code: 'ETIMEOUT' }); });

beforeEach(() => clearDnsCache());

describe('interpretAuth', () => {
  it('says ok for a fully configured domain', () => {
    const c = interpretAuth('masai.test', ['v=spf1 include:_spf.google.com ~all'], ['v=DKIM1; p=x'], ['v=DMARC1; p=none']);
    expect(c.map((x) => x.state)).toEqual(['ok', 'ok', 'ok']);
    expect(c[2]!.detail).toContain('policy: none');
  });

  it('a missing record is bad or warn; a failed lookup is unknown, never bad', () => {
    expect(interpretAuth('x.test', [], [], []).map((c) => c.state)).toEqual(['bad', 'warn', 'bad']);
    expect(interpretAuth('x.test', null, null, null).map((c) => c.state)).toEqual(['unknown', 'unknown', 'unknown']);
    expect(interpretAuth('x.test', ['v=spf1 -all'], null, null)[0]!.state).toBe('warn');
  });
});

describe('getDomainAuth', () => {
  const t0 = Date.parse('2026-12-14T10:00:00Z');

  it('caches for the TTL: one lookup serves every view, with the time it was checked', async () => {
    const resolver = answering(GOOD);
    const a = await getDomainAuth('masai.test', { resolver, now: t0 });
    const b = await getDomainAuth('masai.test', { resolver, now: t0 + AUTH_TTL_MS - 1000 });
    expect(resolver).toHaveBeenCalledTimes(3);
    expect(b).toBe(a);
    expect(a.checkedAt).toBe(new Date(t0).toISOString());
    expect(a.incomplete).toBe(false);
    await getDomainAuth('masai.test', { resolver, now: t0 + AUTH_TTL_MS + 1000 });
    expect(resolver).toHaveBeenCalledTimes(6);
  });

  it('concurrent views share one lookup', async () => {
    const resolver = answering(GOOD);
    await Promise.all([getDomainAuth('masai.test', { resolver, now: t0 }), getDomainAuth('masai.test', { resolver, now: t0 }), getDomainAuth('masai.test', { resolver, now: t0 })]);
    expect(resolver).toHaveBeenCalledTimes(3);
  });

  it('a DNS blip never turns a good result into a failure: the last good answer stays, marked with when it was verified', async () => {
    await getDomainAuth('masai.test', { resolver: answering(GOOD), now: t0 });
    const later = t0 + AUTH_TTL_MS + 5000;
    const r = await getDomainAuth('masai.test', { resolver: failing(), now: later });
    expect(r.checks.map((c) => c.state)).toEqual(['ok', 'ok', 'ok']);
    expect(r.checks.every((c) => c.verifiedAt === new Date(t0).toISOString())).toBe(true);
    expect(r.incomplete).toBe(true);
    expect(r.checkedAt).toBe(new Date(later).toISOString());
  });

  it('with nothing known and a failed lookup the answer is "could not check", not a failure', async () => {
    const r = await getDomainAuth('new.test', { resolver: failing(), now: t0 });
    expect(r.checks.map((c) => c.state)).toEqual(['unknown', 'unknown', 'unknown']);
  });

  it('a record that really is gone is reported as gone', async () => {
    await getDomainAuth('masai.test', { resolver: answering(GOOD), now: t0 });
    const r = await getDomainAuth('masai.test', { resolver: answering({ 'masai.test': [['v=spf1 include:_spf.google.com ~all']] }), now: t0 + AUTH_TTL_MS + 1 });
    expect(r.checks.find((c) => c.label === 'DMARC')!.state).toBe('bad');
  });

  it('a manual re-check is honoured once a minute at most', async () => {
    const resolver = answering(GOOD);
    await getDomainAuth('masai.test', { resolver, now: t0 });
    await getDomainAuth('masai.test', { resolver, now: t0 + 10_000, force: true });
    expect(resolver).toHaveBeenCalledTimes(6); // the first forced re-check ran
    await getDomainAuth('masai.test', { resolver, now: t0 + 20_000, force: true });
    expect(resolver).toHaveBeenCalledTimes(6); // too soon: served from cache
    await getDomainAuth('masai.test', { resolver, now: t0 + 80_000, force: true });
    expect(resolver).toHaveBeenCalledTimes(9);
  });
});

describe('mergeWithPrevious', () => {
  const prev: DomainAuth = { domain: 'a.test', checkedAt: '2026-12-10T00:00:00.000Z', incomplete: false, checks: [{ label: 'SPF', state: 'ok', detail: 'ok' }, { label: 'DKIM', state: 'ok', detail: 'ok' }, { label: 'DMARC', state: 'bad', detail: 'none' }] };
  const unknownAll = interpretAuth('a.test', null, null, null);
  it('keeps a good answer for under a week and forgets it after', () => {
    const young = mergeWithPrevious(unknownAll, prev, Date.parse(prev.checkedAt) + AUTH_KEEP_GOOD_MS - 1000);
    expect(young.map((c) => c.state)).toEqual(['ok', 'ok', 'bad']);
    const old = mergeWithPrevious(unknownAll, prev, Date.parse(prev.checkedAt) + AUTH_KEEP_GOOD_MS + 1000);
    expect(old.map((c) => c.state)).toEqual(['unknown', 'unknown', 'unknown']);
  });
});
