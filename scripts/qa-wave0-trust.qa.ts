/**
 * Package A (Trust fixes) QA against a THROWAWAY Postgres with synthetic rows: for every number package A changed, the tile
 * (the API / library the page reads) = the drill-down list = an independent SQL count. Fixture users only; the real account
 * and the production database are never touched (a guard refuses any database that is not 127.0.0.1:5511).
 *
 *   DATABASE_URL=postgresql://scratch:pw@127.0.0.1:5511/postgres DIRECT_URL=<same> \
 *     node node_modules/vitest/vitest.mjs run --config scripts/qa-wave0-trust.vitest.config.ts
 *
 * The session is faked (the routes are called directly); everything else is the real code on the real schema.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { Prisma } from '@prisma/client';

const sess = vi.hoisted(() => ({ cur: null as any }));
vi.mock('@/lib/auth/session', () => {
  class ForbiddenError extends Error {}
  return {
    requireSession: async () => sess.cur,
    requireRole: async (roles: string[]) => {
      if (!roles.includes(sess.cur.role)) throw new ForbiddenError('Requires one of: ' + roles.join(', '));
      return sess.cur;
    },
    isSuperAdmin: (s: { role: string }) => s.role === 'SUPER_ADMIN',
    ForbiddenError,
    UnauthorizedError: class extends Error {},
    OrgLockedError: class extends Error {},
  };
});
vi.mock('@/lib/permissions/workspace', () => ({ resolveWorkspaceId: async () => sess.cur.workspaceId, requireCanWrite: () => undefined }));

import { prisma } from '@/lib/db/client';
import { istDayStart, istYmd } from '@/lib/dates/istRange';
import { loadDrill, type DrillQuery } from '@/lib/analytics/drill';
import { blastOpenTotals } from '@/lib/recruiterSend/openStats';

const stamp = Date.now();
const DOMAIN = `qa-${stamp}.test`;
const day = 86_400_000;
const ids: Record<string, string> = {};
const J = async (res: Response) => ({ status: res.status, body: (await res.json()) as any });
const asSession = (user: { id: string; role: string; orgUnitId: string | null; workspaceId: string | null }) => {
  sess.cur = { userId: user.id, organizationId: ids.org, orgUnitId: user.orgUnitId, workspaceId: user.workspaceId, homeWorkspaceId: user.workspaceId, role: user.role, status: 'ACTIVE', email: `${user.id}@${DOMAIN}`, name: user.id, viewingAs: undefined };
};
const query = (over: Partial<DrillQuery>): DrillQuery => ({
  kind: 'x', scope: { workspaceId: ids.wsA! }, organizationId: ids.org!, isSuperAdmin: false, isAdmin: true, page: 1, skip: 0, take: 25, withBody: false, params: new URLSearchParams(), ...over,
});
const one = async <T>(q: Prisma.Sql): Promise<T> => (await prisma.$queryRaw<T[]>(q))[0]!;

beforeAll(async () => {
  if (!/127\.0\.0\.1:5511\//.test(process.env.DATABASE_URL ?? '')) throw new Error('Scratch database only (127.0.0.1:5511): refusing to run.');
  const org = await prisma.organization.create({ data: { name: `QA ${stamp}`, allowedDomain: DOMAIN } });
  ids.org = org.id;
  const unitA = await prisma.orgUnit.create({ data: { organizationId: org.id, name: 'Masai QA' } });
  const unitB = await prisma.orgUnit.create({ data: { organizationId: org.id, name: 'Neev QA' } });
  ids.unitA = unitA.id; ids.unitB = unitB.id;
  const mkUser = (tag: string, role: 'SUPER_ADMIN' | 'ADMIN' | 'OPERATOR', unit: string) =>
    prisma.user.create({ data: { organizationId: org.id, orgUnitId: unit, googleId: `qa-${tag}-${stamp}`, email: `${tag}+${stamp}@${DOMAIN}`, name: `QA ${tag}`, role } });
  const sa = await mkUser('super', 'SUPER_ADMIN', unitA.id);
  const adminA = await mkUser('adminA', 'ADMIN', unitA.id);
  const opA = await mkUser('opA', 'OPERATOR', unitA.id);
  const opB = await mkUser('opB', 'OPERATOR', unitB.id);
  const outsider = await mkUser('outsider', 'OPERATOR', unitB.id);
  Object.assign(ids, { sa: sa.id, adminA: adminA.id, opA: opA.id, opB: opB.id, outsider: outsider.id });
  const wsA = await prisma.workspace.create({ data: { organizationId: org.id, orgUnitId: unitA.id, ownerId: adminA.id, name: `QA wsA ${stamp}` } });
  const wsB = await prisma.workspace.create({ data: { organizationId: org.id, orgUnitId: unitB.id, ownerId: opB.id, name: `QA wsB ${stamp}` } });
  ids.wsA = wsA.id; ids.wsB = wsB.id;
  for (const u of [sa, adminA, opA]) await prisma.workspaceMember.create({ data: { workspaceId: wsA.id, userId: u.id, role: u.role } });
  await prisma.workspaceMember.create({ data: { workspaceId: wsB.id, userId: opB.id, role: 'OPERATOR' } });
});

afterAll(async () => {
  await prisma.$disconnect();
});

// ─────────────────────────────────────────────────────────────────────────────────────────────────
describe('ADM-05 / ADM-06: signing analytics tile = list = SQL', () => {
  const NOW = Date.now();
  const mk = (n: string, status: string, o: { sent?: number; viewed?: number; signed?: number; expires?: number; voided?: boolean }) =>
    prisma.signingRequest.create({
      data: {
        workspaceId: ids.wsA!, title: `Doc ${n}`, content: '<p/>', recipientName: n, recipientEmail: `${n}@${DOMAIN}`, status: status as any, sentById: ids.adminA!,
        sentAt: o.sent === undefined ? null : new Date(NOW - o.sent), viewedAt: o.viewed === undefined ? null : new Date(NOW - o.viewed),
        signedAt: o.signed === undefined ? null : new Date(NOW - o.signed), expiresAt: o.expires === undefined ? null : new Date(NOW + o.expires), voidedAt: o.voided ? new Date(NOW - day) : null,
      },
    });
  beforeAll(async () => {
    // Sent 10 days ago; viewed 10 min later; signed 30 min after sending: 0.5 h
    await mk('s1', 'SIGNED', { sent: 10 * day, viewed: 10 * day - 600_000, signed: 10 * day - 1_800_000, expires: -2 * day });
    // Signed 26 h after sending
    await mk('s2', 'SIGNED', { sent: 6 * day, viewed: 6 * day - 3_600_000, signed: 6 * day - 26 * 3_600_000, expires: -1 * day });
    // Opened, not signed yet (the old tile counted exactly these: status VIEWED)
    await mk('s3', 'VIEWED', { sent: 3 * day, viewed: 3 * day - 7_200_000, expires: 5 * day });
    // Never opened
    await mk('s4', 'SENT', { sent: 2 * day, expires: 5 * day });
    // Opened, then expired
    await mk('s5', 'EXPIRED', { sent: 9 * day, viewed: 9 * day - 3_600_000, expires: -2 * day });
    // Voided before the signer opened it
    await mk('s6', 'VOIDED', { sent: 4 * day, voided: true });
    // Draft: not sent
    await mk('s7', 'DRAFT', {});
    // Sent just after 00:00 IST today: must land in today's India day, not yesterday's UTC day
    await prisma.signingRequest.create({ data: { workspaceId: ids.wsA!, title: 'Doc s8', content: '<p/>', recipientName: 's8', recipientEmail: `s8@${DOMAIN}`, status: 'SENT', sentById: ids.adminA!, sentAt: new Date(istDayStart(istYmd()).getTime() + 30 * 60_000) } });
  });

  it('tiles equal an independent SQL count', async () => {
    asSession({ id: ids.adminA!, role: 'ADMIN', orgUnitId: ids.unitA!, workspaceId: ids.wsA! });
    const { GET } = await import('@/app/api/e-sign/analytics/route');
    const { status, body } = await J(await GET(new Request('http://x/api/e-sign/analytics'), {} as never));
    expect(status).toBe(200);
    const sql = await one<{ sent: number; viewed: number; signed: number; expired: number; voided: number; median_ms: number }>(Prisma.sql`
      SELECT count(*) FILTER (WHERE status <> 'DRAFT')::int AS sent,
             count(*) FILTER (WHERE status <> 'DRAFT' AND "viewedAt" IS NOT NULL)::int AS viewed,
             count(*) FILTER (WHERE status = 'SIGNED')::int AS signed,
             count(*) FILTER (WHERE status = 'EXPIRED')::int AS expired,
             count(*) FILTER (WHERE status = 'VOIDED')::int AS voided,
             (percentile_cont(0.5) WITHIN GROUP (ORDER BY extract(epoch FROM ("signedAt" - "sentAt")) * 1000) FILTER (WHERE status = 'SIGNED' AND "signedAt" >= "sentAt"))::float AS median_ms
      FROM "SigningRequest" WHERE "workspaceId" = ${ids.wsA}`);
    expect(body.totals).toMatchObject({ sent: sql.sent, viewed: sql.viewed, signed: sql.signed, expired: sql.expired, voided: sql.voided });
    expect(body.totals.eligible).toBe(sql.sent - sql.voided);
    expect(body.signRate).toBe(Math.round((sql.signed / (sql.sent - sql.voided)) * 100));
    expect(Math.abs(body.medianTimeToSignMs - sql.median_ms)).toBeLessThan(2);
    // The numbers we planted: 7 sent (8 with s8; draft excluded), 4 viewed (s1,s2,s3,s5), 2 signed, median of 0.5 h and 26 h.
    expect(sql).toMatchObject({ sent: 7, viewed: 4, signed: 2, expired: 1, voided: 1 });
    expect(body.medianTimeToSignMs).toBeCloseTo(13.25 * 3_600_000, -3);
    expect(body.definitionChangedOn).toBeTruthy();
  });

  it('the Viewed tile and the list behind it are the same rows', async () => {
    const drill = await loadDrill(query({ kind: 'signing', view: 'viewed' }));
    const sql = await one<{ n: number }>(Prisma.sql`SELECT count(*)::int n FROM "SigningRequest" WHERE "workspaceId" = ${ids.wsA} AND status <> 'DRAFT' AND "viewedAt" IS NOT NULL`);
    expect(drill.total).toBe(sql.n);
    expect(drill.total).toBe(4);
  });

  it('the trend counts India days, includes today, and matches SQL day by day', async () => {
    const { GET } = await import('@/app/api/e-sign/analytics/route');
    const { body } = await J(await GET(new Request('http://x/api/e-sign/analytics'), {} as never));
    expect(body.trend).toHaveLength(30);
    expect(body.trendTo).toBe(istYmd());
    const rows = await prisma.$queryRaw<{ d: string; n: number }[]>(Prisma.sql`
      SELECT to_char(("sentAt" + interval '5 hours 30 minutes')::date, 'YYYY-MM-DD') d, count(*)::int n FROM "SigningRequest"
      WHERE "workspaceId" = ${ids.wsA} AND "sentAt" IS NOT NULL GROUP BY 1`);
    const byDay = new Map(rows.map((r) => [r.d, r.n]));
    for (const t of body.trend as { day: string; sent: number }[]) expect(t.sent).toBe(byDay.get(t.day) ?? 0);
    expect((body.trend as { day: string; sent: number }[]).find((t) => t.day === istYmd())!.sent).toBeGreaterThanOrEqual(1); // s8, sent 00:30 IST
  });
});

describe('ADM-04: a signed document is never turned into Expired', () => {
  it('opening an expired link leaves SIGNED alone and expires only unsigned requests', async () => {
    const mk = (n: string, status: 'SIGNED' | 'SENT' | 'VIEWED') =>
      prisma.signingRequest.create({ data: { workspaceId: ids.wsA!, title: `Exp ${n}`, content: '<p/>', recipientName: n, recipientEmail: `${n}@${DOMAIN}`, status, sentById: ids.adminA!, sentAt: new Date(Date.now() - 20 * day), signedAt: status === 'SIGNED' ? new Date(Date.now() - 19 * day) : null, expiresAt: new Date(Date.now() - day) } });
    const signed = await mk('e-signed', 'SIGNED');
    const sent = await mk('e-sent', 'SENT');
    const viewed = await mk('e-viewed', 'VIEWED');
    const { GET } = await import('@/app/api/sign/[token]/route');
    const call = (token: string) => GET(new Request(`http://x/api/sign/${token}`), { params: { token } } as never);
    expect((await call(sent.token)).status).toBe(410);
    expect((await call(viewed.token)).status).toBe(410);
    await call(signed.token);
    const status = async (id: string) => (await prisma.signingRequest.findUniqueOrThrow({ where: { id }, select: { status: true } })).status;
    expect(await status(signed.id)).toBe('SIGNED');
    expect(await status(sent.id)).toBe('EXPIRED');
    expect(await status(viewed.id)).toBe('EXPIRED');
    // P0-ADM-04 oracle: no row is EXPIRED while holding a signature
    const bad = await one<{ n: number }>(Prisma.sql`SELECT count(*)::int n FROM "SigningRequest" WHERE status <> 'SIGNED' AND "signedAt" IS NOT NULL`);
    expect(bad.n).toBe(0);
  });
});

// ─────────────────────────────────────────────────────────────────────────────────────────────────
describe('REC-01: "Recruiters who opened" tile = list = SQL', () => {
  it('counts delivered mail with a real reading, the same in the tile and behind it', async () => {
    const T = new Date(Date.now() - 3 * day);
    const at = (s: number) => new Date(T.getTime() + s * 1000);
    const blast = await prisma.recruiterBlast.create({ data: { organizationId: ids.org!, workspaceId: ids.wsA!, createdById: ids.adminA!, name: 'QA individual', mode: 'INDIVIDUAL', subject: 'Hi', html: '<p>Hi</p>', plainText: 'Hi', body: 'Hi', status: 'COMPLETED' } });
    const grp = (seq: number, openCount: number, first: number | null, last: number | null) =>
      prisma.recruiterBlastGroup.create({ data: { blastId: blast.id, seq, recipientCount: 1, status: 'SENT', sentAt: T, fromEmail: `box${seq}@${DOMAIN}`, openCount, firstOpenedAt: first === null ? null : at(first), lastOpenedAt: last === null ? null : at(last) } });
    const rec = (email: string, status: string, group: { id: string }, openCount: number, openedAfter: number | null) =>
      prisma.recruiterBlastRecipient.create({ data: { blastId: blast.id, email, status, groupId: group.id, sentAt: T, openCount, openedAt: openedAfter === null ? null : at(openedAfter) } });
    await rec(`reader1@${DOMAIN}`, 'SENT', await grp(1, 2, 780, 1380), 2, 780); // a real reader, first hit 13 min after sending
    await rec(`bounced@${DOMAIN}`, 'BOUNCED', await grp(2, 4, 8, 2000), 4, 8); // bounced: a scanner looked at it
    await rec(`scanner@${DOMAIN}`, 'SENT', await grp(3, 3, 8, 20), 3, 8); // only hits inside 60 s of sending: a scanner
    await rec(`quiet@${DOMAIN}`, 'SENT', await grp(4, 0, null, null), 0, null);
    await rec(`reader2@${DOMAIN}`, 'SENT', await grp(5, 1, 18000, 18000), 1, 18000); // a real reader, 5 h later

    const tile = await blastOpenTotals({ id: blast.id, mode: 'INDIVIDUAL' });
    const drill = await loadDrill(query({ kind: 'recruiter-recipients', blastId: blast.id, view: 'opened' }));
    const sql = await one<{ counted: number; raw: number }>(Prisma.sql`
      SELECT count(*) FILTER (WHERE r.status = 'SENT' AND r."openCount" > 0 AND NOT (g."lastOpenedAt" < g."sentAt" + interval '60 seconds'))::int AS counted,
             count(*) FILTER (WHERE r."openCount" > 0)::int AS raw
      FROM "RecruiterBlastRecipient" r JOIN "RecruiterBlastGroup" g ON g.id = r."groupId" WHERE r."blastId" = ${blast.id}`);
    expect(tile.openedRecruiters).toBe(2);
    expect(drill.total).toBe(tile.openedRecruiters);
    expect(drill.total).toBe(sql.counted);
    expect(sql.raw).toBe(4); // what the list used to show: scanners and bounced mail included
    expect(drill.rows.map((r) => r.title).sort()).toEqual([`reader1@${DOMAIN}`, `reader2@${DOMAIN}`]);
  });
});

// ─────────────────────────────────────────────────────────────────────────────────────────────────
describe('INS-07 / CAMP-11: Reports counts failed emails; remarks stay with reviewers', () => {
  it('Reports failure rate = failed-emails list = SQL, and reviewer remarks are role-gated', async () => {
    const ds = await prisma.dataset.create({ data: { organizationId: ids.org!, workspaceId: ids.wsA!, ownerId: ids.adminA!, name: 'QA list' } });
    const tpl = await prisma.template.create({ data: { organizationId: ids.org!, workspaceId: ids.wsA!, ownerId: ids.adminA!, name: 'QA tpl' } });
    const ver = await prisma.templateVersion.create({ data: { templateId: tpl.id, version: 1, subject: 'Hello', html: '<p>Hi</p>', plainText: 'Hi', variables: [], createdById: ids.adminA! } });
    const camp = await prisma.campaign.create({ data: { organizationId: ids.org!, workspaceId: ids.wsA!, name: 'QA campaign', datasetId: ds.id, templateId: tpl.id, templateVersionId: ver.id, createdById: ids.opA!, status: 'REJECTED', approvalRemarks: 'internal: sender looks risky', rejectionReason: 'Fix the subject' } });
    const batch = await prisma.batch.create({ data: { campaignId: camp.id, label: 'B1', status: 'COMPLETED', total: 11, validCount: 11, sentCount: 8, failedCount: 3 } });
    const job = async (n: number, status: 'SENT' | 'FAILED', o: { sentAgo?: number; attemptAgo?: number }) => {
      const record = await prisma.record.create({ data: { datasetId: ds.id, data: { Email: `j${n}@${DOMAIN}` } } });
      return prisma.emailJob.create({ data: { batchId: batch.id, campaignId: camp.id, recordId: record.id, templateVersionId: ver.id, status, toEmail: `j${n}@${DOMAIN}`, fromName: 'QA', fromEmail: `box@${DOMAIN}`, subject: 'Hello', html: '<p/>', sentAt: o.sentAgo === undefined ? null : new Date(Date.now() - o.sentAgo), lastAttemptAt: o.attemptAgo === undefined ? null : new Date(Date.now() - o.attemptAgo) } });
    };
    for (let i = 0; i < 8; i++) await job(i, 'SENT', { sentAgo: day, attemptAgo: day });
    await job(100, 'FAILED', { attemptAgo: day }); // failed in the window: no sentAt
    await job(101, 'FAILED', { attemptAgo: 2 * day });
    await job(102, 'FAILED', { attemptAgo: 40 * day }); // failed long before the window

    asSession({ id: ids.adminA!, role: 'ADMIN', orgUnitId: ids.unitA!, workspaceId: ids.wsA! });
    const from = istYmd(new Date(Date.now() - 7 * day)), to = istYmd();
    const { GET } = await import('@/app/api/reports/route');
    const { body } = await J(await GET(new Request(`http://x/api/reports?from=${from}&to=${to}`), {} as never));
    const lo = istDayStart(from), hi = new Date(istDayStart(to).getTime() + day);
    const sql = await one<{ sent: number; failed: number }>(Prisma.sql`
      SELECT count(*) FILTER (WHERE j.status = 'SENT' AND j."sentAt" >= ${lo} AND j."sentAt" < ${hi})::int sent,
             count(*) FILTER (WHERE j.status = 'FAILED' AND j."lastAttemptAt" >= ${lo} AND j."lastAttemptAt" < ${hi})::int failed
      FROM "EmailJob" j JOIN "Campaign" c ON c.id = j."campaignId" WHERE c."workspaceId" = ${ids.wsA}`);
    expect(sql).toEqual({ sent: 8, failed: 2 });
    // "Emails sent" is the Gmail messages of every channel since package B (the send ledger's count): the 8 campaign emails plus the
    // Recruiter Bulk Send messages sent in the window (one per message group, REC-01 above). Independent SQL of a different shape.
    const msgs = await one<{ n: number }>(Prisma.sql`
      SELECT (
        (SELECT count(*) FROM "EmailJob" j WHERE j.status = 'SENT' AND j."sentAt" >= ${lo} AND j."sentAt" < ${hi}
           AND j."campaignId" IN (SELECT id FROM "Campaign" WHERE "workspaceId" = ${ids.wsA}))
        + (SELECT count(*) FROM "RecruiterBlastGroup" g WHERE g.status = 'SENT' AND g."recipientCount" > 0 AND g."sentAt" >= ${lo} AND g."sentAt" < ${hi}
             AND g."blastId" IN (SELECT id FROM "RecruiterBlast" WHERE "workspaceId" = ${ids.wsA})
             AND EXISTS (SELECT 1 FROM "RecruiterBlastRecipient" r WHERE r."groupId" = g.id AND r.status IN ('SENT', 'BOUNCED')))
      )::int AS n`);
    expect(body.campaigns.emailsSent).toBe(msgs.n);
    expect(msgs.n).toBeGreaterThanOrEqual(sql.sent);
    expect(body.campaigns.emailsFailed).toBe(sql.failed);
    expect(body.campaigns.failureRate).toBe(Math.round((sql.failed / (sql.sent + sql.failed)) * 100)); // 20
    const list = await loadDrill(query({ kind: 'emails-failed', since: from, until: to }));
    expect(list.total).toBe(sql.failed);

    // CAMP-11: an operator's JSON has no reviewer remarks, an admin's does; both keep the rejection reason.
    const campaignsJson = async () => (await J(await (await import('@/app/api/campaigns/route')).GET(new Request('http://x/api/campaigns'), {} as never))).body.campaigns.find((c: any) => c.id === camp.id);
    asSession({ id: ids.opA!, role: 'OPERATOR', orgUnitId: ids.unitA!, workspaceId: ids.wsA! });
    const asOperator = await campaignsJson();
    expect('approvalRemarks' in asOperator).toBe(false);
    expect(asOperator.rejectionReason).toBe('Fix the subject');
    const detail = await J(await (await import('@/app/api/campaigns/[id]/route')).GET(new Request('http://x'), { params: { id: camp.id } } as never));
    expect(detail.body.campaign.approvalRemarks).toBeUndefined();
    asSession({ id: ids.adminA!, role: 'ADMIN', orgUnitId: ids.unitA!, workspaceId: ids.wsA! });
    expect((await campaignsJson()).approvalRemarks).toBe('internal: sender looks risky');
  });
});

// ─────────────────────────────────────────────────────────────────────────────────────────────────
describe('ADM-13: the assignee picker is scoped to the caller\'s team', () => {
  it('lists the same people as an SQL count of the team', async () => {
    const { GET } = await import('@/app/api/members/route');
    const members = async () => (await J(await GET(new Request('http://x/api/members'), {} as never))).body.members as { id: string }[];
    asSession({ id: ids.opB!, role: 'OPERATOR', orgUnitId: ids.unitB!, workspaceId: ids.wsB! });
    const teamB = await members();
    const sqlB = await one<{ n: number }>(Prisma.sql`SELECT count(*)::int n FROM "User" WHERE "organizationId" = ${ids.org} AND status = 'ACTIVE' AND "orgUnitId" = ${ids.unitB}`);
    expect(teamB.length).toBe(sqlB.n);
    expect(teamB.map((m) => m.id).sort()).toEqual([ids.opB, ids.outsider].sort());
    asSession({ id: ids.sa!, role: 'SUPER_ADMIN', orgUnitId: ids.unitA!, workspaceId: ids.wsA! });
    const all = await members();
    const sqlAll = await one<{ n: number }>(Prisma.sql`SELECT count(*)::int n FROM "User" WHERE "organizationId" = ${ids.org} AND status = 'ACTIVE'`);
    expect(all.length).toBe(sqlAll.n);
  });
});

// ─────────────────────────────────────────────────────────────────────────────────────────────────
describe('ADM-14 / ADM-15 / ADM-16: the audit trail', () => {
  it('adding and removing suppressions are logged; a bounce is removed org-wide and says so', async () => {
    asSession({ id: ids.adminA!, role: 'ADMIN', orgUnitId: ids.unitA!, workspaceId: ids.wsA! });
    const { POST, DELETE } = await import('@/app/api/suppressions/route');
    const added = await J(await POST(new Request('http://x/api/suppressions', { method: 'POST', body: JSON.stringify({ email: `Opt-Out@${DOMAIN}`, reason: 'UNSUBSCRIBED' }) }), {} as never));
    expect(added.status).toBe(201);
    const bounce = await J(await POST(new Request('http://x/api/suppressions', { method: 'POST', body: JSON.stringify({ email: `gone@${DOMAIN}`, reason: 'BOUNCED' }) }), {} as never));
    await DELETE(new Request(`http://x/api/suppressions?id=${added.body.id}`, { method: 'DELETE' }), {} as never);
    await DELETE(new Request(`http://x/api/suppressions?id=${bounce.body.id}`, { method: 'DELETE' }), {} as never);
    const rows = await prisma.auditLog.findMany({ where: { organizationId: ids.org!, action: { in: ['SUPPRESSION_ADD', 'SUPPRESSION_REMOVE'] } }, orderBy: { createdAt: 'asc' } });
    expect(rows.map((r) => r.action)).toEqual(['SUPPRESSION_ADD', 'SUPPRESSION_ADD', 'SUPPRESSION_REMOVE', 'SUPPRESSION_REMOVE']);
    expect(rows.every((r) => r.actorId === ids.adminA)).toBe(true);
    expect((rows[3]!.metadata as any).orgWide).toBe(true);
    expect((rows[2]!.metadata as any).email).toBe(`opt-out@${DOMAIN}`);
    expect(await prisma.emailSuppression.count({ where: { email: { endsWith: DOMAIN } } })).toBe(0);
  });

  it('actor + workspace both apply, and the To day counts in full in India time', async () => {
    const mk = (actorId: string | null, createdAt: string, action = 'QA_FILTER') => prisma.auditLog.create({ data: { organizationId: ids.org!, actorId, action, createdAt: new Date(createdAt) } });
    // wsA members: sa, adminA, opA. opB and outsider are not.
    await mk(ids.opA!, '2026-12-01T17:00:00Z'); // 1 Dec 22:30 IST
    await mk(ids.opA!, '2026-12-01T19:00:00Z'); // 2 Dec 00:30 IST
    await mk(ids.adminA!, '2026-12-02T17:00:00Z'); // 2 Dec 22:30 IST
    await mk(ids.opB!, '2026-12-02T10:00:00Z'); // 2 Dec, not in wsA
    await mk(null, '2026-12-02T10:00:00Z'); // system
    asSession({ id: ids.sa!, role: 'SUPER_ADMIN', orgUnitId: ids.unitA!, workspaceId: ids.wsA! });
    const { GET } = await import('@/app/api/admin/audit-logs/route');
    const get = async (qs: string) => (await J(await GET(new Request(`http://x/api/admin/audit-logs?action=QA_FILTER&${qs}`), {} as never))).body;

    const both = await get(`actorId=${ids.opA}&workspaceId=${ids.wsA}`);
    expect(both.total).toBe(2); // only opA's rows, not all of wsA's 3
    expect(both.logs.every((l: any) => l.actor?.email.startsWith('opA'))).toBe(true);
    expect((await get(`actorId=${ids.opB}&workspaceId=${ids.wsA}`)).total).toBe(0); // opB is not in wsA

    const day2 = await get('from=2026-12-02&to=2026-12-02');
    const sql = await one<{ n: number }>(Prisma.sql`SELECT count(*)::int n FROM "AuditLog" WHERE "organizationId" = ${ids.org} AND action = 'QA_FILTER' AND ("createdAt" + interval '5 hours 30 minutes')::date = '2026-12-02'`);
    expect(day2.total).toBe(sql.n);
    expect(day2.total).toBe(4); // 00:30 IST row, 22:30 IST row, opB's and the system row; the 1 Dec 22:30 IST row is out
    expect(day2.meta).toBeDefined();
    expect((await get('page=1&meta=0')).meta).toBeUndefined();
  });
});
