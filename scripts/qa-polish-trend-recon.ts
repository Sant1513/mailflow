/**
 * Reconciliation for the trend charts (audit VIS-17, CAMP-15, INS-17): each plotted day equals an independent
 * SQL count by India calendar day, and the chart totals equal the tiles beside them. Scratch database only.
 *
 *   BASE=http://localhost:3516 SEED=seed.json DATABASE_URL=postgresql://postgres@127.0.0.1:5516/mf_f \
 *     npx tsx scripts/qa-polish-trend-recon.ts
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
const IST = (col: string) => `to_char((${col} AT TIME ZONE 'UTC') AT TIME ZONE 'Asia/Kolkata', 'YYYY-MM-DD')`;
const toMap = (rows: { day: string; n: bigint }[]) => Object.fromEntries(rows.map((r) => [r.day, Number(r.n)]));
const sameMap = (a: Record<string, number>, b: Record<string, number>) => {
  const keys = new Set([...Object.keys(a), ...Object.keys(b)]);
  return [...keys].every((k) => (a[k] ?? 0) === (b[k] ?? 0));
};

async function main() {
  console.log('-- campaign per-day chart');
  for (const [label, id] of Object.entries(seed.campaigns as Record<string, string>)) {
    if (label === 'draft') continue;
    const a = await get(`/api/campaigns/${id}/analytics?tab=overview`);
    const trend = a.trend as { day: string; sent: number; opens: number; clicks: number; failed: number }[];
    const col = (k: 'sent' | 'opens' | 'clicks' | 'failed') => Object.fromEntries(trend.map((t) => [t.day, t[k]]).filter(([, v]) => (v as number) > 0));
    const sentSql = toMap(await prisma.$queryRawUnsafe(`SELECT ${IST('"sentAt"')} AS day, count(*) AS n FROM "EmailJob" WHERE "campaignId" = $1 AND status = 'SENT' AND "sentAt" IS NOT NULL GROUP BY 1`, id));
    const failedSql = toMap(await prisma.$queryRawUnsafe(`SELECT ${IST('"lastAttemptAt"')} AS day, count(*) AS n FROM "EmailJob" WHERE "campaignId" = $1 AND status = 'FAILED' AND "lastAttemptAt" IS NOT NULL GROUP BY 1`, id));
    const opensSql = toMap(await prisma.$queryRawUnsafe(`SELECT ${IST('"createdAt"')} AS day, count(*) AS n FROM "EmailTrackingEvent" WHERE "campaignId" = $1 AND type = 'OPEN' AND automated = false GROUP BY 1`, id));
    const clicksSql = toMap(await prisma.$queryRawUnsafe(`SELECT ${IST('"createdAt"')} AS day, count(*) AS n FROM "EmailTrackingEvent" WHERE "campaignId" = $1 AND type = 'CLICK' AND automated = false GROUP BY 1`, id));
    console.log(`  ${label} (${id.slice(0, 8)}) — ${trend.length} days`);
    check('sent per India day = SQL', sameMap(col('sent') as Record<string, number>, sentSql), { chart: col('sent'), sql: sentSql });
    check('failed per India day = SQL', sameMap(col('failed') as Record<string, number>, failedSql));
    check('opens per India day = SQL', sameMap(col('opens') as Record<string, number>, opensSql), { chart: col('opens'), sql: opensSql });
    check('clicks per India day = SQL', sameMap(col('clicks') as Record<string, number>, clicksSql));
    check('chart sent total = Sent tile', trend.reduce((s, t) => s + t.sent, 0) === a.stats.sent, { chart: trend.reduce((s, t) => s + t.sent, 0), tile: a.stats.sent });
    check('chart opens total = "Opens in all" tile', trend.reduce((s, t) => s + t.opens, 0) === a.stats.totalOpens);
    check('days are in order and unique', trend.every((t, i) => i === 0 || trend[i - 1]!.day < t.day));
  }

  console.log('-- Performance trend');
  const to = new Date(Date.now() + 330 * 60_000).toISOString().slice(0, 10);
  const from = new Date(Date.now() + 330 * 60_000 - 30 * 86_400_000).toISOString().slice(0, 10);
  const p = await get(`/api/performance?from=${from}&to=${to}`);
  const trend = p.trend as { day: string; opened: number; resolved: number }[];
  const openedSql = toMap(await prisma.$queryRawUnsafe(
    `SELECT ${IST('"createdAt"')} AS day, count(*) AS n FROM "Conversation" WHERE "workspaceId" = $1 AND ${IST('"createdAt"')} >= $2 AND ${IST('"createdAt"')} <= $3 GROUP BY 1`,
    seed.workspace, from, to,
  ));
  check('first plotted day is the From day (was one day early)', trend[0]?.day === from, { first: trend[0]?.day, from });
  check('last plotted day is the To day (was dropped)', trend[trend.length - 1]?.day === to, { last: trend[trend.length - 1]?.day, to });
  check('opened per India day = SQL', sameMap(Object.fromEntries(trend.filter((t) => t.opened > 0).map((t) => [t.day, t.opened])), openedSql), { openedSql });
  check('chart total = Total conversations tile', trend.reduce((s, t) => s + t.opened, 0) === p.kpis.total, { chart: trend.reduce((s, t) => s + t.opened, 0), tile: p.kpis.total });
  const bad = await fetch(`${BASE}/api/performance?from=not-a-date&to=${to}`, { headers: { cookie } });
  check('an invalid date is refused with 400 (was a 500)', bad.status === 400, bad.status);
  const wide = await fetch(`${BASE}/api/performance?from=2020-01-01&to=${to}`, { headers: { cookie } });
  check('a range over 13 months is refused with 400', wide.status === 400, wide.status);

  console.log(`\n${pass} passed, ${fail} failed`);
  await prisma.$disconnect();
  process.exit(fail ? 1 : 0);
}
main().catch((e) => { console.error(e); process.exit(1); });
