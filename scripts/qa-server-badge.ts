/**
 * Real check: the "which server" pill in the top bar, in headless Chrome with a throwaway admin.
 * It must name the machine that answers (Laptop on Windows, Oracle server on Linux, Cloud on Vercel), sit before the
 * theme switch, be readable by screen readers, and /api/server-info must refuse people who are not signed in.
 *   BASE_URL=http://localhost:3000 npx tsx --env-file=.env scripts/qa-server-badge.ts
 * Against the live laptop server (HTTPS address in app.env, so the secure cookie name):
 *   COOKIE_NAME=__Secure-next-auth.session-token BASE_URL=http://127.0.0.1:3100 EXPECT=Laptop SHOT=C:/path/badge.png npx tsx --env-file=.env scripts/qa-server-badge.ts
 * EXPECT is the label that should show; SHOT (optional) saves a picture of the top bar.
 */
import crypto from 'node:crypto';
import puppeteer from 'puppeteer-core';
import { Role } from '@prisma/client';
import { prisma } from '../lib/db/client';

const BASE = process.env.BASE_URL ?? 'http://localhost:3000';
let pass = 0, fail = 0;
const check = (n: string, ok: boolean, x?: unknown) => { ok ? pass++ : fail++; console.log(`${ok ? 'PASS' : 'FAIL'} ${n}${ok ? '' : ' ' + JSON.stringify(x)}`); };

async function main() {
  if (!/:5433\//.test(process.env.DATABASE_URL ?? '')) throw new Error('Run against the laptop database (5433) only.');
  const org = await prisma.organization.findFirstOrThrow({ where: { allowedDomain: 'masaischool.com' } });
  const tag = Date.now();
  const u = await prisma.user.create({ data: { organizationId: org.id, googleId: `qa-sb-${tag}`, email: `qa-sb-${tag}@masaischool.com`, name: 'QA Server Badge', role: Role.SUPER_ADMIN } });
  const w = await prisma.workspace.create({ data: { organizationId: org.id, ownerId: u.id, name: 'QA badge ws' } });
  const token = crypto.randomBytes(32).toString('hex');
  await prisma.session.create({ data: { sessionToken: token, userId: u.id, expires: new Date(Date.now() + 3600_000) } });
  const browser = await puppeteer.launch({ executablePath: 'C:/Program Files/Google/Chrome/Application/chrome.exe', headless: true });
  try {
    // Signed out: the endpoint says no (it names the machine, so it is not public).
    const anon = await fetch(`${BASE}/api/server-info`, { redirect: 'manual' });
    check('signed out: /api/server-info is refused', anon.status === 401 || anon.status === 403 || anon.status === 307 || anon.status === 302, anon.status);

    const page = await browser.newPage();
    await page.setViewport({ width: 1500, height: 900 });
    const host = new URL(BASE).hostname;
    const cookieName = process.env.COOKIE_NAME ?? 'next-auth.session-token';
    await page.setCookie({ name: cookieName, value: token, domain: host, path: '/', secure: cookieName.startsWith('__Secure-') });
    await page.goto(`${BASE}/dashboard`, { waitUntil: 'networkidle2', timeout: 120_000 });
    const pill = await page.waitForSelector('[role="status"][aria-label^="Server:"]', { timeout: 30_000 }).catch(() => null);
    check('the pill is in the top bar', Boolean(pill));
    const info = await page.evaluate(() => {
      const el = document.querySelector('[role="status"][aria-label^="Server:"]') as HTMLElement | null;
      if (!el) return null;
      const theme = document.querySelector('[role="group"][aria-label^="Theme"]') as HTMLElement | null;
      return {
        text: el.textContent?.trim() ?? '',
        aria: el.getAttribute('aria-label'),
        title: el.getAttribute('title'),
        dot: el.querySelector('span')?.className ?? '',
        beforeTheme: theme ? Boolean(el.compareDocumentPosition(theme) & Node.DOCUMENT_POSITION_FOLLOWING) : null,
        height: Math.round(el.getBoundingClientRect().height),
      };
    });
    const expected = process.env.EXPECT;
    if (expected) check(`it names the server: ${expected}`, info?.text === expected && info?.aria === `Server: ${expected}`, info);
    else check('it names a server', Boolean(info?.text), info);
    check('green dot while the server answers', Boolean(info?.dot.includes('bg-emerald-500')), info?.dot);
    check('hover text says where you are', Boolean(info?.title?.startsWith('You are on the ')), info?.title);
    check('it sits before the theme switch, same height (36 px)', info?.beforeTheme === true && info?.height === 36, info);
    const api = await page.evaluate(async () => { const r = await fetch('/api/server-info'); return { status: r.status, body: await r.json() }; });
    check('signed in: /api/server-info answers with the machine', api.status === 200 && typeof api.body.label === 'string' && ['laptop', 'oracle', 'cloud', 'server'].includes(api.body.kind), api);
    // A narrower desktop window shows the dot and icon only; the label returns on wide screens.
    await page.setViewport({ width: 1100, height: 900 });
    const narrow = await page.evaluate(() => { const l = document.querySelector('[role="status"][aria-label^="Server:"] span.hidden') as HTMLElement | null; return l ? getComputedStyle(l).display : 'none'; });
    check('on a narrower desktop window only the dot and icon show', narrow === 'none', narrow);
    await page.setViewport({ width: 1500, height: 900 });
    if (process.env.SHOT) {
      // The top bar (the side menu has the same glass-nav class), as a clipped picture of the page.
      const box = await page.evaluate(() => {
        const r = document.querySelector('[role="status"][aria-label^="Server:"]')?.closest('.glass-nav')?.getBoundingClientRect();
        return r ? { x: r.x, y: r.y, width: r.width, height: r.height } : null;
      });
      if (box) await page.screenshot({ path: process.env.SHOT as `${string}.png`, clip: { x: Math.max(0, box.x - 8), y: Math.max(0, box.y - 8), width: box.width + 16, height: box.height + 16 } });
      console.log(box ? `picture: ${process.env.SHOT}` : 'picture: top bar not found');
    }
  } finally {
    await browser.close();
    await prisma.auditLog.deleteMany({ where: { actorId: u.id } }).catch(() => undefined);
    await prisma.session.deleteMany({ where: { userId: u.id } });
    await prisma.workspaceMember.deleteMany({ where: { userId: u.id } });
    await prisma.workspace.deleteMany({ where: { ownerId: u.id } });
    await prisma.user.deleteMany({ where: { id: u.id } });
  }
  console.log(`${pass} passed, ${fail} failed`);
  await prisma.$disconnect();
  process.exit(fail ? 1 : 0);
}
main().catch(async (e) => { console.error(e); await prisma.$disconnect(); process.exit(2); });
