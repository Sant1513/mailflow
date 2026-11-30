/**
 * Real check (laptop standby + running dev server, throwaway organisation): the Team replies view tells an admin when replies
 * cannot be read from a mailbox (behind, or disconnected after carrying sends), and says nothing when all is well.
 *   BASE_URL=http://localhost:3000 npx tsx --env-file=.env scripts/qa-reply-sync-health.ts
 */
import 'dotenv/config';
import crypto from 'node:crypto';
import puppeteer from 'puppeteer-core';
import { Role } from '@prisma/client';
import { prisma } from '../lib/db/client';

const BASE = process.env.BASE_URL ?? 'http://localhost:3000';
let pass = 0, fail = 0;
const check = (n: string, ok: boolean, x?: unknown) => { ok ? pass++ : fail++; console.log(`${ok ? 'PASS' : 'FAIL'} ${n}${ok ? '' : ' ' + String(JSON.stringify(x) ?? '').slice(0, 400)}`); };
const stamp = Date.now();
const DOMAIN = `qrh-${stamp}.test`;

async function cleanup(orgId: string) {
  const wss = (await prisma.workspace.findMany({ where: { organizationId: orgId }, select: { id: true } })).map((w) => w.id);
  await prisma.recruiterBlastGroup.deleteMany({ where: { blast: { organizationId: orgId } } });
  await prisma.recruiterBlast.deleteMany({ where: { organizationId: orgId } });
  const users = (await prisma.user.findMany({ where: { organizationId: orgId }, select: { id: true } })).map((u) => u.id);
  await prisma.session.deleteMany({ where: { userId: { in: users } } });
  await prisma.auditLog.deleteMany({ where: { organizationId: orgId } });
  await prisma.emailProviderAccount.deleteMany({ where: { organizationId: orgId } });
  await prisma.workspace.deleteMany({ where: { id: { in: wss } } });
  await prisma.user.deleteMany({ where: { organizationId: orgId } });
  await prisma.orgUnit.deleteMany({ where: { organizationId: orgId } });
  await prisma.organization.delete({ where: { id: orgId } });
}

async function main() {
  if (!/:5433\//.test(process.env.DATABASE_URL ?? '')) throw new Error('Run against the laptop standby (5433) only.');
  const org = await prisma.organization.create({ data: { name: `QRH ${stamp}`, allowedDomain: DOMAIN } });
  const browser = await puppeteer.launch({ executablePath: 'C:/Program Files/Google/Chrome/Application/chrome.exe', headless: true });
  try {
    const unit = await prisma.orgUnit.create({ data: { organizationId: org.id, name: 'Team A' } });
    const mk = async (tag: string, role: Role, status = 'CONNECTED', lastSyncAt: Date | null = null) => {
      const u = await prisma.user.create({ data: { organizationId: org.id, orgUnitId: unit.id, googleId: `qrh-${tag}-${stamp}`, email: `${tag}+${stamp}@${DOMAIN}`, name: `QRH ${tag}`, role } });
      const w = await prisma.workspace.create({ data: { organizationId: org.id, orgUnitId: unit.id, ownerId: u.id, name: `QRH ${tag} ws` } });
      const a = await prisma.emailProviderAccount.create({ data: { organizationId: org.id, workspaceId: w.id, userId: u.id, emailAddress: `${tag}-box+${stamp}@${DOMAIN}`, displayName: tag, status, refreshTokenEnc: status === 'CONNECTED' ? 'x' : null, lastSyncAt } });
      const token = crypto.randomBytes(32).toString('hex');
      await prisma.session.create({ data: { sessionToken: token, userId: u.id, expires: new Date(Date.now() + 3600_000) } });
      return { u, w, a, token };
    };
    const admin = await mk('admin', Role.ADMIN, 'CONNECTED', new Date());
    const fresh = await mk('fresh', Role.OPERATOR, 'CONNECTED', new Date(Date.now() - 10 * 60_000));
    const api = async (token: string) => { const r = await fetch(`${BASE}/api/inbox?filter=all&scope=team`, { headers: { cookie: `next-auth.session-token=${token}` } }); return (await r.json()) as any; };

    // 1. everything current: nothing to say
    let j = await api(admin.token);
    check('all mailboxes current: no lagging, no unreadable', j.replySync?.lagging.length === 0 && j.replySync?.unreadable.length === 0 && j.replySync?.mailboxes === 2, j.replySync);

    // 2. a mailbox that never synced and one not synced for a day
    const never = await mk('never', Role.OPERATOR, 'CONNECTED', null);
    const old = await mk('old', Role.OPERATOR, 'CONNECTED', new Date(Date.now() - 26 * 3600_000));
    j = await api(admin.token);
    check('never-synced and 26-hour-old mailboxes are reported, longest-waiting first', j.replySync?.lagging.length === 2 && j.replySync.lagging[0].email === never.a.emailAddress && j.replySync.lagging[1].email === old.a.emailAddress, j.replySync);

    // 3. a disconnected mailbox that has NOT carried sends is not reported; one that has, is
    const gone = await mk('gone', Role.OPERATOR, 'DISCONNECTED', null);
    j = await api(admin.token);
    check('a disconnected mailbox that never sent anything is not reported', j.replySync?.unreadable.length === 0, j.replySync);
    const blast = await prisma.recruiterBlast.create({ data: { organizationId: org.id, workspaceId: admin.w.id, createdById: admin.u.id, name: 'QRH send', subject: 's', html: '<p>x</p>', plainText: 'x', body: 'x', status: 'COMPLETED' } });
    await prisma.recruiterBlastGroup.create({ data: { blastId: blast.id, seq: 1, status: 'SENT', recipientCount: 1, accountId: gone.a.id, sentAt: new Date() } });
    j = await api(admin.token);
    check('a disconnected mailbox that carried a send is reported as unreadable', j.replySync?.unreadable.length === 1 && j.replySync.unreadable[0].email === gone.a.emailAddress && j.replySync.unreadable[0].status === 'DISCONNECTED', j.replySync);

    // 4. operators get no such thing; "my inbox" view does not compute it
    const op = (await (await fetch(`${BASE}/api/inbox?filter=all&scope=team`, { headers: { cookie: `next-auth.session-token=${fresh.token}` } })).json()) as any;
    check('an operator gets no health data (no Team replies view)', op.replySync === undefined && op.canSeeTeam === false, [op.replySync, op.canSeeTeam]);
    const mine = (await (await fetch(`${BASE}/api/inbox?filter=all`, { headers: { cookie: `next-auth.session-token=${admin.token}` } })).json()) as any;
    check('the admin\'s own inbox does not carry it', mine.replySync === undefined, mine.replySync);

    // 5. the page shows the notice in Team replies
    const page = await browser.newPage();
    await page.setViewport({ width: 1280, height: 900 });
    await page.setCookie({ name: 'next-auth.session-token', value: admin.token, url: BASE });
    await page.goto(`${BASE}/inbox`, { waitUntil: 'networkidle2' });
    await page.waitForFunction(() => [...document.querySelectorAll('button')].some((b) => b.textContent?.trim() === 'Team replies'), { timeout: 20000 });
    for (let i = 0; i < 6; i++) {
      await new Promise((r) => setTimeout(r, 1500)); // let the page hydrate, then click until the view switches
      await page.evaluate(() => { [...document.querySelectorAll('button')].find((b) => b.textContent?.trim() === 'Team replies')?.click(); });
      if (await page.waitForFunction(() => document.body.innerText.includes('Some replies may be missing'), { timeout: 4000 }).then(() => true, () => false)) break;
    }
    const text = await page.evaluate(() => document.body.innerText);
    check('the notice names the disconnected mailbox and counts the mailboxes that are behind', text.includes('Some replies may be missing') && text.includes('gone-box') && /2 mailboxes have not been read for over 3 hours/.test(text), text.slice(0, 600));
    await page.screenshot({ path: 'C:/Users/abhis/AppData/Local/Temp/claude/61608f3f1e2e82db/d507a307-ea8a-4510-b8be-598ed155b4d0/scratchpad/reply-health.png' });
    await page.close();
  } finally {
    await browser.close();
    await cleanup(org.id).catch((e) => console.error('cleanup', e));
    await prisma.$disconnect();
  }
  console.log(`\n${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
}

main().catch((e) => { console.error(e); process.exit(1); });
