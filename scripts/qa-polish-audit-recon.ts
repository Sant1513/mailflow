/**
 * Reconciliation for the audit log and the per-user "Actions" count (audit ADM-17, ADM-18): the Actions number on the
 * Organization page = the rows its drill opens = an independent SQL count that leaves out housekeeping codes; the audit
 * log's default view hides exactly those rows and says how many. Adds synthetic audit rows to the scratch database first.
 * Scratch database only.
 *
 *   BASE=http://localhost:3516 SEED=seed.json DATABASE_URL=postgresql://postgres@127.0.0.1:5516/mf_f \
 *     npx tsx scripts/qa-polish-audit-recon.ts
 */
import 'dotenv/config';
import fs from 'node:fs';
import { prisma } from '../lib/db/client';
import { userActivity } from '../lib/analytics/metrics';
import { HOUSEKEEPING_ACTIONS } from '../lib/audit/actions';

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
const get = async (path: string) => (await fetch(`${BASE}${path}`, { headers: { cookie } })).json() as Promise<any>;

async function main() {
  const ws = await prisma.workspace.findUniqueOrThrow({ where: { id: seed.workspace }, select: { organizationId: true } });
  const organizationId = ws.organizationId;
  const admin = await prisma.user.findFirstOrThrow({ where: { organizationId, role: 'SUPER_ADMIN' }, select: { id: true, name: true } });

  await prisma.auditLog.deleteMany({ where: { organizationId, targetType: 'AuditRecon' } });
  const plan: [string, number][] = [['CAMPAIGN_SEND', 3], ['ROLE_CHANGE', 2], ['GMAIL_SYNC', 40], ['RECRUITER_SEND_LIST_EDIT', 60], ['CAMPAIGN_APPROVAL_EMAIL', 7], ['SOME_NEW_FEATURE_THING', 1]];
  for (const [action, n] of plan) {
    await prisma.auditLog.createMany({ data: Array.from({ length: n }, () => ({ organizationId, actorId: admin.id, action, targetType: 'AuditRecon', targetId: 'x'.repeat(12) })) });
  }
  const intent = 3 + 2 + 1; // everything except the three housekeeping codes
  const housekeeping = 40 + 60 + 7;

  const days = 30;
  const rows = await userActivity(organizationId, days);
  const mine = rows.find((r) => r.id === admin.id)!;
  const since = new Date(Date.now() - days * 86_400_000);
  const sql = await prisma.$queryRawUnsafe<{ n: bigint }[]>(
    `SELECT COUNT(*) AS n FROM "AuditLog" WHERE "organizationId" = $1 AND "actorId" = $2 AND "createdAt" >= $3 AND NOT ("action" = ANY($4::text[]))`,
    organizationId, admin.id, since, HOUSEKEEPING_ACTIONS,
  );
  const drill = await get(`/api/drill?scope=org&kind=audit-actions&userId=${admin.id}&since=${since.toISOString()}&pageSize=25`);
  const recon = await prisma.auditLog.count({ where: { organizationId, actorId: admin.id, targetType: 'AuditRecon', action: { notIn: HOUSEKEEPING_ACTIONS } } });
  check('synthetic intent rows = what the script inserted', recon === intent, { recon, intent });
  check('Actions tile counts the synthetic intent rows (plus any other non-housekeeping rows) = independent SQL', mine.actions === Number(sql[0]!.n), { tile: mine.actions, sql: Number(sql[0]!.n) });
  check('Actions tile >= synthetic intent rows and < what the old count would have been', mine.actions >= intent && mine.actions < intent + housekeeping, mine.actions);
  check('drill total = tile', drill.total === mine.actions, { drill: drill.total, tile: mine.actions });

  const def = await get(`/api/admin/audit-logs?from=${since.toISOString().slice(0, 10)}&actorId=${admin.id}&targetType=AuditRecon`);
  check('default view shows only decisions and changes', def.total === intent, { total: def.total });
  check('default view says how many automatic rows it hides', def.hidden === housekeeping, { hidden: def.hidden });
  const all = await get(`/api/admin/audit-logs?from=${since.toISOString().slice(0, 10)}&actorId=${admin.id}&targetType=AuditRecon&view=all`);
  check('"Everything" = decisions + housekeeping', all.total === intent + housekeeping, { total: all.total });
  const one = await get(`/api/admin/audit-logs?from=${since.toISOString().slice(0, 10)}&targetType=AuditRecon&action=GMAIL_SYNC`);
  check('choosing a housekeeping action shows it even in the default view', one.total === 40, { total: one.total });
  const sending = await get(`/api/admin/audit-logs?from=${since.toISOString().slice(0, 10)}&targetType=AuditRecon&view=sending`);
  check('the Sending group shows only sending codes', sending.total === 3, { total: sending.total });
  const other = await get(`/api/admin/audit-logs?from=${since.toISOString().slice(0, 10)}&targetType=AuditRecon&view=other`);
  check('an unknown code is never hidden (group "Other")', other.total === 1, { total: other.total });
  const bad = await fetch(`${BASE}/api/admin/audit-logs?page=abc`, { headers: { cookie } });
  check('?page=abc gives the first page, not a 500', bad.status === 200, bad.status);
  const bad2 = await fetch(`${BASE}/api/inbox?pageSize=abc`, { headers: { cookie } });
  check('?pageSize=abc on the Inbox gives the default, not a 500', bad2.status === 200, bad2.status);

  if (!process.env.KEEP) await prisma.auditLog.deleteMany({ where: { organizationId, targetType: 'AuditRecon' } }); // KEEP=1 leaves the rows for a rendered look
  console.log(`\n${pass} passed, ${fail} failed`);
  await prisma.$disconnect();
  process.exit(fail ? 1 : 0);
}
main().catch((e) => { console.error(e); process.exit(1); });
