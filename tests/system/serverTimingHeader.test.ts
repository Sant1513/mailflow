import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';
import { upstreamTiming } from '@/lib/system/frontDoor';

// The front door tells the browser how long the cloud waited for the server (Server-Timing), so the connection pill in the
// top bar can tell a slow link to the laptop from a slow connection of the person's own. No extra request is made for it.
vi.mock('@/lib/app-url', () => ({ appBaseUrl: () => 'https://mailflowbymasai.vercel.app' }));

const LAPTOP = 'https://laptop.example.ts.net';
const SERVER = 'https://server.example.ts.net';
const ORIGIN = 'https://mailflowbymasai.vercel.app';
const html = { accept: 'text/html' };
const calls: string[] = [];

async function door() {
  vi.resetModules();
  return (await import('../../middleware')).middleware;
}

/** Parses `Server-Timing` the way the browser does: name;dur=1;desc="x", ... */
function entries(header: string | null) {
  return (header ?? '').split(',').map((part) => {
    const [name, ...params] = part.trim().split(';');
    const get = (k: string) => params.map((p) => p.trim()).find((p) => p.startsWith(`${k}=`))?.slice(k.length + 1).replace(/^"|"$/g, '');
    return { name, dur: get('dur') === undefined ? undefined : Number(get('dur')), desc: get('desc') };
  });
}

afterEach(() => {
  delete process.env.MAILFLOW_UPSTREAMS;
  delete process.env.MAILFLOW_LAPTOP_URL;
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('upstreamTiming', () => {
  it('writes the duration in whole milliseconds and the number of tries', () => {
    expect(upstreamTiming('laptop', 412.6, 1)).toBe('laptop;dur=413, tries;desc="1"');
    expect(upstreamTiming('server', 0, 3)).toBe('server;dur=0, tries;desc="3"');
  });
  it('is safe for any label, time or count', () => {
    expect(upstreamTiming('Bad Label;x', 5, 1)).toBe('laptop;dur=5, tries;desc="1"');
    expect(upstreamTiming('laptop', -4, 0)).toBe('laptop;dur=0, tries;desc="1"');
  });
});

describe('front door pinned to the laptop adds Server-Timing', () => {
  beforeEach(() => {
    calls.length = 0;
    process.env.MAILFLOW_LAPTOP_URL = LAPTOP;
  });

  it('puts the wait for the laptop and one try on a read that worked first time', async () => {
    vi.stubGlobal('fetch', async (input: string | URL) => {
      calls.push(String(input));
      await new Promise((r) => setTimeout(r, 30));
      return new Response('hello', { status: 200, headers: { 'content-type': 'text/html' } });
    });
    const middleware = await door();
    const res = await middleware(new NextRequest(`${ORIGIN}/dashboard`, { headers: html }));
    expect(res.status).toBe(200);
    const [laptop, tries] = entries(res.headers.get('server-timing'));
    expect(laptop!.name).toBe('laptop');
    expect(laptop!.dur).toBeGreaterThanOrEqual(25);
    expect(laptop!.dur).toBeLessThan(2000);
    expect(tries).toMatchObject({ name: 'tries', desc: '1' });
    expect(calls).toEqual([`${LAPTOP}/dashboard`]); // still one request to the laptop: nothing extra was sent
  });

  it('counts the failed tries and the pauses between them in the time, and in the number of tries', async () => {
    let n = 0;
    vi.stubGlobal('fetch', async () => {
      n++;
      if (n < 3) throw new Error('connect ECONNRESET');
      return new Response('finally', { status: 200 });
    });
    const middleware = await door();
    const res = await middleware(new NextRequest(`${ORIGIN}/inbox`, { headers: html }));
    expect(await res.text()).toBe('finally');
    const [laptop, tries] = entries(res.headers.get('server-timing'));
    expect(tries).toMatchObject({ name: 'tries', desc: '3' });
    expect(laptop!.dur).toBeGreaterThanOrEqual(850); // 300 ms + 600 ms of waiting between the tries
  }, 15_000);

  it('keeps what the laptop itself already said in Server-Timing', async () => {
    vi.stubGlobal('fetch', async () => new Response('x', { status: 200, headers: { 'server-timing': 'app;dur=12' } }));
    const middleware = await door();
    const res = await middleware(new NextRequest(`${ORIGIN}/dashboard`, { headers: html }));
    const names = entries(res.headers.get('server-timing')).map((e) => e.name);
    expect(names).toEqual(['app', 'laptop', 'tries']);
  });

  it('also marks pages that redirect, static files and API reads (everything that is forwarded)', async () => {
    vi.stubGlobal('fetch', async (input: string | URL) => {
      const path = new URL(String(input)).pathname;
      if (path === '/old') return new Response(null, { status: 307, headers: { location: `${LAPTOP}/new` } });
      return new Response('ok', { status: 200 });
    });
    const middleware = await door();
    for (const p of ['/old', '/_next/static/chunks/main.js', '/api/server-info']) {
      const res = await middleware(new NextRequest(`${ORIGIN}${p}`, { headers: html }));
      expect(entries(res.headers.get('server-timing'))[0]!.name, p).toBe('laptop');
    }
  });

  it('adds nothing to the paused page when the laptop is off', async () => {
    vi.stubGlobal('fetch', async () => {
      throw new Error('connect ECONNREFUSED');
    });
    const middleware = await door();
    const res = await middleware(new NextRequest(`${ORIGIN}/inbox`, { headers: html }));
    expect(res.status).toBe(503);
    expect(res.headers.get('server-timing')).toBeNull();
  }, 15_000);

  it('does not mark a laptop that is on standby (it is not serving MailFlow)', async () => {
    vi.stubGlobal('fetch', async () => new Response('standby', { status: 503, headers: { 'x-mailflow-standby': '1' } }));
    const middleware = await door();
    const res = await middleware(new NextRequest(`${ORIGIN}/inbox`, { headers: html }));
    expect(res.headers.get('server-timing')).toBeNull();
  }, 15_000);

  it('leaves writes alone (they are forwarded once, as a rewrite, and cannot carry the header)', async () => {
    vi.stubGlobal('fetch', async () => new Response('x'));
    const middleware = await door();
    const res = await middleware(new NextRequest(`${ORIGIN}/api/contacts`, { method: 'POST', body: '{}' }));
    expect(res.headers.get('server-timing')).toBeNull();
  });
});

describe('front door with two servers adds Server-Timing named after the server that answered', () => {
  beforeEach(() => {
    process.env.MAILFLOW_UPSTREAMS = `laptop=${LAPTOP},server=${SERVER}`;
    vi.stubGlobal('fetch', async (input: string | URL) => {
      const url = String(input);
      const which = url.startsWith(LAPTOP) ? 'laptop' : 'server';
      if (new URL(url).pathname === '/api/ping') return Response.json({ ok: true, node: which, role: which === 'server' ? 'active' : 'standby', epoch: 2 });
      return new Response(`from the ${which}`, { status: 200 });
    });
  });

  it('names the entry after the active server', async () => {
    const middleware = await door();
    const res = await middleware(new NextRequest(`${ORIGIN}/dashboard`, { headers: html }));
    expect(await res.text()).toBe('from the server');
    const [first, tries] = entries(res.headers.get('server-timing'));
    expect(first!.name).toBe('server');
    expect(tries).toMatchObject({ name: 'tries', desc: '1' });
  });

  it('keeps the pinging answer\'s own headers next to it', async () => {
    const middleware = await door();
    const res = await middleware(new NextRequest(`${ORIGIN}/api/ping`));
    expect(res.headers.get('x-mailflow-upstreams')).toContain('server:active:2');
    expect(entries(res.headers.get('server-timing'))[0]!.name).toBe('server');
  });
});
