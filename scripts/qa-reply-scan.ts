/**
 * Real check (laptop standby + running dev server, throwaway organisation): /api/cron/reply-scan is secured, scans only the mailbox it
 * is asked for, and a mailbox MailFlow cannot read keeps its error without losing its place.
 *   BASE_URL=http://localhost:3000 npx tsx --env-file=.env scripts/qa-reply-scan.ts
 */
import 'dotenv/config';
import { prisma } from '../lib/db/client';

const BASE = process.env.BASE_URL ?? 'http://localhost:3000';
let pass = 0, fail = 0;
const check = (n: string, ok: boolean, x?: unknown) => { ok ? pass++ : fail++; console.log(`${ok ? 'PASS' : 'FAIL'} ${n}${ok ? '' : ' ' + String(JSON.stringify(x) ?? '').slice(0, 400)}`); };
const stamp = Date.now();
const DOMAIN = `qrs-${stamp}.test`;

async function main() {
  if (!/:5433\//.test(process.env.DATABASE_URL ?? '')) throw new Error('Run against the laptop standby (5433) only.');
  const secret = process.env.CRON_SECRET;
  if (!secret) throw new Error('CRON_SECRET is not set in .env');
  const org = await prisma.organization.create({ data: { name: `QRS ${stamp}`, allowedDomain: DOMAIN } });
  try {
    const unit = await prisma.orgUnit.create({ data: { organizationId: org.id, name: 'Team A' } });
    const u = await prisma.user.create({ data: { organizationId: org.id, orgUnitId: unit.id, googleId: `qrs-${stamp}`, email: `u+${stamp}@${DOMAIN}`, name: 'QRS', role: 'OPERATOR' } });
    const w = await prisma.workspace.create({ data: { organizationId: org.id, orgUnitId: unit.id, ownerId: u.id, name: 'QRS ws' } });
    const mark = new Date(Date.now() - 20 * 60_000);
    const a = await prisma.emailProviderAccount.create({ data: { organizationId: org.id, workspaceId: w.id, userId: u.id, emailAddress: `box+${stamp}@${DOMAIN}`, status: 'CONNECTED', refreshTokenEnc: 'not-a-real-token', replyScanAt: mark } });

    const noAuth = await fetch(`${BASE}/api/cron/reply-scan`);
    check('no secret: 401', noAuth.status === 401, noAuth.status);
    const bad = await fetch(`${BASE}/api/cron/reply-scan`, { headers: { Authorization: 'Bearer wrong' } });
    check('wrong secret: 401', bad.status === 401, bad.status);

    const none = await fetch(`${BASE}/api/cron/reply-scan?mailbox=nobody@${DOMAIN}`, { headers: { Authorization: `Bearer ${secret}` } });
    const noneBody: any = await none.json();
    check('a mailbox that does not exist: scans nothing', none.status === 200 && noneBody.mailboxes.length === 0, noneBody);

    const res = await fetch(`${BASE}/api/cron/reply-scan?mailbox=${encodeURIComponent(a.emailAddress)}`, { headers: { Authorization: `Bearer ${secret}` } });
    const body: any = await res.json();
    check('only the asked-for mailbox is scanned', res.status === 200 && body.mailboxes.length === 1 && body.mailboxes[0].email === a.emailAddress, body);
    check('a mailbox MailFlow cannot read is reported, not thrown', body.mailboxes[0]?.ok === false && body.errors >= 1 && typeof body.mailboxes[0].error === 'string', body.mailboxes?.[0]);
    const after = await prisma.emailProviderAccount.findUniqueOrThrow({ where: { id: a.id } });
    check('it keeps its place (the mark did not move) and the reason is saved', after.replyScanAt?.getTime() === mark.getTime() && /Could not read this mailbox/.test(after.replyScanError ?? ''), { at: after.replyScanAt, err: after.replyScanError });
  } finally {
    await prisma.emailProviderAccount.deleteMany({ where: { organizationId: org.id } });
    await prisma.workspace.deleteMany({ where: { organizationId: org.id } });
    await prisma.user.deleteMany({ where: { organizationId: org.id } });
    await prisma.orgUnit.deleteMany({ where: { organizationId: org.id } });
    await prisma.organization.delete({ where: { id: org.id } });
    await prisma.$disconnect();
  }
  console.log(`\n${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
}

main().catch((e) => { console.error(e); process.exit(1); });
