import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';

// The front door pinned to the laptop (MAILFLOW_LAPTOP_URL): it must never need the cloud
// database, and when the laptop is off it must pause, not fall back to anything.
vi.mock('@/lib/app-url', () => ({ appBaseUrl: () => 'https://mailflowbymasai.vercel.app' }));
const { middleware } = await import('../../middleware');
const { encodeTrackingToken, signClickDestination } = await import('@/lib/email/tracking');

const LAPTOP = 'https://laptop.example.ts.net';
const ORIGIN = 'https://mailflowbymasai.vercel.app';
const html = { accept: 'text/html' };
const calls: string[] = [];

function laptop(handler: (url: string) => Response | Promise<Response>) {
  vi.stubGlobal('fetch', async (input: string | URL) => {
    const url = String(input);
    calls.push(url);
    return handler(url);
  });
}

beforeEach(() => {
  calls.length = 0;
  process.env.MAILFLOW_LAPTOP_URL = LAPTOP;
});
afterEach(() => {
  delete process.env.MAILFLOW_LAPTOP_URL;
  vi.unstubAllGlobals();
});

describe('the laptop\'s own copy of the app', () => {
  afterEach(() => {
    delete process.env.MAILFLOW_SERVER;
  });

  it('answers everything itself: no forwarding, no skipped timers, no switching page', async () => {
    process.env.MAILFLOW_SERVER = 'laptop';
    laptop(() => new Response('must not be called'));
    for (const path of ['/dashboard', '/api/ping', '/api/cron/send-queue', '/api/system/state']) {
      const res = await middleware(new NextRequest(`${ORIGIN}${path}`, { headers: html }));
      expect(res.headers.get('x-middleware-next')).toBe('1'); // passed on to the app
    }
    expect(calls).toEqual([]);
  });
});

describe('front door pinned to the laptop', () => {
  it('forwards pages to the laptop without ever reading the cloud switch', async () => {
    laptop(() => new Response('hello from the laptop', { status: 200 }));
    const res = await middleware(new NextRequest(`${ORIGIN}/dashboard?x=1`, { headers: html }));
    expect(res.status).toBe(200);
    expect(await res.text()).toBe('hello from the laptop');
    expect(calls).toEqual([`${LAPTOP}/dashboard?x=1`]);
    expect(calls.some((u) => u.includes('/api/system/state'))).toBe(false);
  });

  it('never runs the cloud timers: the laptop has its own schedule', async () => {
    laptop(() => new Response('should not be called'));
    const res = await middleware(new NextRequest(`${ORIGIN}/api/cron/send-queue`));
    expect(await res.json()).toMatchObject({ skipped: expect.any(String) });
    expect(calls).toEqual([]);
  });

  it('pauses (503, "paused" page) when the laptop is off, and does not move anywhere else', async () => {
    laptop(() => {
      throw new Error('connect ECONNREFUSED');
    });
    const res = await middleware(new NextRequest(`${ORIGIN}/inbox`, { headers: html }));
    expect(res.status).toBe(503);
    const body = await res.text();
    expect(body).toContain('paused');
    expect(body).not.toContain('moves to the cloud');
    expect(calls.every((u) => u.startsWith(LAPTOP))).toBe(true);
  }, 15_000);

  it('a tunnel error (502) from the laptop side also ends as the paused page', async () => {
    laptop(() => new Response('bad gateway', { status: 502 }));
    const res = await middleware(new NextRequest(`${ORIGIN}/inbox`, { headers: html }));
    expect(res.status).toBe(503);
    expect(await res.text()).toContain('paused');
  }, 15_000);

  it('email links still behave while the laptop is off', async () => {
    laptop(() => {
      throw new Error('connect ECONNREFUSED');
    });
    const token = encodeTrackingToken({ campaignId: 'c', emailJobId: 'j', email: 'a@b.com' });
    const dest = 'https://www.masaischool.com/apply';
    const q = new URLSearchParams({ u: dest, s: signClickDestination(token, dest) });
    const click = await middleware(new NextRequest(`${ORIGIN}/api/track/click/${token}?${q}`));
    expect(click.status).toBe(302);
    expect(click.headers.get('location')).toBe(dest);
    const pixel = await middleware(new NextRequest(`${ORIGIN}/api/track/open/${token}`));
    expect(pixel.status).toBe(200);
    expect(pixel.headers.get('content-type')).toBe('image/gif');
    const unsub = await middleware(new NextRequest(`${ORIGIN}/unsubscribe/abc`, { headers: html }));
    expect(unsub.status).toBe(503);
  }, 30_000);
});
