/**
 * Reconciliation for the notification bell (audit ADM-20): "Approval requested" stops counting as unread when nothing
 * is pending, keeps counting while something is, and "mark all of one kind read" clears only that kind. Adds synthetic
 * notifications to the scratch database and temporarily puts the seeded draft campaign into PENDING_APPROVAL.
 * Scratch database only.
 *
 *   BASE=http://localhost:3516 SEED=seed.json DATABASE_URL=postgresql://postgres@127.0.0.1:5516/mf_f \
 *     npx tsx scripts/qa-polish-notif-recon.ts
 */
import 'dotenv/config';
import fs from 'node:fs';
import { prisma } from '../lib/db/client';

if (!/@(127\.0\.0\.1|localhost):5516\//.test(process.env.DATABASE_URL ?? '')) {
  console.error('Refusing to run: scratch database only.');
  process.exit(2);
}
const BASE = process.env.BASE ?? 'http://localhost:3516';
const seed = JSON.parse(fs.readFileSync(process.env.SEED!, 'utf8'));
const cookie = `next-auth.session-token=${seed.admin.token}`;
let pass = 0, fail = 0;
const check = (name: string, ok: boolean, extra?: unknown) => {
  ok ? pass++ : fail++;
  console.log(`${ok ? '  ✓' : '  ✗'} ${name}${ok ? '' : ` ${JSON.stringify(extra)}`}`);
};
const get = async () => (await fetch(`${BASE}/api/notifications?limit=50`, { headers: { cookie } })).json() as Promise<any>;
const post = async (body: unknown) => (await fetch(`${BASE}/api/notifications`, { method: 'POST', headers: { cookie, 'content-type': 'application/json' }, body: JSON.stringify(body) })).json() as Promise<any>;

async function main() {
  const workspaceId: string = seed.workspace;
  const ws = await prisma.workspace.findUniqueOrThrow({ where: { id: workspaceId }, select: { organizationId: true } });
  const admin = await prisma.user.findFirstOrThrow({ where: { organizationId: ws.organizationId, role: 'SUPER_ADMIN' }, select: { id: true } });
  const draft: string = seed.campaigns.draft;
  const mk = (type: string, n: number) => Array.from({ length: n }, (_, i) => ({ userId: admin.id, workspaceId, type, title: `recon ${type} ${i}`, read: false }));

  await prisma.notification.deleteMany({ where: { userId: admin.id } });
  await prisma.campaign.updateMany({ where: { organizationId: ws.organizationId, status: 'PENDING_APPROVAL' }, data: { status: 'DRAFT' } });
  await prisma.notification.createMany({ data: [...mk('APPROVAL_REQUESTED', 5), ...mk('NEW_REPLY', 3)] });

  const a = await get();
  check('nothing pending: the 5 approval requests no longer count as unread', a.unread === 3, { unread: a.unread });
  check('unread by kind lists only what is unresolved', JSON.stringify(a.unreadByType) === JSON.stringify({ NEW_REPLY: 3 }), a.unreadByType);

  await prisma.campaign.update({ where: { id: draft }, data: { status: 'PENDING_APPROVAL' } });
  await prisma.notification.createMany({ data: mk('APPROVAL_REQUESTED', 2) });
  const b = await get();
  check('something pending: approval requests stay unread', b.unread === 5 && b.unreadByType.APPROVAL_REQUESTED === 2, b.unreadByType);

  const marked = await post({ type: 'NEW_REPLY' });
  check('"mark all replies read" clears 3 and leaves the approvals', marked.marked === 3 && marked.unread === 2, marked);
  const bad = await fetch(`${BASE}/api/notifications?limit=abc`, { headers: { cookie } });
  check('?limit=abc gives the default, not a 500', bad.status === 200, bad.status);

  // The decision is made: nothing pending any more, the 2 requests resolve on the next look
  await prisma.campaign.update({ where: { id: draft }, data: { status: 'DRAFT' } });
  const c = await get();
  check('once the request is decided, the bell empties itself', c.unread === 0, { unread: c.unread });

  const sql = await prisma.notification.count({ where: { userId: admin.id, read: false } });
  check('bell count = independent SQL count of unread rows', c.unread === sql, { api: c.unread, sql });

  await prisma.notification.deleteMany({ where: { userId: admin.id, title: { startsWith: 'recon ' } } });
  console.log(`\n${pass} passed, ${fail} failed`);
  await prisma.$disconnect();
  process.exit(fail ? 1 : 0);
}
main().catch((e) => { console.error(e); process.exit(1); });
