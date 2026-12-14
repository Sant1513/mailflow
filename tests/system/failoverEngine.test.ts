import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
// @ts-expect-error plain JavaScript module of the laptop server, no type declarations
import { pairConfig } from '../../laptop-server/pair.mjs';
// @ts-expect-error plain JavaScript module of the laptop server, no type declarations
import { interpretPing, parseUpstreamsHeader } from '../../laptop-server/failover.mjs';
// @ts-expect-error plain JavaScript module of the laptop server, no type declarations
import { failoverConfig } from '../../laptop-server/failover-logic.mjs';

describe('pairing settings for automatic take-over', () => {
  const base = { PAIR_ROLE: 'publisher', PAIR_REPL_PASSWORD: 'x' };

  it('is off unless PAIR_FAILOVER=1', () => {
    expect(pairConfig(base).failover).toBe(false);
    expect(pairConfig({ ...base, PAIR_FAILOVER: '1', PAIR_PEER_URL: 'https://b.example' }).failover).toBe(true);
  });

  it('needs the other server\'s https address', () => {
    expect(pairConfig({ ...base, PAIR_FAILOVER: '1' }).error).toMatch(/PAIR_PEER_URL/);
    expect(pairConfig({ ...base, PAIR_FAILOVER: '1', PAIR_PEER_URL: 'http://b.example' }).error).toMatch(/PAIR_PEER_URL/);
  });

  it('knows which server it is and which tunnel end leads to the other database', () => {
    const laptop = pairConfig({ ...base, PAIR_FAILOVER: '1', PAIR_PEER_URL: 'https://b.example/' });
    expect(laptop.node).toBe('laptop');
    expect(laptop.leaderPort).toBe(55434); // forward end
    expect(laptop.peerUrl).toBe('https://b.example');
    const server = pairConfig({ PAIR_ROLE: 'subscriber', PAIR_REPL_PASSWORD: 'x', PAIR_FAILOVER: '1', PAIR_PEER_URL: 'https://a.example' });
    expect(server.node).toBe('server');
    expect(server.leaderPort).toBe(55433); // reverse end
  });
});

describe('failover engine helpers', () => {
  it('reads the other server\'s /api/ping', () => {
    expect(interpretPing(200, { ok: true, role: 'active', epoch: 3, node: 'laptop' })).toEqual({ reachable: true, role: 'active', epoch: 3, node: 'laptop' });
    expect(interpretPing(200, { ok: true, standby: true })).toMatchObject({ reachable: true, role: 'standby' });
    expect(interpretPing(200, { ok: true })).toMatchObject({ reachable: true, role: 'active' });
    expect(interpretPing(502, { ok: true })).toEqual({ reachable: false });
    expect(interpretPing(200, { role: 'nonsense' })).toEqual({ reachable: false });
  });

  it('reads the front door\'s picture of both servers', () => {
    expect(parseUpstreamsHeader('laptop:active:3,server:down:0')).toEqual({ laptop: { state: 'active', epoch: 3 }, server: { state: 'down', epoch: 0 } });
    expect(parseUpstreamsHeader(null)).toBe(null);
    expect(parseUpstreamsHeader('x:bogus:1')).toBe(null);
  });

  it('every cfg.<name> the decision code and the engine read is defined by failoverConfig', () => {
    // A name that is read but never defined is undefined at run time (a hand-back that never happened until the drill found it).
    const dir = path.join(__dirname, '..', '..', 'laptop-server');
    const defined = Object.keys(failoverConfig({}));
    const used = new Set<string>();
    for (const file of ['failover-logic.mjs', 'failover.mjs']) {
      for (const m of fs.readFileSync(path.join(dir, file), 'utf8').matchAll(/\bcfg\.([A-Za-z]+)/g)) used.add(m[1] as string);
    }
    expect([...used].filter((n) => !defined.includes(n))).toEqual([]);
  });

  it('keeps fencing shorter than waiting, with the default and with drill timings', () => {
    for (const env of [{}, { PAIR_PROMOTE_AFTER_S: '30', PAIR_FENCE_AFTER_S: '8', PAIR_LEASE_S: '4', PAIR_GRACE_S: '5' }]) {
      const c = failoverConfig(env);
      expect(c.fenceAfterMs + c.leaseMs).toBeLessThan(c.promoteAfterMs);
    }
  });
});
