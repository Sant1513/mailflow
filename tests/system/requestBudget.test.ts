import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';
// @ts-expect-error next.config.mjs has no type declarations
import nextConfig from '../../next.config.mjs';

/**
 * Every browser request to MailFlow goes through Vercel (billed per request) to the laptop. A
 * Vercel "Flat Rate CDN" email on 2026-12-08 showed 1.4M requests in a cycle, most of them
 * public pages (unsubscribe links opened by mail scanners) dragging the whole app along:
 * manifest, service worker, a pre-fetch of four app pages that each redirected to /login,
 * and a session check. These tests keep those costs out of the public pages.
 */
const root = path.join(__dirname, '..', '..');
const read = (p: string) => fs.readFileSync(path.join(root, p), 'utf8');

describe('public pages stay light', () => {
  it('the root layout (every page, including unsubscribe/sign/RSVP/login) has no service worker, install banner or manifest', () => {
    const src = read('app/layout.tsx');
    expect(src).not.toMatch(/import .*(SwRegistration|InstallPrompt)|<(SwRegistration|InstallPrompt)|manifest:/);
  });

  it('the signed-in app layout is where the service worker, install banner and manifest live', () => {
    const src = read('app/(app)/layout.tsx');
    expect(src).toMatch(/<SwRegistration \/>/);
    expect(src).toMatch(/<InstallPrompt \/>/);
    expect(src).toMatch(/manifest: '\/manifest\.json'/);
  });

  it('nothing fetches the session on every page load and window focus', () => {
    expect(read('app/providers.tsx')).not.toMatch(/import .*SessionProvider|<SessionProvider/);
    // No client code reads the session (useSession needs the provider); signIn/signOut work without it.
    const offenders: string[] = [];
    const walk = (dir: string) => {
      for (const e of fs.readdirSync(path.join(root, dir), { withFileTypes: true })) {
        const rel = `${dir}/${e.name}`;
        if (e.isDirectory()) walk(rel);
        else if (/\.tsx?$/.test(e.name) && /useSession\s*\(/.test(read(rel))) offenders.push(rel);
      }
    };
    walk('app');
    walk('components');
    expect(offenders).toEqual([]);
  });
});

describe('next.config cache headers', () => {
  it('lets browsers keep the logo, icons and manifest for a day instead of asking for them on every page view', async () => {
    const rules: { source: string; headers: { key: string; value: string }[] }[] = await nextConfig.headers();
    for (const source of ['/icons/:path*', '/brand/:path*', '/manifest.json']) {
      const rule = rules.find((r) => r.source === source);
      expect(rule, source).toBeTruthy();
      expect(rule!.headers.find((h) => h.key === 'Cache-Control')?.value).toMatch(/max-age=86400/);
    }
  });

  it('lets browsers skip the service-worker update check for an hour', async () => {
    const rules: { source: string; headers: { key: string; value: string }[] }[] = await nextConfig.headers();
    expect(rules.find((r) => r.source === '/sw.js')?.headers.find((h) => h.key === 'Cache-Control')?.value).toBe('public, max-age=3600');
  });
});

describe('public/sw.js', () => {
  type Handler = (event: any) => void;
  function boot(fetchImpl: (r: any) => Promise<any>) {
    const handlers: Record<string, Handler> = {};
    const store = new Map<string, any>();
    const caches = {
      keys: async () => ['mailflow-v1', 'mailflow-v2'],
      delete: vi.fn(async () => true),
      open: async () => ({
        match: async (r: any) => store.get(r.url),
        put: async (r: any, res: any) => { store.set(r.url, res); },
      }),
    };
    const self = { addEventListener: (n: string, h: Handler) => { handlers[n] = h; }, skipWaiting: vi.fn(async () => undefined), clients: { claim: vi.fn(async () => undefined) }, location: { origin: 'https://mail.test' } };
    new Function('self', 'caches', 'fetch', 'URL', read('public/sw.js'))(self, caches, fetchImpl, URL);
    return { handlers, caches, self };
  }
  const req = (p: string, method = 'GET') => ({ url: `https://mail.test${p}`, method });
  const run = (h: Handler, request: any) => {
    let responded: Promise<any> | null = null;
    h({ request, respondWith: (p: Promise<any>) => { responded = p; } });
    return responded;
  };

  it('fetches nothing when it installs (v1 pre-fetched four app pages)', async () => {
    const fetchSpy = vi.fn(async () => ({ ok: true, clone() { return this; } }));
    const { handlers, self } = boot(fetchSpy);
    let waited: Promise<unknown> | null = null;
    handlers.install!({ waitUntil: (p: Promise<unknown>) => { waited = p; } });
    await waited;
    expect(fetchSpy).not.toHaveBeenCalled();
    expect(self.skipWaiting).toHaveBeenCalled();
  });

  it('removes the old v1 cache when it activates', async () => {
    const { handlers, caches } = boot(vi.fn());
    let waited: Promise<unknown> | null = null;
    handlers.activate!({ waitUntil: (p: Promise<unknown>) => { waited = p; } });
    await waited;
    expect(caches.delete).toHaveBeenCalledWith('mailflow-v1');
    expect(caches.delete).not.toHaveBeenCalledWith('mailflow-v2');
  });

  it('leaves pages, API calls, icons, other methods and other origins alone', () => {
    const { handlers } = boot(vi.fn());
    for (const r of [req('/dashboard'), req('/api/inbox'), req('/icons/icon.svg'), req('/_next/static/a.js', 'POST'), { url: 'https://cdn.test/_next/static/a.js', method: 'GET' }]) {
      expect(run(handlers.fetch!, r), JSON.stringify(r)).toBeNull();
    }
  });

  it('keeps hashed /_next/static files after the first load and never asks the network for them again', async () => {
    const fetchSpy = vi.fn(async () => ({ ok: true, clone() { return this; } }));
    const { handlers } = boot(fetchSpy);
    await run(handlers.fetch!, req('/_next/static/chunks/app-1.js'));
    await run(handlers.fetch!, req('/_next/static/chunks/app-1.js'));
    await run(handlers.fetch!, req('/_next/static/chunks/app-1.js'));
    expect(fetchSpy).toHaveBeenCalledTimes(1);
  });
});
