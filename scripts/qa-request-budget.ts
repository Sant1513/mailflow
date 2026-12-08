/**
 * Real check (laptop standby + a running `next start`, throwaway organisation): after the Vercel request-saving changes
 * (service worker / manifest / install banner only in the signed-in app, no session polling, no page pre-fetch at install),
 * the signed-in app still works: it registers the (small) service worker and links the manifest, nothing asks
 * /api/auth/session on load or focus, Sign out still signs out, and "Continue with Google" still starts the sign-in.
 * Public pages must not register a worker or pre-fetch anything.
 *   BASE_URL=http://127.0.0.1:3000 npx tsx --env-file=.env scripts/qa-request-budget.ts
 */
import 'dotenv/config';
import crypto from 'node:crypto';
import puppeteer from 'puppeteer-core';
import { Role } from '@prisma/client';
import { prisma } from '../lib/db/client';

const BASE = process.env.BASE_URL ?? 'http://127.0.0.1:3000';
let pass = 0, fail = 0;
const check = (n: string, ok: boolean, x?: unknown) => { ok ? pass++ : fail++; console.log(`${ok ? 'PASS' : 'FAIL'} ${n}${ok ? '' : ' ' + String(JSON.stringify(x) ?? 'no detail').slice(0, 400)}`); };
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const stamp = Date.now();
const DOMAIN = `qrb-${stamp}.test`;

async function main() {
  if (!/:5433\//.test(process.env.DATABASE_URL ?? '')) throw new Error('Run against the laptop standby (5433) only.');
  const org = await prisma.organization.create({ data: { name: `QRB ${stamp}`, allowedDomain: DOMAIN } });
  const browser = await puppeteer.launch({ executablePath: 'C:/Program Files/Google/Chrome/Application/chrome.exe', headless: true });
  try {
    const unit = await prisma.orgUnit.create({ data: { organizationId: org.id, name: 'QA team' } });
    const admin = await prisma.user.create({ data: { organizationId: org.id, orgUnitId: unit.id, googleId: `qrb-${stamp}`, email: `qrb+${stamp}@${DOMAIN}`, name: 'QRB Admin', role: Role.ADMIN } });
    await prisma.workspace.create({ data: { organizationId: org.id, orgUnitId: unit.id, ownerId: admin.id, name: `QRB ws ${stamp}` } });
    const token = crypto.randomBytes(32).toString('hex');
    await prisma.session.create({ data: { sessionToken: token, userId: admin.id, expires: new Date(Date.now() + 3600_000) } });
    const host = new URL(BASE).hostname;

    // ── signed in ────────────────────────────────────────────────────
    const ctx = await browser.createBrowserContext();
    const page = await ctx.newPage();
    await page.setViewport({ width: 1400, height: 900 });
    // The live laptop server (HTTPS address in app.env) expects the secure cookie name; a plain `next start` on http does not.
    //   COOKIE_NAME=__Secure-next-auth.session-token BASE_URL=http://127.0.0.1:3100 npx tsx --env-file=.env scripts/qa-request-budget.ts
    const cookieName = process.env.COOKIE_NAME ?? 'next-auth.session-token';
    await page.setCookie({ name: cookieName, value: token, domain: host, path: '/', secure: cookieName.startsWith('__Secure-') });
    const seen: string[] = [];
    page.on('request', (r) => seen.push(new URL(r.url()).pathname));
    const errors: string[] = [];
    page.on('pageerror', (e: unknown) => errors.push(String((e as Error).message).slice(0, 200)));
    await page.goto(`${BASE}/dashboard`, { waitUntil: 'networkidle2', timeout: 180_000 });
    await sleep(5000);
    check('signed in: the dashboard loads', page.url().endsWith('/dashboard'), page.url());
    check('signed in: the manifest is linked', !!(await page.$('link[rel=manifest]')));
    check('signed in: the iOS web-app meta is present', !!(await page.$('meta[name="mobile-web-app-capable"], meta[name="apple-mobile-web-app-capable"]')));
    const regs = await page.evaluate(async () => (await navigator.serviceWorker.getRegistrations()).map((r) => (r.active ?? r.installing ?? r.waiting)?.scriptURL));
    check('signed in: the service worker is registered', regs.length === 1 && String(regs[0]).endsWith('/sw.js'), regs);
    const cacheKeys = await page.evaluate(async () => caches.keys());
    // (the v2 cache is only created when the worker first serves a hashed file, so it may not exist yet)
    check('signed in: no old v1 cache, at most the v2 cache', cacheKeys.every((k) => k === 'mailflow-v2'), cacheKeys);
    const cachedPages = (await page.evaluate(`(async () => { const c = await caches.open('mailflow-v2'); return (await c.keys()).map((r) => new URL(r.url).pathname).filter((p) => !p.startsWith('/_next/static/')); })()`)) as string[];
    check('signed in: no app pages were pre-fetched into the cache', cachedPages.length === 0, cachedPages);
    check('signed in: no /api/auth/session call on load', !seen.includes('/api/auth/session'), seen.filter((p) => p.startsWith('/api/auth')));
    await page.evaluate(() => { window.dispatchEvent(new Event('focus')); document.dispatchEvent(new Event('visibilitychange')); });
    await sleep(1500);
    check('signed in: none on window focus either', !seen.includes('/api/auth/session'));
    check('signed in: no page errors', errors.length === 0, errors);
    await page.screenshot({ path: `${process.env.SHOT_DIR ?? '.'}/budget-dashboard.png` });

    // Sign out (the user menu in the top bar, or the sidebar button).
    // (strings, not functions: tsx would wrap named helpers with an __name call that the page does not have)
    const clickSignOut = `(() => { const b = [...document.querySelectorAll('button')].find((x) => /sign out/i.test(x.textContent || '')); if (b) b.click(); return !!b; })()`;
    let clicked = await page.evaluate(clickSignOut);
    if (!clicked) {
      await page.evaluate(`(() => { const a = [...document.querySelectorAll('header button, nav button')].find((x) => /QRB|account|menu|profile/i.test((x.getAttribute('aria-label') || '') + ' ' + (x.textContent || ''))); if (a) a.click(); })()`);
      await sleep(800);
      clicked = await page.evaluate(clickSignOut);
    }
    check('signed in: a Sign out button is reachable', !!clicked);
    await page.waitForFunction(() => location.pathname === '/login', { timeout: 30_000 }).catch(() => undefined);
    await sleep(1500);
    check('Sign out lands on /login', new URL(page.url()).pathname === '/login', page.url());
    check('Sign out ended the session in the database', (await prisma.session.count({ where: { sessionToken: token } })) === 0);
    await ctx.close();

    // ── public pages ─────────────────────────────────────────────────
    const pub = await (await browser.createBrowserContext()).newPage();
    const pubSeen: string[] = [];
    pub.on('request', (r) => pubSeen.push(new URL(r.url()).pathname));
    await pub.goto(`${BASE}/unsubscribe/not-a-real-token`, { waitUntil: 'networkidle2', timeout: 120_000 });
    await sleep(4000);
    check('unsubscribe page: no worker, manifest or app-page pre-fetch', !pubSeen.some((p) => p === '/sw.js' || p === '/manifest.json' || p === '/inbox' || p === '/dashboard' || p === '/campaigns' || p === '/api/auth/session'), pubSeen.filter((p) => !p.startsWith('/_next/static/')));
    check('unsubscribe page: no service worker registered', (await pub.evaluate(async () => (await navigator.serviceWorker.getRegistrations()).length)) === 0);
    check('unsubscribe page: still shows its message', /invalid or has expired/i.test(await pub.$eval('body', (b) => (b as HTMLElement).innerText)));

    // ── Continue with Google still starts the sign-in without the session provider ────
    const login = await (await browser.createBrowserContext()).newPage();
    await login.setRequestInterception(true);
    const posts: string[] = [];
    let googleHit = '';
    login.on('request', (r) => {
      const u = new URL(r.url());
      if (u.hostname.endsWith('google.com')) { googleHit = u.hostname + u.pathname; void r.abort(); return; }
      if (r.method() === 'POST') posts.push(u.pathname);
      void r.continue();
    });
    await login.goto(`${BASE}/login`, { waitUntil: 'networkidle2', timeout: 120_000 });
    const gone = (await login.evaluate(`(() => { const b = [...document.querySelectorAll('button, a')].find((x) => /google/i.test(x.textContent || '')); if (b) b.click(); return !!b; })()`)) as boolean;
    await sleep(4000);
    check('login: the Google button is there and starts the sign-in (POST to /api/auth/signin/google, then on to Google)', gone && posts.includes('/api/auth/signin/google') && googleHit.startsWith('accounts.google.com'), { gone, posts, googleHit });
  } finally {
    await browser.close();
    const users = (await prisma.user.findMany({ where: { organizationId: org.id }, select: { id: true } })).map((u) => u.id);
    await prisma.session.deleteMany({ where: { userId: { in: users } } });
    await prisma.auditLog.deleteMany({ where: { organizationId: org.id } });
    await prisma.workspace.deleteMany({ where: { organizationId: org.id } });
    await prisma.user.deleteMany({ where: { organizationId: org.id } });
    await prisma.orgUnit.deleteMany({ where: { organizationId: org.id } });
    await prisma.organization.delete({ where: { id: org.id } });
    await prisma.$disconnect();
  }
  console.log(`\n${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
}
main().catch((e) => { console.error(e); process.exit(2); });
