/**
 * Real check: the connection-strength pill in the top bar, in headless Chrome with a throwaway admin, through a copy of
 * the production front door (the same middleware.ts) in front of a throwaway server.
 *
 * It needs this arrangement (the supervisor and the door run from the same build; nothing here touches the real servers):
 *   - a throwaway server started by laptop-server/start.mjs with MAILFLOW_DATA, MAILFLOW_PG_PORT and MAILFLOW_APP_PORT of its own (app on 3171),
 *   - this script's own delay proxy on 3173 (it stands in for the Tailscale hop; it can be made slow, as a weak Wi-Fi would),
 *   - a second `next start` on 3172 with MAILFLOW_LAPTOP_URL=http://127.0.0.1:3173 (the "Vercel" side: middleware.ts forwards to the proxy).
 *
 *   DATABASE_URL=postgresql://…@127.0.0.1:<throwaway port>/… BASE_URL=http://127.0.0.1:3172 APP_URL=http://127.0.0.1:3171 \
 *     SHOT_DIR=C:/path/to/pictures npx tsx scripts/qa-connection-pill.ts
 *
 * It refuses to run against the live database (port 5433), Supabase or Neon. Pictures (SHOT_DIR): the top bar light and dark with
 * the details open, and the same with the cloud-to-laptop hop slowed down by 1.8 s and the Wi-Fi reading faked to 31% (the
 * network delay is real, only the Wi-Fi number in the answer is simulated, because the throwaway has no weak Wi-Fi).
 */
import crypto from 'node:crypto';
import http from 'node:http';
import path from 'node:path';
import puppeteer, { type Browser, type Page } from 'puppeteer-core';
import { Role } from '@prisma/client';
import { prisma } from '../lib/db/client';

const BASE = process.env.BASE_URL ?? 'http://127.0.0.1:3172';
const APP = process.env.APP_URL ?? 'http://127.0.0.1:3171';
const PROXY_PORT = Number(process.env.PROXY_PORT ?? 3173);
const SHOT_DIR = process.env.SHOT_DIR;
const PILL = 'button[aria-label^="Connection:"]';

let pass = 0, fail = 0;
const check = (n: string, ok: boolean, x?: unknown) => { ok ? pass++ : fail++; console.log(`${ok ? 'PASS' : 'FAIL'} ${n}${ok ? '' : ' ' + JSON.stringify(x)}`); };
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

function refuseLiveDatabase() {
  const url = process.env.DATABASE_URL ?? '';
  if (!/@(127\.0\.0\.1|localhost)[:/]/.test(url) || /:5433\//.test(url) || /supabase|neon\.tech/i.test(url)) {
    throw new Error('Refusing to run: DATABASE_URL must be a throwaway database on 127.0.0.1 (never the live laptop database on 5433, Supabase or Neon).');
  }
}

/** The stand-in for the hop between the cloud and the laptop: forwards everything to the app, after `delayMs`. */
function startProxy(state: { delayMs: number }) {
  const target = new URL(APP);
  const server = http.createServer(async (req, res) => {
    if (state.delayMs) await sleep(state.delayMs);
    const up = http.request({ host: target.hostname, port: target.port, path: req.url, method: req.method, headers: req.headers }, (r) => {
      res.writeHead(r.statusCode ?? 502, r.headers);
      r.pipe(res);
    });
    up.on('error', () => { res.writeHead(502); res.end(); });
    req.pipe(up);
  });
  return new Promise<http.Server>((resolve) => server.listen(PROXY_PORT, '127.0.0.1', () => resolve(server)));
}

async function theme(page: Page, which: 'Light' | 'Dark') {
  await page.click(`[role="group"][aria-label^="Theme"] button[title="${which}"]`);
  await sleep(400);
}

async function pillState(page: Page) {
  return page.evaluate((sel) => {
    const b = document.querySelector(sel) as HTMLElement | null;
    if (!b) return null;
    const badge = document.querySelector('[role="status"][aria-label^="Server:"]') as HTMLElement | null;
    const themeSwitch = document.querySelector('[role="group"][aria-label^="Theme"]') as HTMLElement | null;
    return {
      text: b.textContent?.trim() ?? '',
      aria: b.getAttribute('aria-label') ?? '',
      title: b.getAttribute('title') ?? '',
      cls: b.className,
      height: Math.round(b.getBoundingClientRect().height),
      afterBadge: badge ? Boolean(badge.compareDocumentPosition(b.parentElement as Node) & Node.DOCUMENT_POSITION_FOLLOWING) : null,
      beforeTheme: themeSwitch ? Boolean(b.compareDocumentPosition(themeSwitch) & Node.DOCUMENT_POSITION_FOLLOWING) : null,
      status: (document.querySelector('span[role="status"].sr-only') as HTMLElement | null)?.textContent ?? '',
    };
  }, PILL);
}

async function shoot(page: Page, name: string, open: boolean) {
  if (!SHOT_DIR) return;
  if (open && !(await page.$('[role="dialog"][aria-label="Connection details"]'))) await page.click(PILL);
  if (!open && (await page.$('[role="dialog"][aria-label="Connection details"]'))) await page.click(PILL);
  await sleep(300);
  // The details fade in, and headless Chrome only draws animation frames when asked (a finished animation can still be painted
  // part-way in the picture): switch animations off for the picture so the popover is shown as it is once the fade has ended.
  await page.evaluate(() => {
    if (document.getElementById('qa-no-animation')) return;
    const style = document.createElement('style');
    style.id = 'qa-no-animation';
    style.textContent = '*, *::before, *::after { animation: none !important; transition: none !important; }';
    document.head.appendChild(style);
  });
  await sleep(300);
  const box = await page.evaluate((sel) => {
    const bar = document.querySelector(sel)?.closest('.glass-nav')?.getBoundingClientRect();
    const dlg = document.querySelector('[role="dialog"][aria-label="Connection details"]')?.getBoundingClientRect();
    if (!bar) return null;
    const bottom = Math.max(bar.bottom, dlg?.bottom ?? 0);
    return { x: bar.x, y: bar.y, width: bar.width, height: bottom - bar.y };
  }, PILL);
  if (!box) return;
  const file = path.join(SHOT_DIR, `${name}.png`) as `${string}.png`;
  await page.screenshot({ path: file, clip: { x: Math.max(0, box.x - 8), y: Math.max(0, box.y - 8), width: box.width + 16, height: box.height + 16 } });
  console.log(`picture: ${file}`);
}

async function waitForNumbers(page: Page, minSamples: number) {
  await page.waitForFunction(
    (sel, n) => {
      const b = document.querySelector(sel);
      return b && /\d/.test(b.textContent ?? '') && performance.getEntriesByType('resource').length >= n;
    },
    { timeout: 60_000 },
    PILL,
    minSamples,
  );
  await sleep(1200); // the server-info answer and its timing entry pair up
}

async function main() {
  refuseLiveDatabase();
  const org = (await prisma.organization.findFirst({ where: { allowedDomain: 'qa.test' } })) ?? (await prisma.organization.create({ data: { name: 'QA conn org', allowedDomain: 'qa.test' } }));
  const unit = (await prisma.orgUnit.findFirst({ where: { organizationId: org.id } })) ?? (await prisma.orgUnit.create({ data: { organizationId: org.id, name: 'Team' } }));
  const tag = Date.now();
  const user = await prisma.user.create({ data: { organizationId: org.id, orgUnitId: unit.id, googleId: `qa-conn-${tag}`, email: `qa-conn-${tag}@qa.test`, name: 'QA Connection', role: Role.SUPER_ADMIN } });
  await prisma.workspace.create({ data: { organizationId: org.id, orgUnitId: unit.id, ownerId: user.id, name: 'QA conn ws' } });
  const token = crypto.randomBytes(32).toString('hex');
  await prisma.session.create({ data: { sessionToken: token, userId: user.id, expires: new Date(Date.now() + 3600_000) } });

  const proxyState = { delayMs: 0 };
  const proxy = await startProxy(proxyState);
  const browser: Browser = await puppeteer.launch({ executablePath: 'C:/Program Files/Google/Chrome/Application/chrome.exe', headless: true });
  try {
    // Signed out: the endpoint says no (it names the machine and reports its health, so it is not public).
    const anon = await fetch(`${BASE}/api/server-info`, { redirect: 'manual' });
    check('signed out: /api/server-info is refused, through the door too', [401, 403, 302, 307].includes(anon.status), anon.status);
    check('the door marks what it forwards with Server-Timing (laptop + tries)', /^laptop;dur=\d+, tries;desc="1"$/.test(anon.headers.get('server-timing') ?? ''), anon.headers.get('server-timing'));

    const page = await browser.newPage();
    await page.setViewport({ width: 1500, height: 900 });
    await page.setCookie({ name: 'next-auth.session-token', value: token, domain: new URL(BASE).hostname, path: '/' });
    const requests: string[] = [];
    page.on('request', (r) => requests.push(new URL(r.url()).pathname));
    const errors: string[] = [];
    page.on('pageerror', (e) => errors.push(String(e)));
    await page.goto(`${BASE}/dashboard`, { waitUntil: 'load', timeout: 120_000 });
    await waitForNumbers(page, 8);

    // ---- healthy ----
    const healthy = await pillState(page);
    check('the pill is in the top bar', Boolean(healthy), healthy);
    check('it shows a response time (ms or s)', /\d+(\.\d)? ?(ms|s)\b/.test(healthy?.text ?? ''), healthy?.text);
    check('it sits after the server badge and before the theme switch, 36 px high like them', healthy?.afterBadge === true && healthy?.beforeTheme === true && healthy?.height === 36, healthy);
    check('screen readers get a label and a quiet status line', /^Connection: (good|slow|bad), /.test(healthy?.aria ?? '') && /^Connection (good|slow|bad): /.test(healthy?.status ?? ''), healthy);
    console.log(`  pill says: "${healthy?.text}" - ${healthy?.title}`);

    const navTiming = await page.evaluate(() => (performance.getEntriesByType('navigation')[0] as PerformanceNavigationTiming).serverTiming.map((t) => ({ name: t.name, dur: t.duration, desc: t.description })));
    check('the page load itself carries the laptop and tries Server-Timing entries', navTiming.some((t) => t.name === 'laptop') && navTiming.some((t) => t.name === 'tries' && t.desc === '1'), navTiming);

    const infoCalls = requests.filter((p) => p === '/api/server-info').length;
    check('still ONE /api/server-info request on load, and no request of the pill\'s own', infoCalls === 1 && !requests.some((p) => /connection|health|netstat/i.test(p)), { infoCalls, odd: requests.filter((p) => /connection|health|netstat/i.test(p)) });

    const info = await page.evaluate(async () => (await fetch('/api/server-info')).json());
    check('server-info health has the db ping, handling time, memory and CPU', typeof info.health?.dbMs === 'number' && typeof info.health?.handledMs === 'number' && typeof info.health?.freeMemMb === 'number', info.health);
    console.log(`  health: ${JSON.stringify({ ...info.health, wifi: info.health?.wifi ? '(numbers only)' : null })}`);
    console.log(`  wifi: ${JSON.stringify(info.health?.wifi ?? null)} cpuPct: ${info.health?.cpuPct} eventLoop: ${JSON.stringify(info.health?.eventLoop)}`);

    await page.click(PILL);
    const dialog = await page.waitForSelector('[role="dialog"][aria-label="Connection details"]', { timeout: 5000 }).catch(() => null);
    check('clicking the pill opens the details', Boolean(dialog));
    const panel = await page.evaluate(() => document.querySelector('[role="dialog"][aria-label="Connection details"]')?.textContent ?? '');
    for (const t of ['Round trip', 'Your connection', 'Cloud to laptop', 'Laptop work', 'Laptop database', 'App lag', 'Laptop Wi-Fi', 'Laptop CPU', 'Free memory', 'Based on the last']) check(`details list: ${t}`, panel.includes(t), panel.slice(0, 300));
    console.log(`  details: ${panel.replace(/\s+/g, ' ').slice(0, 400)}`);
    await page.keyboard.press('Escape');
    await sleep(200);
    check('Escape closes the details and gives the focus back to the pill', !(await page.$('[role="dialog"][aria-label="Connection details"]')) && (await page.evaluate(() => document.activeElement?.getAttribute('aria-label')?.startsWith('Connection:') ?? false)));
    await page.click(PILL);
    await page.mouse.click(300, 400);
    await sleep(200);
    check('a click elsewhere closes the details', !(await page.$('[role="dialog"][aria-label="Connection details"]')));

    await theme(page, 'Light');
    await shoot(page, 'pill-light-closed', false);
    await shoot(page, 'pill-light-details', true);
    await theme(page, 'Dark');
    await shoot(page, 'pill-dark-closed', false);
    await shoot(page, 'pill-dark-details', true);
    await page.click(PILL).catch(() => undefined);

    // ---- the hop between the cloud and the laptop gets slow, and the laptop's Wi-Fi is weak ----
    await page.evaluateOnNewDocument(() => {
      // Real network, real timings; only the numbers in the server-info ANSWER are changed (the throwaway has no weak Wi-Fi).
      const realFetch = window.fetch.bind(window);
      window.fetch = async (input: RequestInfo | URL, init?: RequestInit) => {
        const res = await realFetch(input, init);
        const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
        if (!url.includes('/api/server-info') || !(window as unknown as { __weakWifi?: boolean }).__weakWifi) return res;
        const body = await res.clone().json();
        if (body.health) body.health.wifi = { signalPct: 31, txMbps: 24, rxMbps: 65 };
        return new Response(JSON.stringify(body), { status: res.status, headers: res.headers });
      };
    });
    proxyState.delayMs = 1800;
    await page.setCacheEnabled(false);
    await page.goto(`${BASE}/dashboard`, { waitUntil: 'load', timeout: 180_000 });
    await page.evaluate(() => { (window as unknown as { __weakWifi?: boolean }).__weakWifi = true; });
    await page.reload({ waitUntil: 'load', timeout: 180_000 });
    await page.evaluate(() => { (window as unknown as { __weakWifi?: boolean }).__weakWifi = true; });
    await waitForNumbers(page, 8);
    await sleep(3000);
    const slow = await pillState(page);
    console.log(`  slow link: pill says "${slow?.text}" - ${slow?.title}`);
    check('with the hop slowed by 1.8 s the pill is no longer green', /text-(warning|destructive)/.test(slow?.cls ?? ''), slow);
    check('and its hover text names the link (or the weak Wi-Fi), not the person\'s own connection', /cloud and the laptop|Wi-Fi is weak/.test(slow?.title ?? ''), slow?.title);
    await theme(page, 'Light');
    await shoot(page, 'pill-light-slow-details', true);
    await theme(page, 'Dark');
    await shoot(page, 'pill-dark-slow-details', true);
    await page.click(PILL).catch(() => undefined);
    proxyState.delayMs = 0;

    check('no script errors on the page', errors.length === 0, errors);
  } finally {
    await browser.close();
    proxy.close();
    await prisma.session.deleteMany({ where: { userId: user.id } });
    await prisma.workspaceMember.deleteMany({ where: { userId: user.id } }).catch(() => undefined);
    await prisma.auditLog.deleteMany({ where: { actorId: user.id } }).catch(() => undefined);
    await prisma.workspace.deleteMany({ where: { ownerId: user.id } }).catch(() => undefined);
    await prisma.user.deleteMany({ where: { id: user.id } }).catch(() => undefined);
  }
  console.log(`${pass} passed, ${fail} failed`);
  await prisma.$disconnect();
  process.exit(fail ? 1 : 0);
}
main().catch(async (e) => { console.error(e); await prisma.$disconnect(); process.exit(2); });
