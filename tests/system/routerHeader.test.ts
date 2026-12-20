import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';

// The server's own middleware (MAILFLOW_SERVER=laptop, also the Oracle server): Next removes the RSC header from what a
// middleware sees, so a page read forwarded by the Vercel front door arrived without it and was answered with a whole HTML
// page, which made the browser reload the page on every click. A read that carries Next-Url is an in-page navigation.
const ORIGIN = 'https://mailflowbymasai.vercel.app';

async function run(req: NextRequest) {
  vi.resetModules();
  const { middleware } = await import('../../middleware');
  return middleware(req);
}

beforeEach(() => {
  process.env.MAILFLOW_SERVER = 'laptop';
});
afterEach(() => {
  delete process.env.MAILFLOW_SERVER;
});

describe('server middleware: in-page navigation reads', () => {
  it('puts the RSC header back on a read that carries Next-Url (what the front door forwards)', async () => {
    const res = await run(new NextRequest(`${ORIGIN}/inbox`, { headers: { 'next-url': '/dashboard', cookie: 'a=b' } }));
    expect(res.headers.get('x-middleware-next')).toBe('1');
    expect(res.headers.get('x-middleware-request-rsc')).toBe('1');
    const names = (res.headers.get('x-middleware-override-headers') ?? '').split(',');
    expect(names).toContain('rsc');
    expect(names).toContain('next-url');
    expect(names).toContain('cookie'); // nothing else is lost on the way
    expect(res.headers.get('x-middleware-request-cookie')).toBe('a=b');
  });

  it('does the same for a HEAD read', async () => {
    const res = await run(new NextRequest(`${ORIGIN}/inbox`, { method: 'HEAD', headers: { 'next-url': '/dashboard' } }));
    expect(res.headers.get('x-middleware-request-rsc')).toBe('1');
  });

  it('leaves an ordinary page request alone', async () => {
    const res = await run(new NextRequest(`${ORIGIN}/inbox`, { headers: { accept: 'text/html' } }));
    expect(res.headers.get('x-middleware-next')).toBe('1');
    expect(res.headers.get('x-middleware-override-headers')).toBeNull();
    expect(res.headers.get('x-middleware-request-rsc')).toBeNull();
  });

  it('leaves writes alone, even with Next-Url', async () => {
    const res = await run(new NextRequest(`${ORIGIN}/api/thing`, { method: 'POST', body: '{}', headers: { 'next-url': '/dashboard' } }));
    expect(res.headers.get('x-middleware-override-headers')).toBeNull();
  });

  it('does not touch anything on the front door itself (the cloud copy)', async () => {
    delete process.env.MAILFLOW_SERVER;
    delete process.env.MAILFLOW_UPSTREAMS;
    delete process.env.MAILFLOW_LAPTOP_URL;
    // No servers configured: the door falls through to NextResponse.next() for a cloud-active switch; just make sure it does not throw.
    vi.stubGlobal('fetch', async () => Response.json({ activeServer: 'cloud', switching: null, laptopUrl: null }));
    const res = await run(new NextRequest(`${ORIGIN}/inbox`, { headers: { 'next-url': '/dashboard' } }));
    vi.unstubAllGlobals();
    expect(res.headers.get('x-middleware-request-rsc')).toBeNull();
  });
});
