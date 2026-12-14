/**
 * Reconciliation for the results-first campaign page (audit VIS-06/07, CAMP-23): for each seeded campaign,
 * the number in the Results strip = the rows its drill opens = an independent SQL count, and the percentage
 * text states the base it was computed on. Scratch database only (same guard as qa-polish-seed.ts).
 *
 *   BASE=http://localhost:3516 SEED=seed.json DATABASE_URL=postgresql://postgres@127.0.0.1:5516/mf_f \
 *     npx tsx scripts/qa-polish-campaign-recon.ts
 */
import 'dotenv/config';
import fs from 'node:fs';
import { prisma } from '../lib/db/client';
import { resultMeasures } from '../lib/campaigns/resultRates';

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
const n = (v: unknown) => Number(v);

async function main() {
  for (const [label, id] of Object.entries(seed.campaigns as Record<string, string>)) {
    if (label === 'draft') continue;
    console.log(`-- ${label} (${id.slice(0, 8)})`);
    const a = await get(`/api/campaigns/${id}/analytics?tab=overview`);
    const s = a.stats;
    // Independent SQL
    const [{ sent, failed, audience }] = (await prisma.$queryRaw<{ sent: bigint; failed: bigint; audience: bigint }[]>`
      SELECT count(*) FILTER (WHERE status = 'SENT') AS sent, count(*) FILTER (WHERE status = 'FAILED') AS failed, count(*) AS audience FROM "EmailJob" WHERE "campaignId" = ${id}`) as [{ sent: bigint; failed: bigint; audience: bigint }];
    const [{ opened }] = (await prisma.$queryRaw<{ opened: bigint }[]>`SELECT count(DISTINCT lower(email)) AS opened FROM "EmailTrackingEvent" WHERE "campaignId" = ${id} AND type = 'OPEN' AND automated = false`) as [{ opened: bigint }];
    const [{ clicked }] = (await prisma.$queryRaw<{ clicked: bigint }[]>`SELECT count(DISTINCT lower(email)) AS clicked FROM "EmailTrackingEvent" WHERE "campaignId" = ${id} AND type = 'CLICK' AND automated = false`) as [{ clicked: bigint }];
    const [{ replied }] = (await prisma.$queryRaw<{ replied: bigint }[]>`
      SELECT count(*) AS replied FROM "Conversation" c WHERE c."gmailThreadId" IN (SELECT DISTINCT "gmailThreadId" FROM "EmailJob" WHERE "campaignId" = ${id} AND "gmailThreadId" IS NOT NULL)`) as [{ replied: bigint }];
    check('sent = SQL', s.sent === n(sent), { api: s.sent, sql: n(sent) });
    check('failed = SQL', s.failed === n(failed), { api: s.failed, sql: n(failed) });
    check('audience = SQL', s.audience === n(audience), { api: s.audience, sql: n(audience) });
    check('opened = SQL', s.opens === n(opened), { api: s.opens, sql: n(opened) });
    check('clicked = SQL', s.clicks === n(clicked), { api: s.clicks, sql: n(clicked) });
    check('replied = SQL', s.replied === n(replied), { api: s.replied, sql: n(replied) });
    // Drill totals = tile
    const drill = async (kind: string, extra = '') => (await get(`/api/drill?kind=${kind}&campaignId=${id}${extra}`)).total as number;
    check('drill sent = tile', (await drill('emails-sent')) === s.sent);
    check('drill failed = tile', (await drill('emails-failed')) === s.failed);
    check('drill opened = tile', (await drill('unique-opens')) === s.opens);
    check('drill clicked = tile', (await drill('unique-clicks')) === s.clicks);
    check('drill replied = tile', (await drill('conversations')) === s.replied);
    // Percentage text states its base and equals the hand division
    const m = resultMeasures(s);
    check('sent text: share of the audience', m.sent.text === (n(audience) > 0 ? `${Math.round((n(sent) / n(audience)) * 100)}% of ${n(audience).toLocaleString('en-IN')} in the audience` : ''), m.sent.text);
    // Opened, clicked and replied divide by DELIVERED emails (sent minus those whose address bounced at or after the send; metric dictionary, package B).
    const [{ delivered }] = (await prisma.$queryRaw<{ delivered: bigint }[]>`
      SELECT count(*) AS delivered FROM "EmailJob" j JOIN "Campaign" c ON c.id = j."campaignId"
      WHERE j."campaignId" = ${id} AND j.status = 'SENT'
        AND NOT EXISTS (SELECT 1 FROM "EmailSuppression" u JOIN "Workspace" w ON w.id = u."workspaceId"
                        WHERE u.reason = 'BOUNCED' AND w."organizationId" = c."organizationId"
                          AND lower(btrim(u.email)) = lower(btrim(j."toEmail")) AND u."createdAt" >= j."sentAt")`) as [{ delivered: bigint }];
    check('opened text: share of delivered', m.opened.text.endsWith(`of ${n(delivered).toLocaleString('en-IN')} delivered`) && m.opened.pct === (n(delivered) ? Math.round((n(opened) / n(delivered)) * 100) : null), m.opened.text);
    check('failed text: share of the audience', m.failed.pct === (n(audience) ? Math.round((n(failed) / n(audience)) * 100) : null), m.failed.text);
  }
  console.log(`\n${pass} passed, ${fail} failed`);
  await prisma.$disconnect();
  process.exit(fail ? 1 : 0);
}
main().catch((e) => { console.error(e); process.exit(1); });
