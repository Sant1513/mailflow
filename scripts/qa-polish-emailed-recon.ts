/**
 * Reconciliation for Contacts "Recently emailed" (audit ADM-22): a recruiter send that went out and later
 * bounced still counts as emailed, in the filter, in the "Last emailed" column and in an independent SQL count;
 * a failed send does not. Adds a few synthetic contacts and one recruiter send to the scratch database first.
 * Scratch database only.
 *
 *   BASE=http://localhost:3516 SEED=seed.json DATABASE_URL=postgresql://postgres@127.0.0.1:5516/mf_f \
 *     npx tsx scripts/qa-polish-emailed-recon.ts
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
const get = async (path: string) => (await fetch(`${BASE}${path}`, { headers: { cookie } })).json() as Promise<any>;
const DAY = 86_400_000;

async function main() {
  const workspaceId: string = seed.workspace;
  const ws = await prisma.workspace.findUniqueOrThrow({ where: { id: workspaceId }, select: { organizationId: true } });
  const organizationId = ws.organizationId;
  const admin = await prisma.user.findFirstOrThrow({ where: { organizationId, role: 'SUPER_ADMIN' }, select: { id: true } });
  const tag = 'emailed-recon';

  // Clean up an earlier run, then build: A sent 2 d ago, B sent 2 d ago and bounced, C failed, D sent 20 d ago, E bounced 20 d ago, F never emailed.
  await prisma.recruiterBlast.deleteMany({ where: { organizationId, name: tag } });
  await prisma.contact.deleteMany({ where: { workspaceId, primaryEmail: { endsWith: '@emailed-recon.example' } } });
  const people = ['a', 'b', 'c', 'd', 'e', 'f'].map((l) => `${l}@emailed-recon.example`);
  await prisma.contact.createMany({ data: people.map((primaryEmail) => ({ organizationId, workspaceId, primaryEmail, name: primaryEmail.split('@')[0]! })) });
  const now = Date.now();
  const blast = await prisma.recruiterBlast.create({
    data: { organizationId, workspaceId, createdById: admin.id, name: tag, subject: 'Recon', html: '<p>x</p>', plainText: 'x', body: 'x', status: 'COMPLETED' },
  });
  const rec = (email: string, status: string, ageDays: number | null) => ({ blastId: blast.id, email, status, sentAt: ageDays === null ? null : new Date(now - ageDays * DAY) });
  await prisma.recruiterBlastRecipient.createMany({
    data: [rec(people[0]!, 'SENT', 2), rec(people[1]!, 'BOUNCED', 2), rec(people[2]!, 'FAILED', null), rec(people[3]!, 'SENT', 20), rec(people[4]!, 'BOUNCED', 20)],
  });

  const names = (r: any) => (r.contacts as { primaryEmail: string }[]).filter((c) => c.primaryEmail.endsWith('@emailed-recon.example')).map((c) => c.primaryEmail[0]).sort().join('');
  const within = await get(`/api/contacts?emailed=within&emailedDays=10&pageSize=200&workspaceId=${workspaceId}`);
  const not = await get(`/api/contacts?emailed=not&emailedDays=10&pageSize=200&workspaceId=${workspaceId}`);
  check('"emailed within 10 days" = sent (a) and sent-then-bounced (b)', names(within) === 'ab', names(within));
  check('"not emailed within 10 days" = failed (c), old (d, e) and never (f)', names(not) === 'cdef', names(not));

  const row = (r: any, l: string) => (r.contacts as any[]).find((c) => c.primaryEmail === `${l}@emailed-recon.example`);
  check('"Last emailed" shows the bounced send (b), not "never"', !!row(within, 'b')?.lastEmailed, row(within, 'b')?.lastEmailed);
  check('"Last emailed" is empty for the failed send (c) and for a person never emailed (f)', row(not, 'c')?.lastEmailed === null && row(not, 'f')?.lastEmailed === null);

  // Independent SQL: how many of these six were emailed in the window, by any of the rules.
  const sql = await prisma.$queryRaw<{ n: bigint }[]>`
    SELECT COUNT(*) AS n FROM "Contact" c WHERE c."workspaceId" = ${workspaceId} AND c."primaryEmail" LIKE '%@emailed-recon.example' AND EXISTS (
      SELECT 1 FROM "RecruiterBlastRecipient" r WHERE lower(r."email") = lower(c."primaryEmail") AND r."status" IN ('SENT', 'BOUNCED')
        AND r."sentAt" >= (now() AT TIME ZONE 'UTC') - interval '10 days')`;
  check('count of "within" = independent SQL', Number(sql[0]!.n) === names(within).length, { sql: Number(sql[0]!.n), api: names(within).length });
  check('total in the response = rows on the page (list = tile)', within.total === (within.contacts as unknown[]).length, { total: within.total, rows: (within.contacts as unknown[]).length });

  await prisma.recruiterBlast.deleteMany({ where: { id: blast.id } });
  await prisma.contact.deleteMany({ where: { workspaceId, primaryEmail: { endsWith: '@emailed-recon.example' } } });
  console.log(`\n${pass} passed, ${fail} failed`);
  await prisma.$disconnect();
  process.exit(fail ? 1 : 0);
}
main().catch((e) => { console.error(e); process.exit(1); });
