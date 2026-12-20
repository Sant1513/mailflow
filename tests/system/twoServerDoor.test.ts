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

type Behaviour = { role?: string; epoch?: number; down?: boolean; standbyHeader?: boolean; hold?: Promise<void> };
let world: Record<'laptop' | 'server', Behaviour> = { laptop: {}, server: {} };

let lastForwardHeaders: Headers | null = null;

function stub() {
  vi.stubGlobal('fetch', async (input: string | URL, init?: RequestInit) => {
    const url = String(input);
    calls.push(url);
    if (!url.endsWith('/api/ping')) lastForwardHeaders = new Headers(init?.headers);
    const which = url.startsWith(LAPTOP) ? 'laptop' : url.startsWith(SERVER) ? 'server' : null;
    if (!which) throw new Error('unexpected address ' + url);
    const b = world[which];
    if (b.down) throw new Error('connect ECONNREFUSED');
    if (new URL(url).pathname === '/api/ping') {
      if (b.hold) await b.hold; // a slow look: the test decides when it finishes
      return Response.json({ ok: true, node: which, role: b.role ?? 'standby', epoch: b.epoch ?? 1 });
    }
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

  it('tells the server a click is an in-page navigation (Next hides the RSC header from the middleware; Next-Url stays)', async () => {
    world.laptop = { role: 'active', epoch: 3 };
    const middleware = await door();
    await middleware(new NextRequest(`${ORIGIN}/inbox`, { headers: { 'next-url': '/dashboard' } }));
    expect(lastForwardHeaders?.get('rsc')).toBe('1');
    await middleware(new NextRequest(`${ORIGIN}/inbox`, { headers: html }));
    expect(lastForwardHeaders?.get('rsc')).toBeNull(); // an ordinary page visit is left alone
  });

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

describe('front door with an old picture of the servers (older than 15 s, younger than 2 minutes)', () => {
  const pending: Promise<unknown>[] = [];
  const event = { waitUntil: (p: Promise<unknown>) => void pending.push(p) } as unknown as import('next/server').NextFetchEvent;
  const pings = () => calls.filter((u) => u.endsWith('/api/ping')).length;

  beforeEach(() => {
    pending.length = 0;
    vi.useFakeTimers({ toFake: ['Date'] }); // only the clock: promises and the abort timers keep running
  });
  afterEach(() => {
    vi.useRealTimers();
  });
  const later = (ms: number) => vi.setSystemTime(Date.now() + ms);

  it('answers a read at once from the old picture and looks again in the background', async () => {
    world.laptop = { role: 'active', epoch: 1 };
    const middleware = await door();
    await middleware(new NextRequest(`${ORIGIN}/warm`, { headers: html }), event);
    later(30_000);
    let release!: () => void;
    world.laptop = { role: 'active', epoch: 1, hold: new Promise<void>((r) => (release = r)) }; // the new look is slow
    const before = pings();
    const res = await middleware(new NextRequest(`${ORIGIN}/inbox`, { headers: html }), event);
    expect(await res.text()).toBe('hello from the laptop'); // did not wait for the slow look
    release();
    await Promise.all(pending);
    expect(pings() - before).toBe(2); // one look per server, done in the background
    expect(pending.length).toBeGreaterThan(0); // the edge instance was told to stay alive for it
  });

  it('uses what the background look found for the next request', async () => {
    world.laptop = { role: 'active', epoch: 1 };
    const middleware = await door();
    await middleware(new NextRequest(`${ORIGIN}/warm`, { headers: html }), event);
    later(30_000);
    world.laptop = { role: 'standby', epoch: 2, standbyHeader: true };
    world.server = { role: 'active', epoch: 2 };
    const first = await middleware(new NextRequest(`${ORIGIN}/one`, { headers: html }), event); // old picture: tries the laptop, finds it on standby
    expect(await first.text()).toBe('hello from the server'); // and is not shown the paused page: the door looks again and uses the server
    await Promise.all(pending);
    calls.length = 0;
    const second = await middleware(new NextRequest(`${ORIGIN}/two`, { headers: html }), event);
    expect(await second.text()).toBe('hello from the server');
    expect(calls.filter((u) => u.startsWith(LAPTOP))).toEqual([]); // straight to the server now
  });

  it('never uses an old picture for a write: it looks first and forwards to the server that is active now', async () => {
    world.laptop = { role: 'active', epoch: 1 };
    const middleware = await door();
    await middleware(new NextRequest(`${ORIGIN}/warm`, { headers: html }), event);
    later(30_000);
    world.laptop = { role: 'standby', epoch: 2 };
    world.server = { role: 'active', epoch: 2 };
    const post = await middleware(new NextRequest(`${ORIGIN}/api/thing`, { method: 'POST', body: '{}' }), event);
    expect(post.headers.get('x-middleware-rewrite')).toBe(`${SERVER}/api/thing`);
  });

  it('never uses an old picture that says nobody is active', async () => {
    world.laptop = { role: 'standby', epoch: 1 };
    world.server = { role: 'standby', epoch: 1 };
    const middleware = await door();
    const paused = await middleware(new NextRequest(`${ORIGIN}/warm`, { headers: html }), event);
    expect(paused.status).toBe(503);
    later(30_000);
    world.laptop = { role: 'active', epoch: 2 };
    const res = await middleware(new NextRequest(`${ORIGIN}/inbox`, { headers: html }), event);
    expect(await res.text()).toBe('hello from the laptop'); // waited for the fresh look instead of showing "paused"
  });

  it('still shows the paused page when the old picture points at a server that is gone and nobody else is active', async () => {
    world.laptop = { role: 'active', epoch: 1 };
    const middleware = await door();
    await middleware(new NextRequest(`${ORIGIN}/warm`, { headers: html }), event);
    later(30_000);
    world.laptop = { role: 'standby', epoch: 1, standbyHeader: true };
    world.server = { role: 'standby', epoch: 1 };
    const res = await middleware(new NextRequest(`${ORIGIN}/inbox`, { headers: html }), event);
    expect(res.status).toBe(503);
    expect(await res.text()).toContain('paused');
  }, 15_000);

  it('after 2 minutes the old picture is not used any more (the request waits for the look)', async () => {
    world.laptop = { role: 'active', epoch: 1 };
    const middleware = await door();
    await middleware(new NextRequest(`${ORIGIN}/warm`, { headers: html }), event);
    later(150_000);
    world.laptop = { role: 'standby', epoch: 2 };
    world.server = { role: 'active', epoch: 2 };
    const res = await middleware(new NextRequest(`${ORIGIN}/inbox`, { headers: html }), event);
    expect(await res.text()).toBe('hello from the server');
    expect(pending.length).toBe(0); // nothing left running in the background: the look was part of the request
  });

  it('a ping with ?watchdog= is never answered from an old picture', async () => {
    world.laptop = { role: 'active', epoch: 1 };
    const middleware = await door();
    await middleware(new NextRequest(`${ORIGIN}/warm`, { headers: html }), event);
    later(30_000);
    world.laptop = { role: 'standby', epoch: 1 };
    const res = await middleware(new NextRequest(`${ORIGIN}/api/ping?watchdog=1`), event);
    expect(res.headers.get('x-mailflow-upstreams')).toContain('laptop:standby:1');
  });
});
