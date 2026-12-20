import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';

// A server can have two addresses in MAILFLOW_UPSTREAMS ("laptop=<fast>|<funnel>"): a reverse proxy in Mumbai on the Oracle
// server (about 1.3 s less per new connection than the Tailscale Funnel, whose public address is in Paris) and the Funnel
// itself as the way round it. The door uses the first that answers, and a dead fast road must never take a server down.
vi.mock('@/lib/app-url', () => ({ appBaseUrl: () => 'https://mailflowbymasai.vercel.app' }));

const L_FAST = 'https://laptop.fast.example';
const L_FUNNEL = 'https://laptop.funnel.example';
const S_FAST = 'https://server.fast.example';
const S_FUNNEL = 'https://server.funnel.example';
const ORIGIN = 'https://mailflowbymasai.vercel.app';
const html = { accept: 'text/html' };
const calls: string[] = [];

type Behaviour = { down?: boolean; role?: string; epoch?: number; redirectTo?: string; dieAfterPings?: boolean };
let world: Record<string, Behaviour> = {};
let now = 1_800_000_000_000;

function stub() {
  vi.stubGlobal('fetch', async (input: string | URL) => {
    const url = String(input);
    calls.push(url);
    const base = [L_FAST, L_FUNNEL, S_FAST, S_FUNNEL].find((b) => url.startsWith(b));
    if (!base) throw new Error('unexpected address ' + url);
    const b = world[base] ?? {};
    const path = url.slice(base.length);
    if (b.down) throw new Error('connect ECONNREFUSED');
    if (b.dieAfterPings && !path.startsWith('/api/ping')) throw new Error('connect ECONNREFUSED');
    if (path.startsWith('/api/ping')) return Response.json({ ok: true, node: base.includes('laptop') ? 'laptop' : 'server', role: b.role ?? 'standby', epoch: b.epoch ?? 1 });
    if (b.redirectTo) return new Response(null, { status: 307, headers: { location: b.redirectTo } });
    return new Response(`hello via ${base}`, { status: 200 });
  });
}

async function door() {
  vi.resetModules();
  return (await import('../../middleware')).middleware;
}

const forwards = () => calls.filter((u) => !u.includes('/api/ping'));

beforeEach(() => {
  calls.length = 0;
  world = {};
  now = 1_800_000_000_000;
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(now);
  process.env.MAILFLOW_UPSTREAMS = `laptop=${L_FAST}|${L_FUNNEL},server=${S_FAST}|${S_FUNNEL}`;
  delete process.env.MAILFLOW_LAPTOP_URL;
  stub();
});
afterEach(() => {
  vi.useRealTimers();
  delete process.env.MAILFLOW_UPSTREAMS;
  vi.unstubAllGlobals();
});

describe('a server with a fast address and a Funnel address', () => {
  it('uses the fast address while it answers, and never touches the Funnel', async () => {
    world[L_FAST] = { role: 'active', epoch: 3 };
    world[L_FUNNEL] = { role: 'active', epoch: 3 };
    const middleware = await door();
    const res = await middleware(new NextRequest(`${ORIGIN}/dashboard`, { headers: html }));
    expect(await res.text()).toBe(`hello via ${L_FAST}`);
    expect(calls.some((u) => u.startsWith(L_FUNNEL))).toBe(false);
  });

  it('falls back to the Funnel when the fast address is down, and still reports the server as active to the failover logic', async () => {
    world[L_FAST] = { down: true };
    world[L_FUNNEL] = { role: 'active', epoch: 3 };
    world[S_FAST] = { role: 'standby', epoch: 3 };
    const middleware = await door();
    const ping = await middleware(new NextRequest(`${ORIGIN}/api/ping`));
    expect(ping.headers.get('x-mailflow-upstreams')).toBe('laptop:active:3,server:standby:3');
    const res = await middleware(new NextRequest(`${ORIGIN}/inbox`, { headers: html }));
    expect(await res.text()).toBe(`hello via ${L_FUNNEL}`);
  }, 15_000);

  it('a standby answer on the fast address is an answer: it does not send the door to the Funnel', async () => {
    world[L_FAST] = { role: 'standby', epoch: 2 };
    world[L_FUNNEL] = { role: 'active', epoch: 2 }; // would only be asked if the fast address counted as down
    world[S_FAST] = { role: 'active', epoch: 3 };
    const middleware = await door();
    const res = await middleware(new NextRequest(`${ORIGIN}/inbox`, { headers: html }));
    expect(await res.text()).toBe(`hello via ${S_FAST}`);
    expect(calls.some((u) => u.startsWith(L_FUNNEL))).toBe(false);
  });

  it('does not try an address again for a minute after it failed, then does', async () => {
    world[L_FAST] = { down: true };
    world[L_FUNNEL] = { role: 'active', epoch: 3 };
    const middleware = await door();
    await middleware(new NextRequest(`${ORIGIN}/api/ping?watchdog=1`));
    const fastTries = () => calls.filter((u) => u === L_FAST + '/api/ping').length; // looks only: a forwarded ping carries ?watchdog=
    expect(fastTries()).toBe(1);
    now += 20_000; // the picture expired, a new look is taken
    vi.setSystemTime(now);
    await middleware(new NextRequest(`${ORIGIN}/api/ping?watchdog=2`));
    expect(fastTries()).toBe(1); // the Funnel was asked first and answered
    now += 61_000;
    vi.setSystemTime(now);
    world[L_FAST] = { role: 'active', epoch: 3 }; // the fast road is back
    await middleware(new NextRequest(`${ORIGIN}/api/ping?watchdog=3`));
    expect(fastTries()).toBe(2);
    const res = await middleware(new NextRequest(`${ORIGIN}/inbox`, { headers: html }));
    expect(await res.text()).toBe(`hello via ${L_FAST}`);
  }, 15_000);

  it('a read whose fast address dies right after the look goes round by the Funnel and still answers', async () => {
    world[L_FAST] = { role: 'active', epoch: 3, dieAfterPings: true };
    world[L_FUNNEL] = { role: 'active', epoch: 3 };
    const middleware = await door();
    const res = await middleware(new NextRequest(`${ORIGIN}/inbox`, { headers: html }));
    expect(res.status).toBe(200);
    expect(await res.text()).toBe(`hello via ${L_FUNNEL}`);
  }, 15_000);

  it('turns a redirect to either address of the server into the public address', async () => {
    world[L_FAST] = { role: 'active', epoch: 3, redirectTo: `${L_FUNNEL}/login?next=%2Fhome` };
    const middleware = await door();
    const res = await middleware(new NextRequest(`${ORIGIN}/home`, { headers: html }));
    expect(res.status).toBe(307);
    expect(res.headers.get('location')).toBe(`${ORIGIN}/login?next=%2Fhome`);
    world[L_FAST] = { role: 'active', epoch: 3, redirectTo: `${L_FAST}/login` };
    const again = await (await door())(new NextRequest(`${ORIGIN}/home`, { headers: html }));
    expect(again.headers.get('location')).toBe(`${ORIGIN}/login`);
  });

  it('sends a write to the address that answered the look (writes are forwarded once, never retried)', async () => {
    world[L_FAST] = { down: true };
    world[L_FUNNEL] = { role: 'active', epoch: 3 };
    const middleware = await door();
    const res = await middleware(new NextRequest(`${ORIGIN}/api/campaigns`, { method: 'POST', body: '{}' }));
    expect(res.headers.get('x-middleware-rewrite')).toBe(`${L_FUNNEL}/api/campaigns`);
    expect(forwards()).toEqual([]);
  }, 15_000);

  it('with only one address per server nothing changes', async () => {
    process.env.MAILFLOW_UPSTREAMS = `laptop=${L_FUNNEL},server=${S_FUNNEL}`;
    world[L_FUNNEL] = { role: 'active', epoch: 3 };
    const middleware = await door();
    const res = await middleware(new NextRequest(`${ORIGIN}/inbox`, { headers: html }));
    expect(await res.text()).toBe(`hello via ${L_FUNNEL}`);
  });
});
