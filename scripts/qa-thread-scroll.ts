/**
 * Real check (laptop standby + running server, throwaway organisation): a conversation stays scrollable after a long message is
 * opened in full or its quoted text is shown. The thread card must grow with its content (never shrink and clip it), so the
 * page behind it has something to scroll, with the mouse wheel and with the scroll bar.
 *   BASE_URL=http://localhost:3000 npx tsx --env-file=.env scripts/qa-thread-scroll.ts
 */
import 'dotenv/config';
import crypto from 'node:crypto';
import puppeteer, { type Page } from 'puppeteer-core';
import { Role } from '@prisma/client';
import { prisma } from '../lib/db/client';

const BASE = process.env.BASE_URL ?? 'http://localhost:3000';
let pass = 0, fail = 0;
const check = (n: string, ok: boolean, x?: unknown) => { ok ? pass++ : fail++; console.log(`${ok ? 'PASS' : 'FAIL'} ${n}${ok ? '' : ' ' + String(JSON.stringify(x) ?? '').slice(0, 400)}`); };
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const stamp = Date.now();
const DOMAIN = `qts-${stamp}.test`;

const para = (i: number) => `<p style="margin:0 0 14px">Paragraph ${i}. Masai started in Bengaluru in 2019 as a coding school with one promise: learn first, and pay only after you get a job. That pay-after-placement model has kept us focused on outcomes from day one.</p>`;
const tall = (n: number, tag: string) => Array.from({ length: n }, (_, i) => para(i + 1)).join('').replace('Paragraph 1.', `${tag} first.`).replace(`Paragraph ${n}.`, `${tag} LAST.`);

async function cleanup(orgId: string) {
  const wss = (await prisma.workspace.findMany({ where: { organizationId: orgId }, select: { id: true } })).map((w) => w.id);
  const convs = (await prisma.conversation.findMany({ where: { workspaceId: { in: wss } }, select: { id: true } })).map((c) => c.id);
  await prisma.internalNote.deleteMany({ where: { conversationId: { in: convs } } });
  await prisma.conversationMessage.deleteMany({ where: { conversationId: { in: convs } } });
  await prisma.conversation.deleteMany({ where: { id: { in: convs } } });
  await prisma.contact.deleteMany({ where: { workspaceId: { in: wss } } });
  const users = (await prisma.user.findMany({ where: { organizationId: orgId }, select: { id: true } })).map((u) => u.id);
  await prisma.session.deleteMany({ where: { userId: { in: users } } });
  await prisma.auditLog.deleteMany({ where: { organizationId: orgId } });
  await prisma.emailProviderAccount.deleteMany({ where: { organizationId: orgId } });
  await prisma.workspace.deleteMany({ where: { organizationId: orgId } });
  await prisma.user.deleteMany({ where: { organizationId: orgId } });
  await prisma.orgUnit.deleteMany({ where: { organizationId: orgId } });
  await prisma.organization.delete({ where: { id: orgId } });
}

/** What the page can scroll, measured in the page. */
const measure = (page: Page) => page.evaluate(() => {
  const card = document.querySelector('[data-thread]') as HTMLElement;
  const scroller = card.parentElement as HTMLElement;
  let up: HTMLElement | null = scroller;
  // the nearest ancestor (or the scroller itself) that really overflows
  const chain: HTMLElement[] = [];
  while (up) { chain.push(up); up = up.parentElement; }
  const scrollable = chain.find((e) => e.scrollHeight > e.clientHeight + 2 && /(auto|scroll)/.test(getComputedStyle(e).overflowY));
  const msgs = Array.from(card.querySelectorAll('[data-message]')) as HTMLElement[];
  const contentHeight = msgs.reduce((n, m) => n + m.getBoundingClientRect().height, 0);
  return {
    cardHeight: Math.round(card.getBoundingClientRect().height),
    cardClipsContent: card.scrollHeight > card.clientHeight + 2,
    contentHeight: Math.round(contentHeight),
    scrollerClient: scroller.clientHeight,
    scrollerScroll: scroller.scrollHeight,
    scrollableTag: scrollable ? `${scrollable.tagName}#${scrollable.id}` : null,
    viewport: window.innerHeight,
  };
});

async function main() {
  if (!/:5433\//.test(process.env.DATABASE_URL ?? '')) throw new Error('Run against the laptop standby (5433) only.');
  const org = await prisma.organization.create({ data: { name: `QTS ${stamp}`, allowedDomain: DOMAIN } });
  const browser = await puppeteer.launch({ executablePath: 'C:/Program Files/Google/Chrome/Application/chrome.exe', headless: true });
  try {
    const unit = await prisma.orgUnit.create({ data: { organizationId: org.id, name: 'Team' } });
    const u = await prisma.user.create({ data: { organizationId: org.id, orgUnitId: unit.id, googleId: `qts-${stamp}`, email: `admin+${stamp}@${DOMAIN}`, name: 'QTS admin', role: Role.ADMIN } });
    const w = await prisma.workspace.create({ data: { organizationId: org.id, orgUnitId: unit.id, ownerId: u.id, name: 'QTS ws' } });
    const a = await prisma.emailProviderAccount.create({ data: { organizationId: org.id, workspaceId: w.id, userId: u.id, emailAddress: `box+${stamp}@${DOMAIN}`, displayName: 'box', status: 'CONNECTED' } });
    const token = crypto.randomBytes(32).toString('hex');
    await prisma.session.create({ data: { sessionToken: token, userId: u.id, expires: new Date(Date.now() + 3600_000) } });

    const mk = async (subject: string, html: string, plain: string) => {
      const email = `hr-${subject}+${stamp}@gmail.com`;
      const c = await prisma.contact.create({ data: { organizationId: org.id, workspaceId: w.id, primaryEmail: email, name: 'HR Person' } });
      const conv = await prisma.conversation.create({ data: { organizationId: org.id, workspaceId: w.id, ownerId: u.id, contactId: c.id, recipientEmail: email, subject, emailProviderAccountId: a.id, gmailThreadId: `QTS-${subject}-${stamp}`, messageCount: 1, firstMessageAt: new Date(), lastMessageAt: new Date(), unread: false } });
      await prisma.conversationMessage.create({ data: { conversationId: conv.id, gmailThreadId: conv.gmailThreadId!, direction: 'INBOUND', classification: 'HUMAN_REPLY', senderEmail: email, senderName: 'HR Person', recipientEmail: a.emailAddress, cc: [], bcc: [], sentAt: new Date(), status: 'RECEIVED', htmlBody: html, plainTextBody: plain } });
      return conv.id;
    };
    // 1: a long message (starts clipped, "Show full message")   2: a short reply that quotes a long email ("Show quoted text")
    const longId = await mk('long', `<div>${tall(30, 'Long')}</div>`, 'Long message');
    const quotedId = await mk('quoted', `<div>Thanks, please send the details.</div><div class="gmail_quote"><div>On Wed, 25 Nov 2026 at 16:01, Masai School &lt;box@x.com&gt; wrote:</div><blockquote class="gmail_quote" style="margin:0 0 0 .8ex;border-left:1px solid #ccc;padding-left:1ex">${tall(30, 'Quoted')}</blockquote></div>`, 'Thanks, please send the details.');

    const open = async (id: string) => {
      const page = await browser.newPage();
      await page.setViewport({ width: 1334, height: 754 });
      await page.setCookie({ name: 'next-auth.session-token', value: token, url: BASE });
      await page.goto(`${BASE}/inbox/${id}`, { waitUntil: 'networkidle2', timeout: 60_000 });
      await page.waitForSelector('[data-thread] iframe', { timeout: 30_000 });
      await sleep(2000); // the frame measures itself a few times after loading
      return page;
    };
    const clickText = async (page: Page, text: string) => {
      for (let i = 0; i < 20; i++) {
        const ok = await page.evaluate((t) => { const b = Array.from(document.querySelectorAll('button')).find((x) => x.textContent?.includes(t)); if (b) { (b as HTMLButtonElement).click(); return true; } return false; }, text);
        if (ok) return true;
        await sleep(500);
      }
      return false;
    };
    const wheelScrolls = async (page: Page) => {
      await page.mouse.move(600, 400);
      const before = await page.evaluate(() => { const c = document.querySelector('[data-thread]')!; let e: HTMLElement | null = c.parentElement; while (e) { if (e.scrollHeight > e.clientHeight + 2 && /(auto|scroll)/.test(getComputedStyle(e).overflowY)) return { tag: e.tagName + '#' + e.id, top: e.scrollTop }; e = e.parentElement; } return { tag: null as string | null, top: 0 }; });
      await page.mouse.wheel({ deltaY: 700 });
      await sleep(600);
      const after = await page.evaluate(() => { const c = document.querySelector('[data-thread]')!; let e: HTMLElement | null = c.parentElement; while (e) { if (e.scrollHeight > e.clientHeight + 2 && /(auto|scroll)/.test(getComputedStyle(e).overflowY)) return e.scrollTop; e = e.parentElement; } return 0; });
      return { before, after };
    };

    // ── a long message, opened in full ───────────────────────────────
    let page = await open(longId);
    check('long message: the page says "Show full message"', await clickText(page, 'Show full message'));
    await sleep(1200);
    let m = await measure(page);
    check('long message opened in full: the card is as tall as its content and clips nothing', !m.cardClipsContent && m.cardHeight >= m.contentHeight - 4, m);
    check('long message opened in full: there is something to scroll', m.scrollableTag !== null, m);
    let ws = await wheelScrolls(page);
    check('long message opened in full: the mouse wheel scrolls the thread', ws.after > ws.before.top, ws);
    await page.evaluate(() => { const c = document.querySelector('[data-thread]')!; let e: HTMLElement | null = c.parentElement; while (e) { if (e.scrollHeight > e.clientHeight + 2 && /(auto|scroll)/.test(getComputedStyle(e).overflowY)) e.scrollTop = 99999; e = e.parentElement; } });
    await sleep(400);
    const reachable = await page.evaluate(() => { const b = document.querySelector('[data-open-reply]') as HTMLElement | null; if (!b) return null; const r = b.getBoundingClientRect(); return { bottom: Math.round(r.bottom), vh: window.innerHeight }; });
    check('long message opened in full: scrolled to the end, the Reply button is on screen', !!reachable && reachable.bottom <= reachable.vh + 1 && reachable.bottom > 0, reachable);
    await page.close();

    // ── a short reply with its quoted text shown ─────────────────────
    page = await open(quotedId);
    check('quoted: the page says "Show quoted text"', await clickText(page, 'Show quoted text'));
    await sleep(1500);
    m = await measure(page);
    check('quoted text shown: the card is as tall as its content and clips nothing', !m.cardClipsContent && m.cardHeight >= m.contentHeight - 4, m);
    check('quoted text shown: it is long, so it starts clipped with "Show full message"', await clickText(page, 'Show full message'));
    await sleep(1200);
    m = await measure(page);
    check('quoted text shown in full: the card is as tall as its content and there is something to scroll', !m.cardClipsContent && m.cardHeight >= m.contentHeight - 4 && m.scrollableTag !== null, m);
    ws = await wheelScrolls(page);
    check('quoted text shown: the mouse wheel scrolls the thread', ws.after > ws.before.top, ws);
    await page.close();

    // ── and a narrow screen (phone) ──────────────────────────────────
    page = await open(longId);
    await page.setViewport({ width: 390, height: 780, isMobile: true });
    await sleep(800);
    await clickText(page, 'Show full message');
    await sleep(1200);
    m = await measure(page);
    check('phone: the card is as tall as its content and clips nothing', !m.cardClipsContent && m.cardHeight >= m.contentHeight - 4, m);
    await page.close();
  } finally {
    await browser.close().catch(() => undefined);
    await cleanup(org.id).catch((e) => console.log('cleanup failed', e?.message));
    await prisma.$disconnect();
  }
  console.log(`\n${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
}

main().catch((e) => { console.error(e); process.exit(1); });
