/**
 * Rendered check for the Package F (polish) pages: headless Chrome (puppeteer-core) with a fixture
 * user's session cookie, at 1440 / 768 / 390 wide, against a scratch copy of the app.
 *
 *   BASE=http://localhost:3516 SEED=path/to/seed.json SHOTS=path/to/folder \
 *     node scripts/qa-polish-render.mjs [pageSpec.json]
 *
 * pageSpec.json: [{ "name": "campaign-results", "path": "/campaigns/ID", "as": "admin", "wait": "[data-campaign-analytics]",
 *                   "widths": [1440, 390], "full": true, "eval": "document.title" }]
 * For each page and width it writes a screenshot and reports: HTTP status, console / page errors, failed
 * requests, sideways page overflow, number of <h1>, and the result of an optional `eval` expression.
 * With AXE=1 it also runs axe-core (serious and critical violations only).
 * Never point it at a real server: the cookie must come from a seeded scratch database.
 */
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const puppeteer = require('puppeteer-core');
const BASE = process.env.BASE ?? 'http://localhost:3516';
if (!/^https?:\/\/(localhost|127\.0\.0\.1):\d+/.test(BASE)) throw new Error('BASE must be a local scratch server');
if (/:(3100|5433)(\/|$)/.test(BASE)) throw new Error('refusing to touch the live server');
const seed = JSON.parse(fs.readFileSync(process.env.SEED, 'utf8'));
const SHOTS = process.env.SHOTS ?? '.';
fs.mkdirSync(SHOTS, { recursive: true });
const specs = process.argv[2] ? JSON.parse(fs.readFileSync(process.argv[2], 'utf8')) : [{ name: 'dashboard', path: '/dashboard', as: 'admin' }];
const axeSource = process.env.AXE ? fs.readFileSync(require.resolve('axe-core/axe.min.js'), 'utf8') : null;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const browser = await puppeteer.launch({ executablePath: process.env.CHROME_PATH ?? 'C:/Program Files/Google/Chrome/Application/chrome.exe', headless: true, args: ['--no-sandbox'] });
const out = [];
try {
  for (const spec of specs) {
    for (const width of spec.widths ?? [1440, 768, 390]) {
      const page = await browser.newPage();
      const mobile = width < 768;
      await page.setViewport({ width, height: mobile ? 844 : width >= 1200 ? 900 : 1024, deviceScaleFactor: 1, isMobile: mobile, hasTouch: mobile });
      if (spec.colorScheme) await page.emulateMediaFeatures([{ name: 'prefers-color-scheme', value: spec.colorScheme }]);
      await page.setCookie({ name: 'next-auth.session-token', value: seed[spec.as ?? 'admin'].token, domain: new URL(BASE).hostname, path: '/' });
      const errors = [];
      const failed = [];
      page.on('pageerror', (e) => errors.push(`pageerror: ${String(e).slice(0, 200)}`));
      page.on('console', (m) => { if (m.type() === 'error' && !/favicon|Failed to load resource/i.test(m.text())) errors.push(`console: ${m.text().slice(0, 200)}`); });
      page.on('response', (r) => { if (r.status() >= 400 && !/favicon|manifest|loading-lines|profile-photos/.test(r.url())) failed.push(`${r.status()} ${r.url().replace(BASE, '').slice(0, 100)}`); });
      await page.setRequestInterception(true);
      page.on('request', (req) => {
        // The loading screen asks an AI for words; the scratch app has no key and the call hangs.
        if (/\/api\/loading-lines/.test(req.url())) return req.respond({ status: 200, contentType: 'application/json', body: JSON.stringify({ date: 'x', empty: true }) });
        req.continue();
      });
      let status = 0;
      try {
        const res = await page.goto(`${BASE}${spec.path}`, { waitUntil: 'domcontentloaded', timeout: 120000 });
        status = res?.status() ?? 0;
        if (spec.wait) await page.waitForSelector(spec.wait, { timeout: 60000 });
        else await sleep(2500);
        if (spec.actions) for (const a of spec.actions) {
          if (a.click) { await page.waitForSelector(a.click, { timeout: 15000 }); await page.click(a.click); }
          if (a.type) { await page.type(a.type[0], a.type[1]); }
          if (a.wait) await page.waitForSelector(a.wait, { timeout: 30000 });
          if (a.sleep) await sleep(a.sleep);
        }
        await sleep(spec.settle ?? 1200);
        // Scroll through so scroll-in sections are revealed before a full-page capture.
        if (spec.full) { await page.evaluate(async () => { const sc = [document.querySelector('main'), document.getElementById('app-scroll'), document.scrollingElement].filter(Boolean).sort((a, b) => (b.scrollHeight - b.clientHeight) - (a.scrollHeight - a.clientHeight))[0]; for (let y = 0; y < 12000; y += 600) { sc.scrollTo(0, y); await new Promise((r) => setTimeout(r, 60)); } sc.scrollTo(0, 0); }); await sleep(400); }
        const info = await page.evaluate((expr) => {
          const de = document.documentElement;
          return {
            title: document.title,
            h1: document.querySelectorAll('h1').length,
            overflowX: de.scrollWidth > de.clientWidth + 1,
            url: location.pathname + location.search,
            value: expr ? (() => { try { return eval(expr); } catch (e) { return `eval error: ${e}`; } })() : undefined,
          };
        }, spec.eval ?? null);
        let axe = undefined;
        if (axeSource) {
          await page.evaluate(axeSource);
          axe = await page.evaluate(async () => { const r = await window.axe.run(document, { resultTypes: ['violations'] }); return r.violations.filter((v) => v.impact === 'serious' || v.impact === 'critical').map((v) => `${v.id}(${v.impact}) x${v.nodes.length}`); });
        }
        const file = path.join(SHOTS, `${spec.name}-${width}${spec.colorScheme === 'dark' ? '-dark' : ''}.png`);
        if (spec.full) {
          // The app scrolls inside #app-scroll on desktop: grow the viewport to the content so one capture shows it all.
          const h = await page.evaluate(() => Math.min(9000, Math.max(document.documentElement.scrollHeight, (document.querySelector('main')?.scrollHeight ?? 0) + 160)));
          await page.setViewport({ width, height: h, deviceScaleFactor: 1, isMobile: mobile, hasTouch: mobile });
          await sleep(500);
        }
        await page.screenshot({ path: file });
        out.push({ name: spec.name, width, status, ...info, errors, failed, axe, file });
      } catch (e) {
        out.push({ name: spec.name, width, status, error: String(e).slice(0, 300), errors, failed });
      }
      await page.close();
    }
  }
} finally {
  await browser.close();
}
console.log(JSON.stringify(out, null, 1));
