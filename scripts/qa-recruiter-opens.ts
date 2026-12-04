/**
 * QA of how a Recruiter send counts opens (lib/recruiterSend/opens.ts), against a running app and a
 * SCRATCH database, with throwaway fixtures in their own organization. Nothing is sent.
 *
 * The send holds the cases of the owner's 4 Dec 2026 screenshot: a recruiter whose email bounced
 * (5.1.10) yet has 4 stored opens, scanner hits seconds after sending, a reader with 7 hits over
 * 104 minutes, and real hits made through the pixel route with a browser, Microsoft's scanner and
 * Apple Mail Privacy Protection. Checked over HTTP (the page's JSON, the CSV, the list) and, with
 * SHOT=1, in headless Chrome (the table rows as a person sees them, and a phone-width overflow check).
 *
 * It writes fixtures, so it refuses the live database (127.0.0.1:5433) unless QA_ALLOW_LIVE=1.
 *
 * Usage (scratch database, app started on it):
 *   DATABASE_URL=postgresql://…@127.0.0.1:5499/… BASE_URL=http://localhost:3011 npx tsx scripts/qa-recruiter-opens.ts
 *   add SHOT=1 SHOT_DIR=<folder> to also screenshot the page with headless Chrome (puppeteer-core)
 */
import 'dotenv/config';
import crypto from 'node:crypto';
import path from 'node:path';
import { Role } from '@prisma/client';
import { prisma } from '../lib/db/client';
import { openToken } from '../lib/recruiterSend/core';
import { chainCandidates } from '../lib/recruiterSend/followUp';

const dbUrl = new URL(process.env.DATABASE_URL ?? 'postgresql://none@none/none');
if (dbUrl.port === '5433' && process.env.QA_ALLOW_LIVE !== '1') {
  console.error('Refusing to write QA fixtures into the live database (port 5433). Point DATABASE_URL at a scratch database.');
  process.exit(2);
}

const BASE_URL = process.env.BASE_URL ?? 'http://localhost:3011';
const COOKIE = BASE_URL.startsWith('https://') ? '__Secure-next-auth.session-token' : 'next-auth.session-token';
let pass = 0;
let fail = 0;
const failures: string[] = [];
function check(name: string, ok: boolean, extra?: unknown) {
  if (ok) { pass++; console.log(`  PASS ${name}`); } else { fail++; failures.push(name); console.log(`  FAIL ${name}`, extra !== undefined ? JSON.stringify(extra).slice(0, 600) : ''); }
}

async function sessionFor(userId: string) {
  const sessionToken = crypto.randomBytes(32).toString('hex');
  await prisma.session.create({ data: { sessionToken, userId, expires: new Date(Date.now() + 3600_000) } });
  return { header: `${COOKIE}=${sessionToken}`, name: COOKIE, value: sessionToken };
}
async function call(path: string, cookie: string | null) {
  const res = await fetch(`${BASE_URL}${path}`, { redirect: 'manual', headers: cookie ? { Cookie: cookie } : {} });
  const text = await res.text();
  let json: any = null;
  try { json = JSON.parse(text); } catch { /* not json */ }
  return { status: res.status, json, text, headers: res.headers };
}
const pixel = (groupId: string, userAgent: string | null) =>
  fetch(`${BASE_URL}/api/track/rb/${openToken(groupId)}`, { headers: { ...(userAgent ? { 'user-agent': userAgent } : {}), 'x-forwarded-for': '203.0.113.7' } });

const CHROME = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Safari/537.36';
const EDGE12 = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/42.0.2311.135 Safari/537.36 Edge/12.246 Mozilla/5.0';
const stamp = Date.now();
const DOMAIN = `qa-opens-${stamp}.test`;
let orgId = '';
const MIN = 60_000;
const SENT_AT = new Date(Date.now() - 3 * 3600_000);
const at = (ms: number) => new Date(SENT_AT.getTime() + ms);

async function cleanup(id: string) {
  const blasts = (await prisma.recruiterBlast.findMany({ where: { organizationId: id }, select: { id: true } })).map((b) => b.id);
  await prisma.recruiterBlastOpenEvent.deleteMany({ where: { blastId: { in: blasts } } });
  await prisma.recruiterBlastRecipient.deleteMany({ where: { blastId: { in: blasts } } });
  await prisma.recruiterBlastGroup.deleteMany({ where: { blastId: { in: blasts } } });
  await prisma.recruiterBlast.deleteMany({ where: { id: { in: blasts } } });
  const users = (await prisma.user.findMany({ where: { organizationId: id }, select: { id: true } })).map((u) => u.id);
  await prisma.session.deleteMany({ where: { userId: { in: users } } });
  await prisma.auditLog.deleteMany({ where: { organizationId: id } });
  await prisma.integrationSettings.deleteMany({ where: { organizationId: id } });
  await prisma.emailProviderAccount.deleteMany({ where: { organizationId: id } });
  await prisma.workspace.deleteMany({ where: { organizationId: id } });
  await prisma.user.deleteMany({ where: { organizationId: id } });
  await prisma.orgUnit.deleteMany({ where: { organizationId: id } });
  await prisma.organization.delete({ where: { id } });
}

async function main() {
  console.log(`=== Recruiter send opens QA against ${BASE_URL} (database port ${dbUrl.port}) ===\n`);
  const org = await prisma.organization.create({ data: { name: `QA opens ${stamp}`, allowedDomain: DOMAIN } });
  orgId = org.id;
  const unit = await prisma.orgUnit.create({ data: { organizationId: org.id, name: `QA opens team ${stamp}`, domains: [DOMAIN] } });
  const admin = await prisma.user.create({ data: { organizationId: org.id, orgUnitId: unit.id, googleId: `qao-${stamp}`, email: `qao+${stamp}@${DOMAIN}`, name: 'QA Opens', role: Role.ADMIN } });
  const ws = await prisma.workspace.create({ data: { organizationId: org.id, orgUnitId: unit.id, ownerId: admin.id, name: `QA opens ws ${stamp}` } });
  const acct = await prisma.emailProviderAccount.create({ data: { organizationId: org.id, workspaceId: ws.id, userId: admin.id, emailAddress: `one-${stamp}@${DOMAIN}`, displayName: 'one', status: 'CONNECTED' } }); // no tokens: can't send
  const blast = await prisma.recruiterBlast.create({
    data: { organizationId: org.id, workspaceId: ws.id, createdById: admin.id, name: 'QA opens send', mode: 'INDIVIDUAL', subject: 'Hiring partners', html: '<p>Hello</p>', plainText: 'Hello', body: 'Hello', columns: ['Email'], emailColumn: 'Email', gapSeconds: 3, status: 'COMPLETED', startedAt: SENT_AT, completedAt: new Date() },
  });
  const em = (n: string) => `${n}+${stamp}@gmail.com`;
  type Person = { n: string; sentAt?: Date; status?: string; skipReason?: string; replied?: boolean; legacy?: { count: number; first: number; last: number } };
  const people: Person[] = [
    { n: 'real' }, // opens made through the pixel route below
    { n: 'late', legacy: { count: 7, first: 6_000, last: 104 * MIN } }, // 7 hits, first 6 s after sending, last 104 min after (ujjwal.raina@tracxn.com)
    { n: 'legacyscan', legacy: { count: 5, first: 5_000, last: 10_000 } }, // sa@pythian.com: all hits within 10 s
    { n: 'bounced', status: 'BOUNCED', skipReason: "Bounced: Address doesn't exist (5.1.10)", legacy: { count: 4, first: 8_000, last: 12 * MIN + 43_000 } }, // s@lionbridge.com
    { n: 'httpscan', sentAt: new Date(Date.now() - 20_000) }, // sent 20 s ago, an ordinary browser hits the pixel at once
    { n: 'edge' },
    { n: 'mpp' },
    { n: 'replied', replied: true },
    { n: 'quiet' },
    ...Array.from({ length: 210 }, (_, i) => ({ n: `z${String(i).padStart(3, '0')}` })), // so there is a second page
  ];
  const groups: Record<string, string> = {};
  for (const [i, p] of people.entries()) {
    const sentAt = p.sentAt ?? SENT_AT;
    const l = p.legacy;
    const g = await prisma.recruiterBlastGroup.create({
      data: {
        blastId: blast.id, seq: i + 1, status: 'SENT', recipientCount: 1, accountId: acct.id, plannedAccountId: acct.id, fromEmail: acct.emailAddress, gmailThreadId: `QAO-${p.n}`, messageIdHeader: `<qao-${p.n}-${stamp}@x>`, sentAt,
        ...(l ? { openCount: l.count, firstOpenedAt: at(l.first), lastOpenedAt: at(l.last) } : {}),
      },
    });
    groups[p.n] = g.id;
    await prisma.recruiterBlastRecipient.create({
      data: { blastId: blast.id, email: em(p.n), name: p.n.toUpperCase(), groupId: g.id, status: p.status ?? 'SENT', skipReason: p.skipReason ?? null, sentAt, repliedAt: p.replied ? new Date() : null, ...(l ? { openCount: l.count, openedAt: at(l.first) } : {}) },
    });
  }
  const cookie = await sessionFor(admin.id);

  // ── The pixel route: every hit is stored, only readings move the counters ──
  console.log('Pixel route');
  const hit = async (n: string, ua: string | null) => (await pixel(groups[n]!, ua)).status;
  check('the pixel answers 200 with a GIF', (await pixel(groups.real!, CHROME)).headers.get('content-type') === 'image/gif');
  check('an immediate second hit (the same reader) is a repeat view', (await hit('real', CHROME)) === 200);
  await hit('httpscan', CHROME);
  await hit('edge', EDGE12);
  await hit('mpp', 'Mozilla/5.0');
  const events = await prisma.recruiterBlastOpenEvent.findMany({ where: { blastId: blast.id }, orderBy: { at: 'asc' } });
  const ev = (n: string) => events.filter((e) => e.groupId === groups[n]);
  check('real: first hit counted, repeat not', ev('real').length === 2 && ev('real')[0]!.counted && !ev('real')[1]!.counted && /repeat view/.test(ev('real')[1]!.reason ?? ''), ev('real'));
  check('real: the address and browser are stored', ev('real')[0]!.ip === '203.0.113.7' && ev('real')[0]!.userAgent === CHROME, ev('real')[0]);
  check('httpscan: a hit 20 s after sending is stored, not counted', ev('httpscan').length === 1 && !ev('httpscan')[0]!.counted && /within a minute/.test(ev('httpscan')[0]!.reason ?? ''), ev('httpscan'));
  check('edge: Microsoft’s old-Edge scanner is stored, not counted', ev('edge').length === 1 && !ev('edge')[0]!.counted && /Defender/.test(ev('edge')[0]!.reason ?? ''), ev('edge'));
  check('mpp: Apple Mail Privacy Protection is stored, not counted', ev('mpp').length === 1 && !ev('mpp')[0]!.counted && /Apple Mail Privacy/.test(ev('mpp')[0]!.reason ?? ''), ev('mpp'));
  const counters = async (n: string) => (await prisma.recruiterBlastGroup.findUnique({ where: { id: groups[n]! }, select: { openCount: true } }))!.openCount;
  check('only the real reader moved a counter', (await counters('real')) === 1 && (await counters('httpscan')) === 0 && (await counters('edge')) === 0 && (await counters('mpp')) === 0);
  // The same reader comes back 50 minutes later: a second reading. (Moving the stored times back stands in for waiting.)
  const earlier = new Date(Date.now() - 50 * MIN);
  await prisma.recruiterBlastGroup.update({ where: { id: groups.real! }, data: { firstOpenedAt: earlier, lastOpenedAt: new Date(Date.now() - 45 * MIN) } });
  await prisma.recruiterBlastRecipient.updateMany({ where: { groupId: groups.real! }, data: { openedAt: earlier } });
  await hit('real', CHROME);
  check('real: a hit 45 minutes after the last counted one is a new reading', (await counters('real')) === 2);

  // ── The page's JSON ──
  console.log('\nGET /api/recruiter-blasts/:id');
  const detail = await call(`/api/recruiter-blasts/${blast.id}`, cookie.header);
  check('200', detail.status === 200, [detail.status, detail.text.slice(0, 200)]);
  const rows: any[] = detail.json?.recipients ?? [];
  const row = (n: string) => rows.find((r) => r.email === em(n));
  check('tile: 6 readings (real 2 + late 4), 2 recruiters opened', detail.json?.stats?.opens === 6 && detail.json?.stats?.openedRecruiters === 2, detail.json?.stats);
  check('bounced recruiter (4 stored hits) shows no open and says how many were ignored', row('bounced')?.status === 'BOUNCED' && row('bounced')?.openCount === 0 && row('bounced')?.openedAt === null && row('bounced')?.opensIgnored === 4, row('bounced'));
  check('late: 7 hits → 4 readings, shown at the last real hit', row('late')?.openCount === 4 && new Date(row('late').openedAt).getTime() === at(104 * MIN).getTime(), row('late'));
  check('real: 2 readings, first one 50 minutes ago', row('real')?.openCount === 2, row('real'));
  for (const n of ['legacyscan', 'httpscan', 'edge', 'mpp', 'quiet']) check(`${n}: not opened`, row(n)?.openCount === 0 && row(n)?.openedAt === null, row(n));
  check('legacy scanner-only row says its 5 hits were ignored', row('legacyscan')?.opensIgnored === 5, row('legacyscan'));
  check('order: replied first, then most readings, then by address', rows[0]?.email === em('replied') && rows[1]?.email === em('late') && rows[2]?.email === em('real') && rows[3]?.email === em('bounced'), rows.slice(0, 5).map((r) => r.email));
  check('200 recruiters on page 1 and the rest on page 2', rows.length === 200 && (await call(`/api/recruiter-blasts/${blast.id}?page=2`, cookie.header)).json?.recipients?.length === people.length - 200);
  check('no recruiter appears on two pages', new Set([...rows, ...((await call(`/api/recruiter-blasts/${blast.id}?page=2`, cookie.header)).json?.recipients ?? [])].map((r: any) => r.email)).size === people.length);
  const g = (n: string) => (detail.json?.groups as any[]).find((x) => x.id === groups[n]);
  check('Emails table: bounced email 0 opens and no "first opened"; late 4; real 2', g('bounced')?.openCount === 0 && g('bounced')?.firstOpenedAt === null && g('late')?.openCount === 4 && g('real')?.openCount === 2, [g('bounced'), g('late'), g('real')]);

  console.log('\nGET /api/recruiter-blasts/:id/progress (the live poll)');
  const prog = await call(`/api/recruiter-blasts/${blast.id}/progress`, cookie.header);
  check('same totals as the full page', prog.json?.stats?.opens === 6 && prog.json?.stats?.openedRecruiters === 2, prog.json?.stats);
  check('same Emails table numbers', (prog.json?.groups as any[]).find((x) => x.id === groups.bounced)?.openCount === 0 && (prog.json?.groups as any[]).find((x) => x.id === groups.late)?.openCount === 4);

  console.log('\nThe list of sends, the follow-up tab and the CSV');
  const list = await call('/api/recruiter-blasts', cookie.header);
  const listed = (list.json?.blasts as any[] | undefined)?.find((b) => b.id === blast.id);
  check('list: 2 recruiters opened, 6 opens', listed?.openedRecruiters === 2 && listed?.opens === 6, listed);
  const fu = await call('/api/recruiter-follow-ups', cookie.header);
  check('follow-up tab: opened = 2', (fu.json?.sources as any[] | undefined)?.find((b) => b.id === blast.id)?.opened === 2, fu.json?.sources?.[0]);
  const csv = (f: string) => call(`/api/recruiter-blasts/${blast.id}/export?filter=${f}`, cookie.header);
  const opened = await csv('opened');
  check('CSV opened = only real readers', opened.text.includes(em('late')) && opened.text.includes(em('real')) && !opened.text.includes(em('bounced')) && !opened.text.includes(em('edge')) && !opened.text.includes(em('legacyscan')), opened.text.slice(0, 400));
  const notOpened = await csv('not_opened');
  check('CSV not-opened = delivered without a real reading (scanner-only included, bounced not)', notOpened.text.includes(em('legacyscan')) && notOpened.text.includes(em('mpp')) && !notOpened.text.includes(em('bounced')) && !notOpened.text.includes(em('late')));
  const cands = await chainCandidates(blast.id);
  const cand = (n: string) => cands.find((c) => c.email === em(n));
  check('follow-up audience: late and real are "opened"; scanner-only ones are not; bounced is left out', cand('late')?.opened === true && cand('real')?.opened === true && cand('legacyscan')?.opened === false && cand('httpscan')?.opened === false && cand('edge')?.opened === false && !cand('bounced'), cands.slice(0, 4));
  const hist = await call(`/api/history?direction=recruiter&q=${encodeURIComponent(em('bounced'))}`, cookie.header);
  check('history: the bounced recruiter has no opens', hist.status === 200 && ((hist.json?.items as any[]) ?? []).every((r) => r.openCount === 0), hist.json?.items?.[0] ?? hist.status);

  if (process.env.SHOT) await screenshots(blast.id, cookie, em);
}

/** The page as a person sees it, in headless Chrome (the Browser pane times out on localhost). */
async function screenshots(blastId: string, cookie: { name: string; value: string }, em: (n: string) => string) {
  console.log('\nHeadless Chrome');
  const puppeteer = (await import('puppeteer-core')).default;
  const dir = process.env.SHOT_DIR ?? process.cwd();
  const browser = await puppeteer.launch({ executablePath: process.env.CHROME_PATH ?? 'C:/Program Files/Google/Chrome/Application/chrome.exe', headless: true, args: ['--no-sandbox'] });
  try {
    const page = await browser.newPage();
    await page.setViewport({ width: 1280, height: 1500 });
    await page.setCookie({ name: cookie.name, value: cookie.value, url: BASE_URL });
    const errors: string[] = [];
    page.on('pageerror', (e) => errors.push(String(e)));
    await page.goto(`${BASE_URL}/recruiter-send/${blastId}`, { waitUntil: 'networkidle2', timeout: 60_000 });
    await page.waitForFunction((e) => document.body.innerText.includes(e), { timeout: 30_000 }, em('late'));
    const cells = await page.evaluate((emails) => {
      const out: Record<string, string> = {};
      for (const tr of Array.from(document.querySelectorAll('tr'))) {
        const t = (tr as HTMLElement).innerText;
        for (const e of emails) if (t.includes(e)) out[e] = Array.from(tr.querySelectorAll('td')).map((td) => (td as HTMLElement).innerText.replace(/\s+/g, ' ').trim()).join(' | ');
      }
      return out;
    }, ['bounced', 'late', 'real', 'edge', 'legacyscan', 'quiet'].map(em));
    for (const [e, text] of Object.entries(cells)) console.log(`    ${text}`);
    const opened = (n: string) => /✓/.test(cells[em(n)] ?? '');
    check('page: bounced row shows no ✓', cells[em('bounced')] !== undefined && !opened('bounced') && /bounced/.test(cells[em('bounced')]!), cells[em('bounced')]);
    check('page: late shows ✓ 4×, real ✓ 2×', /✓ 4×/.test(cells[em('late')] ?? '') && /✓ 2×/.test(cells[em('real')] ?? ''), [cells[em('late')], cells[em('real')]]);
    check('page: scanner-only and quiet rows are on the page and show no ✓', ['edge', 'legacyscan', 'quiet'].every((n) => cells[em(n)] !== undefined && !opened(n)), cells);
    const text = await page.evaluate(() => document.body.innerText);
    check('page: the "Recruiters who opened" tile says 2', /Recruiters who opened\s*\n?\s*2\b/.test(text), text.match(/Recruiters who opened[\s\S]{0,20}/)?.[0]);
    check('page: says what an open is', /Opens count readings/.test(text));
    const tip = await page.evaluate((e) => Array.from(document.querySelectorAll('tr')).find((tr) => (tr as HTMLElement).innerText.includes(e))?.querySelector('td[title]')?.getAttribute('title') ?? '', em('bounced'));
    check('page: the bounced row explains its ignored hits on hover', /4 automatic hits ignored/.test(tip), tip);
    await page.screenshot({ path: path.join(dir, 'recruiter-send-opens-desktop.png') });
    await page.setViewport({ width: 390, height: 900, isMobile: true });
    await page.reload({ waitUntil: 'networkidle2' });
    await page.waitForFunction((e) => document.body.innerText.includes(e), { timeout: 30_000 }, em('late'));
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
    check('phone width: the page does not scroll sideways', overflow <= 1, overflow);
    check('no script errors', errors.length === 0, errors);
    await page.screenshot({ path: path.join(dir, 'recruiter-send-opens-phone.png'), fullPage: false });
  } finally {
    await browser.close();
  }
}

main()
  .catch((err) => { fail++; failures.push(`script crashed: ${err instanceof Error ? err.message : String(err)}`); console.error(err); })
  .finally(async () => {
    if (orgId) await cleanup(orgId).catch((e) => console.error('cleanup failed (remove org', orgId, 'by hand):', e.message));
    console.log(`\n${pass} passed, ${fail} failed`);
    if (failures.length) console.log('Failed:\n - ' + failures.join('\n - '));
    await prisma.$disconnect();
    process.exit(fail ? 1 : 0);
  });
