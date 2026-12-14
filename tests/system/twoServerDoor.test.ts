import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';

// The front door with two servers (MAILFLOW_UPSTREAMS): it forwards to whichever one says it is running MailFlow,
// pauses when none does, and tells the servers what it sees through the x-mailflow-upstreams header on /api/ping.
vi.mock('@/lib/app-url', () => ({ appBaseUrl: () => 'https://mailflowbymasai.vercel.app' }));

const LAPTOP = 'https://laptop.example.ts.net';
const SERVER = 'https://server.example.ts.net';
const ORIGIN = 'https://mailflowbymasai.vercel.app';
const html = { accept: 'text/html' };
const calls: string[] = [];

type Behaviour = { role?: string; epoch?: number; down?: boolean; standbyHeader?: boolean };
let world: Record<'laptop' | 'server', Behaviour> = { laptop: {}, server: {} };

function stub() {
  vi.stubGlobal('fetch', async (input: string | URL) => {
    const url = String(input);
    calls.push(url);
    const which = url.startsWith(LAPTOP) ? 'laptop' : url.startsWith(SERVER) ? 'server' : null;
    if (!which) throw new Error('unexpected address ' + url);
    const b = world[which];
    if (b.down) throw new Error('connect ECONNREFUSED');
    if (new URL(url).pathname === '/api/ping') return Response.json({ ok: true, node: which, role: b.role ?? 'standby', epoch: b.epoch ?? 1 });
    if (b.standbyHeader) return new Response('standby', { status: 503, headers: { 'x-mailflow-standby': '1' } });
    return new Response(`hello from the ${which}`, { status: 200 });
  });
}

async function door() {
  vi.resetModules();
  return (await import('../../middleware')).middleware;
}

beforeEach(() => {
  calls.length = 0;
  world = { laptop: {}, server: {} };
  process.env.MAILFLOW_UPSTREAMS = `laptop=${LAPTOP},server=${SERVER}`;
  delete process.env.MAILFLOW_LAPTOP_URL;
  stub();
});
afterEach(() => {
  delete process.env.MAILFLOW_UPSTREAMS;
  vi.unstubAllGlobals();
});

describe('front door with two servers', () => {
  it('forwards pages to the laptop while it is the active one', async () => {
    world.laptop = { role: 'active', epoch: 3 };
    const middleware = await door();
    const res = await middleware(new NextRequest(`${ORIGIN}/dashboard?x=1`, { headers: html }));
    expect(res.status).toBe(200);
    expect(await res.text()).toBe('hello from the laptop');
    expect(calls).toContain(`${LAPTOP}/dashboard?x=1`);
    expect(calls.some((u) => u.startsWith(SERVER) && !u.endsWith('/api/ping'))).toBe(false);
  });

  it('forwards to the server when the laptop does not answer and the server is active', async () => {
    world.laptop = { down: true };
    world.server = { role: 'active', epoch: 2 };
    const middleware = await door();
    const res = await middleware(new NextRequest(`${ORIGIN}/inbox`, { headers: html }));
    expect(await res.text()).toBe('hello from the server');
  }, 15_000);

  it('prefers the higher epoch when both say active', async () => {
    world.laptop = { role: 'active', epoch: 2 };
    world.server = { role: 'active', epoch: 3 };
    const middleware = await door();
    const res = await middleware(new NextRequest(`${ORIGIN}/inbox`, { headers: html }));
    expect(await res.text()).toBe('hello from the server');
  });

  it('pauses when neither server is active, and never forwards a page to a standby', async () => {
    world.laptop = { role: 'standby' };
    world.server = { role: 'standby' };
    const middleware = await door();
    const res = await middleware(new NextRequest(`${ORIGIN}/inbox`, { headers: html }));
    expect(res.status).toBe(503);
    expect(await res.text()).toContain('paused');
    expect(calls.every((u) => u.endsWith('/api/ping'))).toBe(true);
  });

  it('shows "switching servers" while a hand-over is in progress and nobody is active', async () => {
    world.laptop = { role: 'standby' };
    world.server = { role: 'switching' };
    const middleware = await door();
    const res = await middleware(new NextRequest(`${ORIGIN}/inbox`, { headers: html }));
    expect(res.status).toBe(503);
    expect(await res.text()).toContain('switching');
  });

  it('answers /api/ping with what it sees of each server, so the servers can decide from it', async () => {
    world.laptop = { role: 'active', epoch: 4 };
    world.server = { role: 'standby', epoch: 4 };
    const middleware = await door();
    const res = await middleware(new NextRequest(`${ORIGIN}/api/ping`));
    expect(res.status).toBe(200);
    expect(res.headers.get('x-mailflow-upstreams')).toBe('laptop:active:4,server:standby:4');
  });

  it('says paused on /api/ping (503) with the picture, when nobody is active', async () => {
    world.laptop = { down: true };
    world.server = { role: 'standby', epoch: 2 };
    const middleware = await door();
    const res = await middleware(new NextRequest(`${ORIGIN}/api/ping`));
    expect(res.status).toBe(503);
    expect(res.headers.get('x-mailflow-paused')).toBe('1');
    expect(res.headers.get('x-mailflow-upstreams')).toBe('laptop:down:0,server:standby:2');
  }, 15_000);

  it('looks at the servers once for requests that come close together', async () => {
    world.laptop = { role: 'active', epoch: 1 };
    const middleware = await door();
    await middleware(new NextRequest(`${ORIGIN}/a`, { headers: html }));
    await middleware(new NextRequest(`${ORIGIN}/b`, { headers: html }));
    await middleware(new NextRequest(`${ORIGIN}/c`, { headers: html }));
    expect(calls.filter((u) => u.endsWith('/api/ping')).length).toBe(2); // one per server, not per request
  });

  it('a ping with ?watchdog= forces a fresh look (but not more than once every 5 seconds)', async () => {
    world.laptop = { role: 'active', epoch: 1 };
    const middleware = await door();
    await middleware(new NextRequest(`${ORIGIN}/a`, { headers: html }));
    world.laptop = { role: 'standby', epoch: 1 };
    const fresh = await middleware(new NextRequest(`${ORIGIN}/api/ping?watchdog=1`));
    expect(fresh.headers.get('x-mailflow-upstreams')).toContain('laptop:active:1'); // under 5 s old: reused
    vi.useFakeTimers();
    vi.setSystemTime(Date.now() + 6_000);
    const later = await middleware(new NextRequest(`${ORIGIN}/api/ping?watchdog=2`));
    vi.useRealTimers();
    expect(later.headers.get('x-mailflow-upstreams')).toContain('laptop:standby:1');
  });

  it('a server that has just gone to standby (stale answer) ends as the paused page and is looked at again', async () => {
    world.laptop = { role: 'active', epoch: 1 };
    const middleware = await door();
    await middleware(new NextRequest(`${ORIGIN}/warm`, { headers: html }));
    world.laptop = { role: 'standby', epoch: 1, standbyHeader: true };
    const res = await middleware(new NextRequest(`${ORIGIN}/inbox`, { headers: html }));
    expect(res.status).toBe(503);
    expect(await res.text()).toContain('paused');
    calls.length = 0;
    await middleware(new NextRequest(`${ORIGIN}/inbox`, { headers: html }));
    expect(calls.some((u) => u.endsWith('/api/ping'))).toBe(true); // the cache was dropped
  }, 15_000);

  it('never runs the cloud timers and forwards writes once', async () => {
    world.laptop = { role: 'active', epoch: 1 };
    const middleware = await door();
    const cron = await middleware(new NextRequest(`${ORIGIN}/api/cron/send-queue`));
    expect(await cron.json()).toMatchObject({ skipped: expect.any(String) });
    const post = await middleware(new NextRequest(`${ORIGIN}/api/thing`, { method: 'POST', body: '{}' }));
    expect(post.headers.get('x-middleware-rewrite')).toBe(`${LAPTOP}/api/thing`);
  });

  it('a server that answers /api/ping without a role (an older app) counts as the active one', async () => {
    vi.stubGlobal('fetch', async (input: string | URL) => {
      const url = String(input);
      if (url.startsWith(SERVER)) throw new Error('connect ECONNREFUSED');
      if (url.endsWith('/api/ping')) return Response.json({ ok: true, at: 'now' });
      return new Response('old laptop');
    });
    const middleware = await door();
    const res = await middleware(new NextRequest(`${ORIGIN}/inbox`, { headers: html }));
    expect(await res.text()).toBe('old laptop');
  }, 15_000);
});
