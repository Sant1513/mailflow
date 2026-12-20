import { describe, expect, it } from 'vitest';
import { addressesOf, chooseUpstream, interpretPing, isSwitching, parseUpstreams, parseUpstreamsHeader, upstreamsHeader, type Probe } from '@/lib/system/frontDoor';

const probe = (label: string, state: Probe['state'], epoch = 1): Probe => ({ label, url: `https://${label}.example`, state, epoch });

describe('front door upstream choice', () => {
  it('reads the list of servers and drops bad entries', () => {
    expect(parseUpstreams('laptop=https://a.example/, server=https://b.example')).toEqual([
      { label: 'laptop', url: 'https://a.example' },
      { label: 'server', url: 'https://b.example' },
    ]);
    expect(parseUpstreams('laptop=ftp://a, =https://x, nonsense, laptop=https://a.example,laptop=https://dup.example')).toEqual([{ label: 'laptop', url: 'https://a.example' }]);
    expect(parseUpstreams(undefined)).toEqual([]);
  });

  it('reads more than one address per server ("fast|funnel"), first choice first, dropping bad and repeated ones', () => {
    expect(parseUpstreams('laptop=https://fast.example/|https://funnel.example, server=https://s.example')).toEqual([
      { label: 'laptop', url: 'https://fast.example', alt: ['https://funnel.example'] },
      { label: 'server', url: 'https://s.example' },
    ]);
    expect(parseUpstreams('laptop=ftp://bad|https://ok.example|https://ok.example/|')).toEqual([{ label: 'laptop', url: 'https://ok.example' }]);
    expect(addressesOf({ label: 'x', url: 'https://a', alt: ['https://b', 'https://c'] })).toEqual(['https://a', 'https://b', 'https://c']);
    expect(addressesOf({ label: 'x', url: 'https://a' })).toEqual(['https://a']);
  });

  it('forwards to the server that is active', () => {
    expect(chooseUpstream([probe('laptop', 'standby'), probe('server', 'active', 2)])?.label).toBe('server');
    expect(chooseUpstream([probe('laptop', 'active'), probe('server', 'standby')])?.label).toBe('laptop');
  });

  it('prefers the higher epoch when two say active, and the first configured on a tie', () => {
    expect(chooseUpstream([probe('laptop', 'active', 2), probe('server', 'active', 3)])?.label).toBe('server');
    expect(chooseUpstream([probe('laptop', 'active', 3), probe('server', 'active', 3)])?.label).toBe('laptop');
  });

  it('never forwards to a standby, a claiming or a switching server, or one that is down', () => {
    for (const state of ['standby', 'claiming', 'switching', 'down'] as const) {
      expect(chooseUpstream([probe('laptop', state), probe('server', state)])).toBe(null);
    }
  });

  it('knows a hand-over is in progress only while nobody is active', () => {
    expect(isSwitching([probe('laptop', 'standby'), probe('server', 'switching')])).toBe(true);
    expect(isSwitching([probe('laptop', 'active'), probe('server', 'switching')])).toBe(false);
    expect(isSwitching([probe('laptop', 'down'), probe('server', 'standby')])).toBe(false);
  });

  it('reads a ping answer, including those of older servers', () => {
    expect(interpretPing(200, { ok: true, node: 'server', role: 'active', epoch: 4 })).toEqual({ state: 'active', epoch: 4 });
    expect(interpretPing(200, { ok: true, role: 'switching', epoch: 2 })).toEqual({ state: 'switching', epoch: 2 });
    expect(interpretPing(200, { ok: true, at: 'now' })).toEqual({ state: 'active', epoch: 0 }); // the app before roles existed
    expect(interpretPing(200, { ok: true, standby: true })).toEqual({ state: 'standby', epoch: 0 });
    expect(interpretPing(200, { role: 'bogus' })).toEqual({ state: 'down', epoch: 0 });
    expect(interpretPing(502, { ok: true })).toEqual({ state: 'down', epoch: 0 });
    expect(interpretPing(200, null)).toEqual({ state: 'down', epoch: 0 });
  });

  it('writes and reads the header the servers use to see the whole picture', () => {
    const probes = [probe('laptop', 'down', 0), probe('server', 'active', 2)];
    const header = upstreamsHeader(probes);
    expect(header).toBe('laptop:down:0,server:active:2');
    expect(parseUpstreamsHeader(header)).toEqual({ laptop: { state: 'down', epoch: 0 }, server: { state: 'active', epoch: 2 } });
    expect(parseUpstreamsHeader('')).toBe(null);
    expect(parseUpstreamsHeader('garbage')).toBe(null);
  });
});
