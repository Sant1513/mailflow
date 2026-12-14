/**
 * Reconciliation for the Deliverability page after its aggregates moved from Node to SQL (audit INS-24):
 * the numbers equal what the old Prisma `distinct` / `groupBy` code computes, computed here independently.
 * Adds a few synthetic suppression rows (including a repeated address) to the scratch database first.
 * Scratch database only.
 *
 *   BASE=http://localhost:3516 SEED=seed.json DATABASE_URL=postgresql://postgres@127.0.0.1:5516/mf_f \
 *     npx tsx scripts/qa-polish-deliv-recon.ts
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

async function main() {
  const workspaceId: string = seed.workspace;
  const campaignId: string = seed.campaigns.bouncy;
  const have = await prisma.emailSuppression.count({ where: { workspaceId, reason: 'BOUNCED', campaignId } });
  if (have === 0) {
    const t = Date.now();
    const rows = [
      ['a@bounce.example', 0], ['a@bounce.example', 1], ['b@bounce.example', 2], ['c@bounce.example', 3], ['c@bounce.example', 4], ['d@bounce.example', 5],
    ] as const;
    await prisma.emailSuppression.createMany({
      data: rows.map(([email, i]) => ({ workspaceId, email, reason: 'BOUNCED', source: 'BOUNCE', detail: `550 user unknown #${i}`, campaignId, createdAt: new Date(t - i * 3_600_000) })),
    });
    await prisma.emailSuppression.create({ data: { workspaceId, email: 'old@bounce.example', reason: 'BOUNCED', source: 'BOUNCE', campaignId: null, createdAt: new Date(t - 2 * 3_600_000) } });
  }

  const days = 30;
  const since = new Date(Date.now() - days * 86_400_000);
  const api = await (await fetch(`${BASE}/api/deliverability?days=${days}`, { headers: { cookie } })).json();

  // The old implementation, written the old way (Prisma distinct / groupBy), as the oracle.
  const oldBounces = (await prisma.emailSuppression.findMany({ where: { workspaceId: { in: [workspaceId] }, reason: 'BOUNCED', campaignId: { not: null }, createdAt: { gte: since } }, distinct: ['email'], select: { email: true } })).length;
  const scope = { campaign: { workspaceId: { in: [workspaceId] } } };
  const oldOpens = (await prisma.emailTrackingEvent.groupBy({ by: ['emailJobId'], where: { ...scope, type: 'OPEN', automated: false, createdAt: { gte: since } } })).length;
  const oldClicks = (await prisma.emailTrackingEvent.groupBy({ by: ['emailJobId'], where: { ...scope, type: 'CLICK', automated: false, createdAt: { gte: since } } })).length;
  const oldRecent = await prisma.emailSuppression.findMany({
    where: { workspaceId: { in: [workspaceId] }, reason: 'BOUNCED' }, orderBy: { createdAt: 'desc' }, distinct: ['email'], take: 20,
    select: { email: true, detail: true, createdAt: true, campaign: { select: { id: true, name: true } } },
  });

  check('bounce count (distinct addresses) = old Prisma distinct', api.rates.bounce.detail.startsWith(`${oldBounces} of `), { api: api.rates.bounce.detail, old: oldBounces });
  check('opened = old groupBy', api.engagement.opened === oldOpens, { api: api.engagement.opened, old: oldOpens });
  check('clicked = old groupBy', api.engagement.clicked === oldClicks, { api: api.engagement.clicked, old: oldClicks });
  // Rows with the same timestamp have no defined order in the old code, so compare the timestamps in order, not the addresses.
  const times = (rows: { createdAt: string | Date }[]) => rows.map((r) => new Date(r.createdAt).getTime());
  check('recent bounces: same count, same newest-first timestamps', JSON.stringify(times(api.recentBounces)) === JSON.stringify(times(oldRecent)), { api: times(api.recentBounces), old: times(oldRecent) });
  const newestOf = async (email: string) => (await prisma.emailSuppression.findFirst({ where: { workspaceId, reason: 'BOUNCED', email }, orderBy: { createdAt: 'desc' }, select: { createdAt: true, detail: true, campaignId: true } }))!;
  let allNewest = true;
  for (const r of api.recentBounces as any[]) {
    const n = await newestOf(r.email);
    if (new Date(r.createdAt).getTime() !== n.createdAt.getTime() || (r.campaign?.id ?? null) !== n.campaignId) allNewest = false;
  }
  check('recent bounces: each address shows its newest row and its campaign', allNewest);
  check('a repeated address appears once', new Set(api.recentBounces.map((r: any) => r.email)).size === api.recentBounces.length);

  console.log(`\n${pass} passed, ${fail} failed`);
  await prisma.$disconnect();
  process.exit(fail ? 1 : 0);
}
main().catch((e) => { console.error(e); process.exit(1); });
