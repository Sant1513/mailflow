/**
 * "Click a number, see everything behind it" — HTTP smoke test of GET /api/drill and the pages that use it.
 *
 * Runs against a live `next dev` / `next start` with real NextAuth database sessions for throwaway
 * fixture users (same approach as smoke-test-admin-http.ts). It creates its OWN organization (never
 * the real one), so no real data is read or changed, and deletes everything at the end.
 *
 * Usage: BASE_URL=http://localhost:3000 npx tsx scripts/smoke-test-drill-http.ts
 */
import 'dotenv/config';
import { prisma } from '../lib/db/client';
import { Role } from '@prisma/client';
import crypto from 'node:crypto';

const BASE_URL = process.env.BASE_URL ?? 'http://localhost:3000';
const SESSION_COOKIE = BASE_URL.startsWith('https://') ? '__Secure-next-auth.session-token' : 'next-auth.session-token';

let pass = 0;
let fail = 0;
function check(name: string, cond: boolean, extra?: unknown) {
  if (cond) {
    pass++;
    console.log(`  ✓ ${name}`);
  } else {
    fail++;
    console.log(`  ✗ ${name}`, extra !== undefined ? JSON.stringify(extra).slice(0, 500) : '');
  }
}

async function createSessionFor(userId: string) {
  const sessionToken = crypto.randomBytes(32).toString('hex');
  await prisma.session.create({ data: { sessionToken, userId, expires: new Date(Date.now() + 3600_000) } });
  return `${SESSION_COOKIE}=${sessionToken}`;
}

async function call(path: string, cookie: string | null) {
  const res = await fetch(`${BASE_URL}${path}`, { redirect: 'manual', headers: cookie ? { Cookie: cookie } : {} });
  const text = await res.text();
  let body: any = null;
  try {
    body = JSON.parse(text);
  } catch {
    /* HTML / CSV */
  }
  return { status: res.status, body, text, type: res.headers.get('content-type') ?? '' };
}
const drill = (cookie: string, qs: string) => call(`/api/drill?${qs}`, cookie);
const titles = (r: { body: any }): string[] => (r.body?.rows ?? []).map((x: any) => String(x.title));
const hasField = (r: { body: any }, label: string, re: RegExp) => (r.body?.rows ?? []).some((x: any) => x.fields?.some((f: any) => f.label === label && re.test(f.value)));

/**
 * DRILL_UI=1: also click the numbers in a real (headless) Chrome, as a person would, and save screenshots to
 * SHOTS_DIR. Needs Chrome (CHROME_PATH, default the usual Windows path) and puppeteer-core from node_modules.
 */
async function uiChecks(cookie: string, ids: { campaignId: string; blastId: string }) {
  const puppeteer = (await import('puppeteer-core')).default;
  const browser = await puppeteer.launch({ executablePath: process.env.CHROME_PATH ?? 'C:/Program Files/Google/Chrome/Application/chrome.exe', headless: true, args: ['--no-sandbox'] });
  const shots = process.env.SHOTS_DIR ?? '.';
  const errors: string[] = [];
  const [name, ...rest] = cookie.split('=');
  const value = rest.join('=');
  const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
  try {
    for (const view of [{ label: 'desktop', width: 1280, height: 900 }, { label: 'mobile', width: 390, height: 844 }]) {
      const page = await browser.newPage();
      await page.setViewport({ width: view.width, height: view.height, deviceScaleFactor: 1, isMobile: view.label === 'mobile', hasTouch: view.label === 'mobile' });
      await page.setCookie({ name: name!, value, domain: new URL(BASE_URL).hostname, path: '/' });
      const apiCalls: string[] = [];
      page.on('response', (r) => { if (/\/api\/(campaigns|drill)/.test(r.url())) apiCalls.push(`${r.status()} ${r.url().replace(BASE_URL, '').slice(0, 90)}`); });
      page.on('pageerror', (e) => errors.push(`${view.label} pageerror: ${String(e).slice(0, 200)}`));
      page.on('console', (m) => {
        if (m.type() === 'error' && !/favicon|Failed to load resource/i.test(m.text())) errors.push(`${view.label} console: ${m.text().slice(0, 200)}`);
      });

      /** Click the first number (a "click to see the details" element) whose text matches, expect the panel to show `expect`. */
      const openAndCheck = async (url: string, label: string, text: string, expect: RegExp, shot: string, extra?: (p: typeof page) => Promise<void>, finder?: string) => {
        await page.goto(`${BASE_URL}${url}`, { waitUntil: 'networkidle2', timeout: 60000 });
        if (extra) await extra(page);
        // The number itself, or a number inside a small tile (a few levels up) whose text mentions the label.
        // Pages load their numbers after opening, so wait for it to appear.
        // The element whose own text names it comes first (a card labelled "People who opened"); only then one inside a labelled tile.
        // (A legend entry like "Recruiter Bulk 12" is found exactly by `finder`, since its neighbours share the same parent.)
        const find = finder ?? `((t) => { const all = [...document.querySelectorAll('[aria-haspopup="dialog"]')]; return all.find((e) => { const tx = e.textContent || ''; return tx.includes(t) && tx.length < 250; }) || all.find((e) => { let n = e; for (let i = 0; i < 4 && n; i++, n = n.parentElement) { const tx = n.textContent || ''; if (tx.includes(t) && tx.length < 250) return true; } return false; }) || null; })(${JSON.stringify(text)})`;
        await page.waitForFunction(`!!${find}`, { timeout: 45000 }).catch(() => undefined);
        const clicked = (await page.evaluate(`(() => { const el = ${find}; if (!el) return false; el.scrollIntoView({ block: 'center' }); el.click(); return true; })()`)) as boolean;
        if (!clicked) {
          const available = await page.evaluate(() => [...document.querySelectorAll('[aria-haspopup="dialog"]')].slice(0, 25).map((e) => (e.textContent ?? '').replace(/\s+/g, ' ').slice(0, 50)));
          const seen = await page.evaluate(() => ({ analytics: document.querySelector('[data-campaign-analytics]') !== null, text: ((document.querySelector('main') as HTMLElement | null)?.innerText || document.body.innerText || '').replace(/\s+/g, ' ').slice(0, 400) }));
          check(`[${view.label}] ${label}: a clickable "${text}" is on the page`, false, { calls: apiCalls.slice(-6), available, seen, url: page.url() });
          return;
        }
        let shown = false;
        try {
          await page.waitForFunction((re) => new RegExp(re).test(document.querySelector('[role="dialog"]')?.textContent ?? ''), { timeout: 20000 }, expect.source);
          shown = true;
        } catch {
          /* reported below */
        }
        check(`[${view.label}] ${label}: clicking "${text}" opens the details (${expect})`, shown, await page.evaluate(() => document.querySelector('[role="dialog"]')?.textContent?.slice(0, 300) ?? 'no dialog'));
        if (shown) {
          // Expand every row: the full details and the email text appear.
          await page.evaluate(() => { const b = [...document.querySelectorAll('[role="dialog"] button')].find((x) => /Expand all/.test(x.textContent ?? '')) as HTMLElement | undefined; b?.click(); });
          await sleep(400);
          await page.screenshot({ path: `${shots}/${shot}-${view.label}.png` });
          const box = await page.evaluate(() => { const p = document.querySelector('[role="dialog"] > div:last-child, [role="dialog"] aside') as HTMLElement | null; const r = p?.getBoundingClientRect(); return r ? { w: Math.round(r.width), l: Math.round(r.left) } : null; });
          if (view.label === 'mobile' && box) check(`[mobile] ${label}: the panel fits the screen`, box.w <= view.width && box.l >= 0, box);
          await page.keyboard.press('Escape');
          await sleep(300);
          const closed = await page.evaluate(() => !document.querySelector('[role="dialog"]'));
          check(`[${view.label}] ${label}: Escape closes it`, closed);
        }
      };

      await openAndCheck('/dashboard', 'workspace dashboard', '', /alice@|bob@/, 'dashboard-first-number');
      // The sending chart's colours: look at it, then open each Recruiter count from its legend.
      const chartLook = async (p: typeof page) => {
        await p.waitForFunction(() => /Recruiter follow-ups/.test(document.body.innerText), { timeout: 45000 }).catch(() => undefined);
        // Close the "Add to Home Screen" banner so it does not cover the chart, then bring the chart's card to the top.
        await p.evaluate(() => { (document.querySelector('[aria-label="Dismiss"], [aria-label="Close"]') as HTMLElement | null)?.click(); });
        for (const theme of ['light', 'dark']) {
          await p.evaluate((t) => { localStorage.setItem('mailflow.theme', t); document.documentElement.classList.toggle('dark', t === 'dark'); document.documentElement.setAttribute('data-theme', t); }, theme);
          await p.evaluate(() => { const card = document.querySelector('.recharts-bar')?.closest('.panel') as HTMLElement | null; /* the bar chart's card (the donut is a recharts chart too) */ card?.setAttribute('data-chart-shot', '1'); card?.scrollIntoView({ block: 'start' }); window.scrollBy(0, -70); });
          await sleep(1800); // the bars grow in
          // Phone: just the card. Desktop: the whole window (the page scrolls inside the layout, which an element shot cannot follow).
          const path = `${shots}/dashboard-chart-${theme}-${view.label}.png`;
          if (view.label === 'mobile') await (await p.$('[data-chart-shot]'))?.screenshot({ path });
          else await p.screenshot({ path });
          // Hover today's bar (the right-most one drawn): the card names, per colour, the emails, the different people and the campaigns / sends.
          const spot = await p.evaluate(() => {
            const boxes = [...document.querySelectorAll('.recharts-bar-rectangle path')].map((x) => x.getBoundingClientRect()).filter((r) => r.width > 0 && r.height > 0);
            const r = boxes.sort((a, b) => b.x - a.x)[0];
            return r ? { x: r.x + r.width / 2, y: r.y + r.height / 2 } : null;
          });
          if (spot) {
            await p.mouse.move(spot.x - 40, spot.y - 40);
            await p.mouse.move(spot.x, spot.y, { steps: 4 });
            await sleep(500);
            const tip = await p.evaluate(() => (document.querySelector('.recharts-tooltip-wrapper') as HTMLElement | null)?.innerText.replace(/\s+/g, ' ') ?? '');
            if (theme === 'light') {
              check(`[${view.label}] hover on a bar: Campaign & Quick Send 2 emails, 2 people, 1 campaign`, /Campaign & Quick Send 2 emails 2 people · 1 campaign/.test(tip), tip);
              check(`[${view.label}] hover on a bar: Recruiter Bulk 2 emails, 2 recruiters, 1 send`, /Recruiter Bulk 2 emails 2 recruiters · 1 send\b/.test(tip), tip);
              check(`[${view.label}] hover on a bar: Recruiter follow-ups 2 emails, 2 recruiters, 1 follow-up, and the total`, /Recruiter follow-ups 2 emails 2 recruiters · 1 follow-up\b/.test(tip) && /Total 6 emails/.test(tip), tip);
            }
            const hoverPath = `${shots}/dashboard-chart-hover-${theme}-${view.label}.png`;
            if (view.label === 'mobile') await (await p.$('[data-chart-shot]'))?.screenshot({ path: hoverPath });
            else await p.screenshot({ path: hoverPath });
            await p.mouse.move(2, 2);
          } else {
            check(`[${view.label}] hover on a bar: there is a bar to hover`, false);
          }
        }
        const bars = await p.evaluate(() => ({ rects: document.querySelectorAll('.recharts-bar-rectangle').length, fills: [...new Set([...document.querySelectorAll('.recharts-bar-rectangle path')].map((x) => x.getAttribute('fill')))] }));
        check(`[${view.label}] dashboard chart: bars are drawn in 3 colours (campaign, Recruiter Bulk, follow-ups)`, bars.fills.length >= 3, bars);
        // A week's bar names both ends ("6 Dec" over "to 7 Dec"), so the last bar does not look like the data stops on its first day.
        const ticks = await p.evaluate(() => {
          const card = document.querySelector('.recharts-bar')?.closest('.panel'); /* this card only (other charts on the page have their own axes) */
          return [...(card?.querySelectorAll('.recharts-xAxis .recharts-cartesian-axis-tick text') ?? [])].map((t) => [...t.querySelectorAll('tspan')].map((s) => s.textContent ?? '').join(' ').replace(/\s+/g, ' ').trim());
        });
        check(`[${view.label}] dashboard chart: each week is labelled with both ends (e.g. "6 Dec to 7 Dec")`, ticks.length >= 4 && ticks.every((t) => /^\d{1,2} \w{3} to \d{1,2} \w{3}$/.test(t) || /^\d{1,2} \w{3}$/.test(t)) && ticks.filter((t) => / to /.test(t)).length >= ticks.length - 1, ticks);
      };
      const legendEntry = (text: string) => `(() => { const k = [...document.querySelectorAll('span.inline-flex')].find((s) => (s.textContent || '').trim().startsWith(${JSON.stringify(text)}) && s.querySelector('[aria-haspopup="dialog"]')); return k ? k.querySelector('[aria-haspopup="dialog"]') : null; })()`;
      await openAndCheck('/dashboard', 'sending chart: Recruiter Bulk', 'Recruiter Bulk', /Rita|Ravi/, 'dashboard-chart-recruiter', chartLook, legendEntry('Recruiter Bulk'));
      await openAndCheck('/dashboard', 'sending chart: Recruiter follow-ups', 'Recruiter follow-ups', /Drill recruiters follow-up[\s\S]*Follow-up sent|Follow-up sent[\s\S]*Drill recruiters follow-up/, 'dashboard-chart-followups', undefined, legendEntry('Recruiter follow-ups'));
      await openAndCheck('/admin/organization?days=30', 'organization', 'Users', /Drill Operator|Drill Admin/, 'org-users');
      await openAndCheck('/admin/organization?days=30', 'organization: people who opened', 'People who opened', /alice@[\s\S]*\d+ emails? opened[\s\S]*Rita|Rita[\s\S]*\d+ emails? opened[\s\S]*alice@/, 'org-people-opened', async (p) => {
        // The card itself, on the page (before anything is opened).
        await p.waitForFunction(() => /People who opened/.test(document.body.innerText), { timeout: 45000 }).catch(() => undefined);
        await sleep(700);
        await p.screenshot({ path: `${shots}/org-people-opened-card-${view.label}.png` });
      });

      // The Super Admin's scope switch on the dashboard: click "Whole organization", the page follows, and the numbers include workspace B.
      await page.goto(`${BASE_URL}/dashboard`, { waitUntil: 'networkidle2', timeout: 60000 });
      const switched = (await page.evaluate(`(() => { const a = [...document.querySelectorAll('a')].find((x) => /Whole organization/.test(x.textContent || '')); if (!a) return false; a.click(); return true; })()`)) as boolean;
      check(`[${view.label}] dashboard: the "Whole organization" switch is there`, switched);
      if (switched) {
        // (innerText follows the page's upper-casing of the small heading, so match any case)
        await page.waitForFunction(() => location.search.includes('scope=org') && /every workspace/i.test(document.body.innerText), { timeout: 30000 }).catch(() => undefined);
        check(`[${view.label}] dashboard: clicking it shows the whole-organization view`, await page.evaluate(() => location.search.includes('scope=org') && /every workspace/i.test(document.body.innerText)));
        await page.screenshot({ path: `${shots}/dashboard-org-switch-${view.label}.png` });
      }
      await openAndCheck('/dashboard?scope=org', 'organization dashboard', '', /zed@/, 'dashboard-org');
      await openAndCheck(`/campaigns/${ids.campaignId}`, 'campaign analytics', 'Unique opens', /alice@/, 'campaign-unique-opens', async (p) => {
        // The page loads its data after opening: wait for the Analytics switch to exist, then press it.
        await p.waitForFunction(() => [...document.querySelectorAll('button')].some((x) => /^\s*Analytics\s*$/.test(x.textContent ?? '')), { timeout: 20000 }).catch(() => undefined);
        await p.evaluate(() => { const b = [...document.querySelectorAll('button')].find((x) => /^\s*Analytics\s*$/.test(x.textContent ?? '')) as HTMLElement | undefined; b?.click(); });
        await p.waitForFunction(() => document.querySelector('[data-campaign-analytics]') !== null, { timeout: 20000 }).catch(() => undefined);
      });
      await openAndCheck(`/recruiter-send/${ids.blastId}`, 'Recruiter Send', 'Replied', /Rita/, 'recruiter-replied');
      await openAndCheck('/deliverability', 'deliverability', 'Emails sent', /alice@|bob@/, 'deliverability-sent');
      await openAndCheck('/mailbox-usage', 'mailbox usage', '', /alice@|bob@|zed@/, 'mailbox-usage');
      await page.close();
    }
    check('no page errors or console errors while clicking around', errors.length === 0, errors.slice(0, 5));
  } finally {
    await browser.close();
  }
}

/** Everything the fixture made, children first (some tables do not cascade from the workspace). */
async function cleanupOrg(orgId: string) {
  const users = (await prisma.user.findMany({ where: { organizationId: orgId }, select: { id: true } })).map((u) => u.id);
  const workspaces = (await prisma.workspace.findMany({ where: { organizationId: orgId }, select: { id: true } })).map((w) => w.id);
  await prisma.session.deleteMany({ where: { userId: { in: users } } });
  await prisma.auditLog.deleteMany({ where: { actorId: { in: users } } });
  await prisma.conversationMessage.deleteMany({ where: { conversation: { organizationId: orgId } } });
  await prisma.conversation.deleteMany({ where: { organizationId: orgId } });
  await prisma.contact.deleteMany({ where: { organizationId: orgId } });
  const inWs = { in: workspaces };
  await prisma.recruiterBlastRecipient.deleteMany({ where: { blast: { workspaceId: inWs } } });
  await prisma.recruiterBlastGroup.deleteMany({ where: { blast: { workspaceId: inWs } } });
  await prisma.recruiterBlast.deleteMany({ where: { workspaceId: inWs } });
  await prisma.emailSuppression.deleteMany({ where: { workspaceId: inWs } });
  await prisma.emailTrackingEvent.deleteMany({ where: { campaign: { workspaceId: inWs } } });
  await prisma.emailJob.deleteMany({ where: { campaign: { workspaceId: inWs } } });
  await prisma.batch.deleteMany({ where: { campaign: { workspaceId: inWs } } });
  await prisma.campaign.deleteMany({ where: { workspaceId: inWs } });
  await prisma.record.deleteMany({ where: { dataset: { workspaceId: inWs } } });
  await prisma.dataset.deleteMany({ where: { workspaceId: inWs } });
  await prisma.templateVersion.deleteMany({ where: { template: { workspaceId: inWs } } });
  await prisma.template.deleteMany({ where: { workspaceId: inWs } });
  await prisma.emailProviderAccount.deleteMany({ where: { workspaceId: inWs } });
  await prisma.workspace.deleteMany({ where: { id: inWs } });
  await prisma.user.deleteMany({ where: { id: { in: users } } });
  await prisma.orgUnit.deleteMany({ where: { organizationId: orgId } });
  await prisma.organization.deleteMany({ where: { id: orgId } });
  const left =
    (await prisma.workspace.count({ where: { organizationId: orgId } })) + (await prisma.user.count({ where: { organizationId: orgId } })) + (await prisma.organization.count({ where: { id: orgId } }));
  console.log(`  leftover rows (workspaces + users + organization): ${left}`);
}

async function main() {
  if (process.argv.includes('--cleanup-stale')) {
    // Removes what a failed run left behind: only organizations this script makes (drill-<number>.example).
    const stale = await prisma.organization.findMany({ where: { allowedDomain: { startsWith: 'drill-', endsWith: '.example' } }, select: { id: true, allowedDomain: true } });
    for (const o of stale.filter((x) => /^drill-\d+\.example$/.test(x.allowedDomain))) {
      console.log(`cleaning ${o.allowedDomain}`);
      await cleanupOrg(o.id);
    }
    await prisma.$disconnect();
    return;
  }
  console.log(`=== MailFlow drill-down HTTP smoke test against ${BASE_URL} ===\n`);
  const stamp = Date.now();
  const domain = `drill-${stamp}.example`;
  const now = Date.now();
  const hoursAgo = (h: number) => new Date(now - h * 3_600_000);

  const org = await prisma.organization.create({ data: { name: `Drill smoke ${stamp}`, allowedDomain: domain } });
  // Recruiter Bulk Send is made as an organisation (a unit of the organization); both fixture users belong to one.
  const unit = await prisma.orgUnit.create({ data: { organizationId: org.id, name: `Drill unit ${stamp}`, domains: [domain] } });
  const admin = await prisma.user.create({ data: { organizationId: org.id, googleId: `dr-admin-${stamp}`, email: `admin@${domain}`, name: 'Drill Admin', role: Role.SUPER_ADMIN, orgUnitId: unit.id } });
  const wsA = await prisma.workspace.create({ data: { organizationId: org.id, ownerId: admin.id, name: 'Drill WS A' } });
  const op = await prisma.user.create({ data: { organizationId: org.id, googleId: `dr-op-${stamp}`, email: `op@${domain}`, name: 'Drill Operator', role: Role.OPERATOR, orgUnitId: unit.id } });
  const wsB = await prisma.workspace.create({ data: { organizationId: org.id, ownerId: op.id, name: 'Drill WS B' } });

  let A: Awaited<ReturnType<typeof seed>>;
  let B: Awaited<ReturnType<typeof seed>>;
  let blast: { id: string };
  let adminCookie = '';
  let opCookie = '';
  async function seed(ws: { id: string }, owner: { id: string }, tag: string, sentTo: string[], extra: { failed?: boolean; skipped?: boolean } = {}) {
    const account = await prisma.emailProviderAccount.create({ data: { organizationId: org.id, workspaceId: ws.id, userId: owner.id, emailAddress: `box-${tag}@${domain}` } });
    const dataset = await prisma.dataset.create({ data: { organizationId: org.id, workspaceId: ws.id, ownerId: owner.id, name: `DS ${tag}` } });
    const template = await prisma.template.create({ data: { organizationId: org.id, workspaceId: ws.id, ownerId: owner.id, name: `T ${tag}` } });
    const version = await prisma.templateVersion.create({ data: { templateId: template.id, version: 1, subject: 'Hello {{name}}', html: '<p>Hi</p>', variables: [], createdById: owner.id } });
    const campaign = await prisma.campaign.create({
      // COMPLETED from the start: the page shows its Analytics switch only for a campaign that has gone out, and a
      // DRAFT fixture made that page check pass or fail depending on timing.
      data: { organizationId: org.id, workspaceId: ws.id, name: `Campaign ${tag}`, datasetId: dataset.id, templateId: template.id, templateVersionId: version.id, createdById: owner.id, status: 'COMPLETED' },
    });
    const batch = await prisma.batch.create({ data: { campaignId: campaign.id, label: `B-${tag}`, total: sentTo.length + 2 } });
    const mk = async (to: string, status: 'SENT' | 'FAILED' | 'SKIPPED', n: number) => {
      const record = await prisma.record.create({ data: { datasetId: dataset.id, data: { Email: to } } });
      return prisma.emailJob.create({
        data: {
          batchId: batch.id, campaignId: campaign.id, recordId: record.id, templateVersionId: version.id, emailProviderAccountId: account.id, status,
          toEmail: to, fromName: 'Drill', fromEmail: account.emailAddress, subject: `Hello ${to.split('@')[0]!}`, html: `<p>Hi ${to.split('@')[0]!}, this is the body.</p>`,
          sentAt: status === 'SENT' ? hoursAgo(1 + n) : null, lastAttemptAt: hoursAgo(1 + n), errorMessage: status === 'FAILED' ? 'Mailbox boom' : null, skipReason: status === 'SKIPPED' ? 'Unsubscribed earlier' : null,
          gmailThreadId: status === 'SENT' ? `thread-${tag}-${n}` : null,
        },
      });
    };
    const sent = [];
    for (let i = 0; i < sentTo.length; i++) sent.push(await mk(sentTo[i]!, 'SENT', i));
    const failed = extra.failed ? await mk(`carol-${tag}@${domain}`, 'FAILED', 5) : null;
    const skipped = extra.skipped ? await mk(`dave-${tag}@${domain}`, 'SKIPPED', 6) : null;
    return { account, dataset, campaign, batch, sent, failed, skipped };
  }

  try {
  A = await seed(wsA, admin, 'a', [`alice@${domain}`, `bob@${domain}`], { failed: true, skipped: true });
  B = await seed(wsB, op, 'b', [`zed@${domain}`]);
  void B;

  // Alice opened twice and clicked; Bob only triggered a scanner (not a person).
  const alice = A.sent[0]!;
  const bob = A.sent[1]!;
  const ev = (job: typeof alice, email: string, type: 'OPEN' | 'CLICK', automated: boolean, url?: string) =>
    prisma.emailTrackingEvent.create({ data: { campaignId: A.campaign.id, emailJobId: job.id, email, type, automated, url: url ?? null, userAgent: 'Mozilla/5.0 (Windows NT 10.0) Chrome/120.0 Safari/537.36', createdAt: hoursAgo(0.5) } });
  await ev(alice, alice.toEmail, 'OPEN', false);
  await ev(alice, alice.toEmail, 'OPEN', false);
  await ev(alice, alice.toEmail, 'CLICK', false, 'https://example.com/apply');
  await ev(bob, bob.toEmail, 'OPEN', true);
  await prisma.emailSuppression.create({ data: { workspaceId: wsA.id, email: `dave-a@${domain}`, reason: 'BOUNCED', source: 'BOUNCE', campaignId: A.campaign.id, remark: "Address doesn't exist", category: 'USER_UNKNOWN' } });

  // Alice replied in her thread.
  const contact = await prisma.contact.create({ data: { organizationId: org.id, workspaceId: wsA.id, primaryEmail: alice.toEmail } });
  const conv = await prisma.conversation.create({
    data: { organizationId: org.id, workspaceId: wsA.id, ownerId: admin.id, contactId: contact.id, recipientEmail: alice.toEmail, subject: 'Re: Hello alice', emailProviderAccountId: A.account.id, gmailThreadId: alice.gmailThreadId },
  });
  await prisma.conversationMessage.create({
    data: { conversationId: conv.id, direction: 'INBOUND', classification: 'HUMAN_REPLY', senderEmail: alice.toEmail, recipientEmail: A.account.emailAddress, subject: 'Re: Hello alice', plainTextBody: 'Yes, I am interested. Please call me.', receivedAt: hoursAgo(0.25), gmailThreadId: alice.gmailThreadId },
  });

  // A Recruiter Bulk Send in workspace A: two sent (one replied), one skipped.
  blast = await prisma.recruiterBlast.create({
    data: { organizationId: org.id, workspaceId: wsA.id, createdById: admin.id, orgUnitId: unit.id, name: 'Drill recruiters', subject: 'Open roles', html: '<p>Hi {{Name}}</p>', plainText: 'Hi {{Name}}', body: 'Hi {{Name}}', mode: 'INDIVIDUAL', status: 'COMPLETED', startedAt: hoursAgo(2), completedAt: hoursAgo(1.9) },
  });
  const group = await prisma.recruiterBlastGroup.create({ data: { blastId: blast.id, seq: 1, recipientCount: 2, status: 'SENT', fromEmail: A.account.emailAddress, sentAt: hoursAgo(2) } });
  await prisma.recruiterBlastRecipient.createMany({
    data: [
      { blastId: blast.id, email: `r1@${domain}`, name: 'Rita', status: 'SENT', sentAt: hoursAgo(2), repliedAt: hoursAgo(1), groupId: group.id, openCount: 2, openedAt: hoursAgo(1.5) },
      { blastId: blast.id, email: `r2@${domain}`, name: 'Ravi', status: 'SENT', sentAt: hoursAgo(2), groupId: group.id },
      { blastId: blast.id, email: `r3@${domain}`, status: 'SKIPPED', skipReason: 'Emailed 3 days ago', skipKind: 'RECENTLY_EMAILED' },
    ],
  });

  // A follow-up of that send (round 2): one Gmail message to two recruiters, one of whom later bounced.
  const followUp = await prisma.recruiterBlast.create({
    data: { organizationId: org.id, workspaceId: wsA.id, createdById: admin.id, orgUnitId: unit.id, name: 'Drill recruiters follow-up', subject: 'Open roles', html: '<p>Following up</p>', plainText: 'Following up', body: 'Following up', mode: 'INDIVIDUAL', status: 'COMPLETED', parentBlastId: blast.id, rootBlastId: blast.id, round: 2, startedAt: hoursAgo(1), completedAt: hoursAgo(0.9) },
  });
  const fuGroup = await prisma.recruiterBlastGroup.create({ data: { blastId: followUp.id, seq: 1, recipientCount: 2, status: 'SENT', fromEmail: A.account.emailAddress, sentAt: hoursAgo(1) } });
  await prisma.recruiterBlastRecipient.createMany({
    data: [
      { blastId: followUp.id, email: `r1@${domain}`, name: 'Rita', status: 'SENT', sentAt: hoursAgo(1), groupId: fuGroup.id },
      { blastId: followUp.id, email: `r2@${domain}`, name: 'Ravi', status: 'BOUNCED', sentAt: hoursAgo(1), groupId: fuGroup.id },
    ],
  });

  adminCookie = await createSessionFor(admin.id);
  opCookie = await createSessionFor(op.id);

    console.log('-- who may call it --');
    let r = await drill('', 'kind=emails-sent');
    check('no session: 401', r.status === 401, r.status);
    r = await call('/api/drill?kind=emails-sent', null);
    check('anonymous: 401', r.status === 401, r.status);
    r = await drill(adminCookie, 'kind=nope');
    check('unknown list: 400', r.status === 400, r.body);
    r = await drill(adminCookie, "kind=emails-sent&campaignId=x'y");
    check('a malformed id: 400', r.status === 400, r.body);

    console.log('-- emails (workspace A, admin) --');
    r = await drill(adminCookie, 'kind=emails-sent');
    check('emails sent: 2, A only', r.status === 200 && r.body.total === 2 && titles(r).every((t) => t.includes('@') && !t.includes('zed@')), r.body?.rows && titles(r));
    check('each row has the details (subject, mailbox, campaign, when)', ['Subject', 'Campaign', 'Sent from mailbox', 'Sent'].every((l) => hasField(r, l, /./)), r.body?.rows?.[0]?.fields);
    check('…and the email text when asked', r.body.rows.some((x: any) => /this is the body/.test(x.body?.text ?? '')), r.body.rows[0]?.body);
    r = await drill(adminCookie, 'kind=emails-failed');
    check('emails failed: 1 with the error', r.body.total === 1 && hasField(r, 'What went wrong', /boom/i), r.body?.rows?.[0]?.fields);
    r = await drill(adminCookie, 'kind=emails-skipped');
    check('emails skipped: 1 with the reason', r.body.total === 1 && hasField(r, 'Skipped because', /Unsubscribed earlier/), r.body?.rows?.[0]?.fields);
    r = await drill(adminCookie, 'kind=emails-pending');
    check('emails pending: 0 (nothing is waiting)', r.body.total === 0, r.body);
    r = await drill(adminCookie, `kind=emails-all&campaignId=${A.campaign.id}`);
    check('all emails of the campaign: 4', r.body.total === 4, r.body);
    r = await drill(adminCookie, `kind=emails-sent&campaignId=${A.campaign.id}&batchId=${A.batch.id}`);
    check('…of one send (batch): 2', r.body.total === 2, r.body);
    r = await drill(adminCookie, `kind=emails-sent&campaignId=${A.campaign.id}&engagement=unopened`);
    check('sent but not opened by a person: only Bob (scanner hit does not count)', r.body.total === 1 && titles(r)[0]!.includes('bob@'), titles(r));
    r = await drill(adminCookie, `kind=emails-all&engagement=opened`);
    check('opened emails: 1 (Alice)', r.body.total === 1 && titles(r)[0]!.includes('alice@'), titles(r));
    r = await drill(adminCookie, `kind=emails-all&engagement=clicked`);
    check('clicked emails: 1 (Alice)', r.body.total === 1, r.body);
    r = await drill(adminCookie, `kind=emails-sent&since=${encodeURIComponent(hoursAgo(1.5).toISOString())}`);
    check('a window cuts by the send time (only Alice, sent 1 h ago)', r.body.total === 1 && titles(r)[0]!.includes('alice@'), titles(r));
    r = await drill(adminCookie, 'kind=emails-sent&q=bob');
    check('search narrows (bob)', r.body.total === 1, r.body);
    r = await drill(adminCookie, 'kind=emails-sent&pageSize=1&page=2');
    check('paging: page 2 of 1 per page has 1 row and total 2', r.body.rows.length === 1 && r.body.total === 2 && r.body.page === 2, { rows: r.body?.rows?.length, total: r.body?.total });

    console.log('-- opens, clicks, bounces, replies --');
    r = await drill(adminCookie, `kind=unique-opens&campaignId=${A.campaign.id}`);
    check('people who opened: 1 (Alice, twice)', r.body.total === 1 && hasField(r, 'Times opened', /^2$/), r.body?.rows?.[0]?.fields);
    r = await drill(adminCookie, `kind=unique-opens&campaignId=${A.campaign.id}&min=2`);
    check('opened more than once: 1', r.body.total === 1, r.body);
    r = await drill(adminCookie, `kind=unique-opens&campaignId=${A.campaign.id}&min=3`);
    check('opened 3+ times: 0', r.body.total === 0, r.body);
    // Windows in hand-written SQL must be exact whatever time zone the database runs in (the laptop's is IST:
    // a bare Date shifted every window by 5½ hours). The open was 30 minutes ago, so a window that began an hour ago holds it.
    r = await drill(adminCookie, `kind=unique-opens&campaignId=${A.campaign.id}&since=${encodeURIComponent(hoursAgo(1).toISOString())}`);
    check('people who opened, window starting 1 h ago: 1 (no time-zone shift)', r.body.total === 1, r.body);
    r = await drill(adminCookie, `kind=unique-opens&campaignId=${A.campaign.id}&since=${encodeURIComponent(hoursAgo(0.2).toISOString())}`);
    check('…and a window starting 12 minutes ago: 0', r.body.total === 0, r.body);
    r = await drill(adminCookie, `kind=ledger&scope=org&only=sent&since=${encodeURIComponent(hoursAgo(2.5).toISOString())}`);
    check('ledger, window starting 2.5 h ago: all 5 sent (no time-zone shift)', r.body.total === 5, r.body?.total);
    r = await drill(adminCookie, `kind=ledger-replies&scope=org&since=${encodeURIComponent(hoursAgo(1).toISOString())}`);
    check('ledger replies, window starting 1 h ago: 1 (no time-zone shift)', r.body.total === 1, r.body?.total);
    r = await drill(adminCookie, `kind=opens&campaignId=${A.campaign.id}`);
    check('every open: 2 (scanner left out)', r.body.total === 2, r.body);
    r = await drill(adminCookie, `kind=unique-clicks&campaignId=${A.campaign.id}`);
    check('people who clicked: 1 with the link', r.body.total === 1 && hasField(r, 'Links clicked', /example\.com\/apply/), r.body?.rows?.[0]?.fields);
    r = await drill(adminCookie, `kind=suppressions&view=bounced&campaignId=${A.campaign.id}`);
    check('bounced: 1 with the reason', r.body.total === 1 && hasField(r, 'Plain-English reason', /exist/i), r.body?.rows?.[0]?.fields);
    r = await drill(adminCookie, `kind=replies&campaignId=${A.campaign.id}`);
    check('replies to the campaign: 1 with the text', r.body.total === 1 && /interested/.test(r.body.rows[0]?.body?.text ?? ''), r.body?.rows?.[0]);
    r = await drill(adminCookie, `kind=conversations&campaignId=${A.campaign.id}`);
    check('conversations of the campaign: 1', r.body.total === 1, r.body);
    r = await drill(adminCookie, `kind=conversations&campaignId=${A.campaign.id}&engagement=replied`);
    check('…with a person’s reply: 1', r.body.total === 1, r.body);

    console.log('-- Recruiter Bulk Send --');
    r = await drill(adminCookie, `kind=recruiter-recipients&blastId=${blast.id}&view=sent`);
    check('recruiters sent: 2', r.body.total === 2, r.body);
    r = await drill(adminCookie, `kind=recruiter-recipients&blastId=${blast.id}&view=replied`);
    check('recruiters who replied: 1 (Rita)', r.body.total === 1 && titles(r)[0]!.includes('Rita'), titles(r));
    r = await drill(adminCookie, `kind=recruiter-recipients&blastId=${blast.id}&view=opened`);
    check('recruiters who opened: 1', r.body.total === 1, r.body);
    r = await drill(adminCookie, `kind=recruiter-recipients&blastId=${blast.id}&view=problems`);
    check('skipped/failed/bounced: 1 with the reason', r.body.total === 1 && hasField(r, 'Skipped / failed because', /3 days ago/), r.body?.rows?.[0]?.fields);
    r = await drill(adminCookie, `kind=recruiter-messages&blastId=${blast.id}`);
    check('messages sent: 1 with the recruiters in it', r.body.total === 1 && hasField(r, 'Recruiters', /Rita/), r.body?.rows?.[0]?.fields);

    // The sending chart's Recruiter colours (dashboard): one row per recruiter emailed, first sends apart from follow-ups.
    console.log('-- Recruiter emails on the dashboard chart --');
    const since3h = encodeURIComponent(hoursAgo(3).toISOString());
    r = await drill(adminCookie, `kind=recruiter-emails-sent&view=first&since=${since3h}`);
    check('Recruiter Bulk emails: 2 (Rita and Ravi, the first send)', r.status === 200 && r.body.total === 2 && titles(r).some((t) => t.includes('Rita')) && titles(r).some((t) => t.includes('Ravi')), r.body?.rows && titles(r));
    check('…with the send, kind, mailbox and when', hasField(r, 'Recruiter send', /Drill recruiters$/) && hasField(r, 'Kind', /Recruiter Bulk Send/) && hasField(r, 'Sent from mailbox', /@/) && hasField(r, 'Sent', /./), r.body?.rows?.[0]?.fields);
    r = await drill(adminCookie, `kind=recruiter-emails-sent&view=follow-up&since=${since3h}`);
    check('Recruiter follow-up emails: 2, the bounced one still counted as emailed', r.status === 200 && r.body.total === 2 && r.body.rows.some((x: any) => x.badge?.text === 'Bounced') && hasField(r, 'Kind', /Follow-up, round 2/), r.body?.rows?.map((x: any) => x.badge));
    r = await drill(adminCookie, `kind=recruiter-emails-sent&since=${since3h}`);
    check('both kinds together: 4', r.status === 200 && r.body.total === 4, r.body?.total);
    r = await drill(adminCookie, `kind=recruiter-emails-sent&view=first&since=${encodeURIComponent(hoursAgo(1.5).toISOString())}`);
    check('a window starting 1.5 h ago leaves out the first send (2 h ago): 0', r.body.total === 0, r.body?.total);
    r = await drill(adminCookie, `kind=recruiter-emails-sent&view=follow-up&since=${encodeURIComponent(hoursAgo(1.5).toISOString())}`);
    check('…but keeps the follow-up (1 h ago): 2', r.body.total === 2, r.body?.total);
    r = await drill(adminCookie, 'kind=recruiter-emails-sent&q=ravi');
    check('search finds a recruiter by name (Ravi twice: first send and follow-up)', r.body.total === 2, r.body?.total);
    r = await drill(adminCookie, `kind=recruiter-emails-sent&scope=org&since=${since3h}`);
    check('whole organization: the same 4', r.status === 200 && r.body.total === 4, r.body?.total);
    r = await drill(opCookie, 'kind=recruiter-emails-sent');
    check('an operator cannot open Recruiter emails (403)', r.status === 403, r.body);

    console.log('-- mailbox sends --');
    r = await drill(adminCookie, `kind=mailbox-sends&accountId=${A.account.id}`);
    check('mailbox, last 24 h: 2 emails (admin)', r.status === 200 && r.body.total === 2, r.body);
    r = await drill(opCookie, `kind=mailbox-sends&accountId=${A.account.id}`);
    check('another workspace’s mailbox: refused for an operator', r.status === 403, r.body);

    console.log('-- isolation --');
    r = await drill(opCookie, 'kind=emails-sent');
    check('operator B sees only workspace B (1: zed)', r.status === 200 && r.body.total === 1 && titles(r)[0]!.includes('zed@'), titles(r));
    r = await drill(opCookie, `kind=emails-sent&campaignId=${A.campaign.id}`);
    check('…and not workspace A’s campaign even by id (0)', r.body.total === 0, r.body);
    r = await drill(opCookie, `kind=recruiter-recipients&blastId=${blast.id}`);
    check('…nor A’s Recruiter send (404)', r.status === 404, r.body);
    r = await drill(opCookie, 'kind=emails-sent&scope=org');
    check('operator cannot ask for the whole organization (403)', r.status === 403, r.body);
    for (const kind of ['users', 'workspaces', 'audit-actions', 'ledger', 'ledger-opens']) {
      r = await drill(opCookie, `kind=${kind}`);
      check(`operator cannot open the organization list "${kind}" (403)`, r.status === 403, r.body);
    }
    r = await drill(adminCookie, 'kind=emails-sent&scope=org');
    check('super admin, whole organization: 3 emails sent (A 2 + B 1)', r.status === 200 && r.body.total === 3, r.body);
    r = await drill(adminCookie, 'kind=ledger&scope=org&only=sent');
    // 2 campaign emails (A) + 1 (B) + the Recruiter send's 1 message + its follow-up's 1 message
    check('ledger (org): 5 sent (3 campaign emails + 2 Recruiter messages)', r.status === 200 && r.body.total === 5, r.body?.total);
    // "People who opened" on the Organization page: Alice (campaign email, opened twice) and Rita (a Recruiter send's
    // individual copy). Bob only triggered a link scanner, Ravi never opened, so neither is counted.
    r = await drill(adminCookie, 'kind=ledger-opens&scope=org');
    check('people who opened (org): Alice and Rita, one row each', r.status === 200 && r.body.total === 2 && titles(r).some((t) => t.includes('alice@')) && titles(r).some((t) => t.includes('r1@')) && !titles(r).some((t) => /bob@|r2@/.test(t)), r.body?.rows && titles(r));
    check('…each with the emails they opened and when', hasField(r, 'Emails they opened', /Hello alice|Open roles/) && hasField(r, 'Latest opened', /./), r.body?.rows?.[0]?.fields);
    r = await drill(adminCookie, 'kind=ledger-opens&scope=org&type=CAMPAIGN');
    check('…filtered to Campaigns: only Alice', r.body.total === 1 && titles(r)[0]!.includes('alice@'), titles(r));
    r = await drill(adminCookie, 'kind=ledger-opens&scope=org&type=RECRUITER');
    check('…filtered to Recruiter Bulk Send: only Rita', r.body.total === 1 && titles(r)[0]!.includes('r1@'), titles(r));
    r = await drill(adminCookie, `kind=ledger-opens&scope=org&workspace=${wsB.id}`);
    check('…filtered to workspace B (no opens there): 0', r.body.total === 0, r.body?.total);
    r = await drill(adminCookie, 'kind=ledger-opens&scope=org&q=rita');
    check('…search by name finds Rita', r.body.total === 1, r.body?.total);
    r = await drill(adminCookie, `kind=ledger-opens&scope=org&from=${new Date(Date.now() + 86_400_000).toISOString().slice(0, 10)}&to=${new Date(Date.now() + 2 * 86_400_000).toISOString().slice(0, 10)}`);
    check('…a window with no sends: 0', r.body.total === 0, r.body?.total);
    // The dashboard's other numbers, asked for the whole organization (the Super Admin's "Whole organization" view).
    r = await drill(adminCookie, 'kind=unique-opens&scope=org');
    check('whole-organization dashboard: unique opens lists Alice', r.status === 200 && r.body.total === 1 && titles(r)[0]!.includes('alice@'), titles(r));
    r = await drill(adminCookie, 'kind=approvals&scope=org&view=pending');
    check('whole-organization dashboard: approvals answers (200)', r.status === 200, r.body);
    r = await drill(adminCookie, 'kind=follow-ups&scope=org');
    check('whole-organization dashboard: follow-ups answers (200)', r.status === 200, r.body);
    r = await drill(adminCookie, 'kind=conversations&scope=org&view=open');
    check('whole-organization dashboard: open conversations: 1', r.status === 200 && r.body.total === 1, r.body?.total);
    r = await drill(adminCookie, 'kind=users&scope=org');
    check('users (org): 2', r.status === 200 && r.body.total === 2, r.body);
    r = await drill(adminCookie, 'kind=workspaces&scope=org');
    check('workspaces (org): 2', r.status === 200 && r.body.total === 2, r.body);

    console.log('-- csv --');
    r = await call('/api/drill?kind=emails-sent&format=csv', adminCookie);
    check('csv: text/csv with a header row, one line per email', r.status === 200 && r.type.includes('text/csv') && r.text.split('\n').length >= 3 && /Item,Details,Status,When/.test(r.text), r.text.slice(0, 200));

    console.log('-- pages --');
    for (const p of ['/dashboard', '/admin/organization?days=30', '/performance', '/reports', '/deliverability', '/documents/analytics', '/mailbox-usage', '/quick-send', `/campaigns/${A.campaign.id}`, `/recruiter-send/${blast.id}`, '/admin/organization']) {
      const page = await call(p, adminCookie);
      check(`${p} renders (200)`, page.status === 200, page.status);
    }
    for (const p of [`/api/recruiter-blasts/${blast.id}`, `/api/campaigns/${A.campaign.id}/analytics`]) {
      const apiRes = await call(p, adminCookie);
      check(`${p} answers (200)`, apiRes.status === 200, apiRes.body ?? apiRes.text.slice(0, 200));
    }
    const dash = await call('/dashboard', adminCookie);
    check('dashboard numbers are clickable (role=button with a hint)', (dash.text.match(/role="button"/g) ?? []).length >= 8 && dash.text.includes('Click to see the details'), (dash.text.match(/role="button"/g) ?? []).length);
    const orgPage = await call('/admin/organization?days=30', adminCookie);
    check('organization page numbers are clickable', (orgPage.text.match(/role="button"/g) ?? []).length >= 12, (orgPage.text.match(/role="button"/g) ?? []).length);
    // The dashboard's scope switch: a Super Admin sees it and can ask for the whole organization; an operator never does.
    check('super admin: the dashboard offers "Whole organization"', dash.text.includes('Whole organization') && dash.text.includes('My workspace') && !dash.text.includes('every workspace'), dash.text.includes('Whole organization'));
    const dashOrg = await call('/dashboard?scope=org', adminCookie);
    check('super admin: /dashboard?scope=org renders the whole-organization view', dashOrg.status === 200 && dashOrg.text.includes('Whole organization · every workspace'), dashOrg.status);
    const dashOp = await call('/dashboard?scope=org', opCookie);
    check('operator: /dashboard?scope=org is ignored (own workspace, no switch)', dashOp.status === 200 && !dashOp.text.includes('Whole organization') && !dashOp.text.includes('every workspace'), dashOp.status);

    // The sending chart: an Admin sees the Recruiter colours in its legend; an operator (who cannot open Recruiter sends) does not.
    check('admin dashboard: the sending chart has the Recruiter colours', /Campaign, Quick Send (&amp;|&) Recruiter emails/.test(dash.text) && dash.text.includes('Recruiter Bulk') && dash.text.includes('Recruiter follow-ups'), dash.text.includes('Recruiter Bulk'));
    check('operator dashboard: the chart stays campaigns and Quick Send only', !dashOp.text.includes('Recruiter follow-ups') && /Campaign (&amp;|&) Quick Send emails/.test(dashOp.text), dashOp.text.includes('Recruiter'));
    // Hovering a legend count says how many different people and campaigns / sends are behind it (the hover text is the element's title).
    const titleOf = (re: RegExp) => (dash.text.match(re) ?? [])[0];
    check('legend hover, campaigns: 2 emails · 2 people · 1 campaign', !!titleOf(/title="2 emails · 2 people · 1 campaign\. Click to see the details"/), dash.text.match(/title="[^"]*campaign[^"]*"/g)?.slice(0, 3));
    check('legend hover, Recruiter Bulk: 2 emails · 2 recruiters · 1 send', !!titleOf(/title="2 emails · 2 recruiters · 1 send\. Click to see the details"/), dash.text.match(/title="[^"]*recruiter[^"]*"/g)?.slice(0, 3));
    check('legend hover, follow-ups: 2 emails · 2 recruiters · 1 follow-up', !!titleOf(/title="2 emails · 2 recruiters · 1 follow-up\. Click to see the details"/), dash.text.match(/title="[^"]*follow-up[^"]*"/g)?.slice(0, 3));

    if (process.env.DRILL_UI) {
      console.log('-- in a real browser (headless Chrome) --');
      await uiChecks(adminCookie, { campaignId: A.campaign.id, blastId: blast.id });
    }
  } finally {
    console.log('\n-- cleanup --');
    await cleanupOrg(org.id);
    await prisma.$disconnect();
  }

  console.log(`\n=== ${pass} passed, ${fail} failed ===`);
  process.exit(fail ? 1 : 0);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
