import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { hasScratch, resetAll, scratchPrisma } from './scratchDb';
import { seedBlast, seedConversation, seedWorld, type World } from '../metrics/seed';

/**
 * "Recruiters who replied" is ONE number (owner decision, 14 Dec 2026: "per recruiter"): a delivered recruiter whose own address wrote back
 * (RecruiterBlastRecipient.repliedAt), one per recruiter per send, over the Gmail messages SENT in the window. The Recruiter pages
 * (tile and drill), the windowed dictionary, the Outreach report (funnel and drill) and Home's Recruiter row must give the same count for
 * the same send, and it must equal an independent SQL of a different shape.
 *
 * The send: r1..r5 and r7 delivered; r1 and r2 wrote back from their own addresses (counted); r6 bounced although it also has a reply
 * on record (not a delivered recruiter: not counted); a colleague answered from another address in a conversation of the send (not
 * counted here, it is in the Inbox); r8 was skipped. A second send in the other workspace has one replied recruiter, for the scope check.
 */
describe.skipIf(!hasScratch)('Recruiters who replied: the same send gives the same number on every page (scratch database)', () => {
  let prisma: Awaited<ReturnType<typeof scratchPrisma>>;
  let w: World;
  let X = '';
  let Y = '';
  const now = new Date();
  const DAY = 86_400_000;
  const sentAt = new Date(now.getTime() - 2 * DAY);
  const win = { from: new Date(now.getTime() - 30 * DAY), to: new Date(now.getTime() + 60_000) };
  let rec: typeof import('@/lib/metrics/recruiter');
  let defs: typeof import('@/lib/outreach/definitions');
  let adapter: typeof import('@/lib/home/metricsAdapter');
  let rows: typeof import('@/lib/home/recruiterRows');
  let drill: typeof import('@/lib/analytics/drill');

  const q = (kind: string, scope: object, params: Record<string, string>, over: Record<string, unknown> = {}) =>
    ({ kind, scope, organizationId: w.orgId, isSuperAdmin: true, isAdmin: true, since: win.from.toISOString(), until: win.to.toISOString(), page: 1, skip: 0, take: 100, withBody: false, params: new URLSearchParams(params), ...over }) as import('@/lib/analytics/drill').DrillQuery;
  const home = (workspaceId: string | null) => ({ organizationId: w.orgId, workspaceId, userId: 'u', role: 'ADMIN' as const });

  beforeAll(async () => {
    prisma = await scratchPrisma();
    await resetAll(prisma);
    rec = await import('@/lib/metrics/recruiter');
    defs = await import('@/lib/outreach/definitions');
    adapter = await import('@/lib/home/metricsAdapter');
    rows = await import('@/lib/home/recruiterRows');
    drill = await import('@/lib/analytics/drill');
    w = await seedWorld(prisma);
    const rc = (n: string, status: 'SENT' | 'BOUNCED' | 'SKIPPED', repliedAt?: Date) => ({ email: `${n}@co.example.com`, status, ...(repliedAt ? { repliedAt } : {}) });
    const back = new Date(sentAt.getTime() + 3_600_000);
    X = await seedBlast(prisma, w, {
      key: 'x', mode: 'INDIVIDUAL', startedAt: new Date(sentAt.getTime() - 60_000),
      recipients: [rc('r1', 'SENT', back), rc('r2', 'SENT', back), rc('r3', 'SENT'), rc('r4', 'SENT'), rc('r5', 'SENT'), rc('r6', 'BOUNCED', back), rc('r7', 'SENT'), rc('r8', 'SKIPPED')],
      groups: [{ seq: 1, status: 'SENT', recipientCount: 7, sentAt }],
    });
    Y = await seedBlast(prisma, w, {
      key: 'y', mode: 'INDIVIDUAL', workspaceId: w.ws2, createdById: w.otherUserId, startedAt: new Date(sentAt.getTime() - 60_000),
      recipients: [rc('y1', 'SENT', back), rc('y2', 'SENT')],
      groups: [{ seq: 1, status: 'SENT', recipientCount: 2, sentAt }],
    });
    // a colleague answers from another address: a human reply conversation of the send, and nothing on any recruiter row
    await seedConversation(prisma, w, { key: 'alias', status: 'OPEN', kind: 'human', blastId: X, at: back, gmailThreadId: 'thr_alias#colleague@co.example.com' });
  }, 120_000);

  afterAll(async () => {
    await w?.cleanup();
    await prisma?.$disconnect();
  });

  it('one send: Recruiter page tile = its drill = Outreach funnel = its drill = Home tile = its drill = independent SQL (2)', async () => {
    const orgScope = { organizationId: w.orgId };
    const wsScope = { workspaceId: w.ws };

    // Recruiter page (the send's own numbers)
    const counts = (await rec.recruiterCountsByBlast([X])).get(X)!;
    expect(counts.replied).toBe(2);
    expect(counts.replyRate.rate).toBeCloseTo(2 / 6, 10); // ÷ delivered (r1..r5, r7)
    expect((await drill.loadDrill(q('recruiter-recipients', wsScope, { blastId: X, view: 'replied' }, { blastId: X, view: 'replied' }))).total).toBe(2);

    // the windowed dictionary
    expect((await rec.recruiterEngagement(wsScope, win)).replied).toBe(2);

    // Outreach report: the funnel and the list behind its Replied (Recruiter channel)
    const funnel = await defs.outreachFunnel({ organizationId: w.orgId, workspaceId: w.ws }, win);
    expect(funnel.RECRUITER).toMatchObject({ sent: 7, delivered: 6, bounced: 1, replied: 2 });
    expect((await drill.loadDrill(q('outreach', { workspaceId: w.ws }, { outcome: 'replied', channel: 'RECRUITER' }))).total).toBe(2);

    // Home's Recruiter row
    expect((await adapter.recruiterKpis(home(w.ws), win))!.replied).toBe(2);
    expect(await rows.repliedCount(home(w.ws), win)).toBe(2);
    const homeList = await drill.loadDrill(q('home-recruiter', wsScope, { metric: 'replied', asOf: now.toISOString() }));
    expect(homeList.total).toBe(2);
    expect(homeList.rows.map((r) => r.title).sort()).toEqual(['r1@co.example.com', 'r2@co.example.com']);

    // independent SQL, a different shape (no group or blast join, one send)
    const [sql] = await prisma.$queryRaw<{ n: number }[]>`SELECT count(*)::int AS n FROM "RecruiterBlastRecipient" WHERE "blastId" = ${X} AND "status" = 'SENT' AND "repliedAt" IS NOT NULL`;
    expect(sql!.n).toBe(2);
    expect(orgScope.organizationId).toBe(w.orgId);
  });

  it('the whole organisation counts both workspaces the same way on every page (3), and a workspace only its own', async () => {
    const org = { organizationId: w.orgId };
    expect((await rec.recruiterEngagement(org, win)).replied).toBe(3);
    expect((await defs.outreachFunnel(org, win)).RECRUITER.replied).toBe(3);
    expect(await rows.repliedCount(home(null), win)).toBe(3);
    expect((await drill.loadDrill(q('outreach', org, { outcome: 'replied', channel: 'RECRUITER' }))).total).toBe(3);
    expect((await drill.loadDrill(q('home-recruiter', org, { metric: 'replied', asOf: now.toISOString() }))).total).toBe(3);
    const [sql] = await prisma.$queryRaw<{ n: number }[]>`
      SELECT count(*)::int AS n FROM "RecruiterBlastRecipient" r JOIN "RecruiterBlast" b ON b."id" = r."blastId"
      WHERE b."organizationId" = ${w.orgId} AND r."status" = 'SENT' AND r."repliedAt" IS NOT NULL`;
    expect(sql!.n).toBe(3);
    expect((await rec.recruiterCountsByBlast([Y])).get(Y)!.replied).toBe(1);
  });

  it('a reply from another address does not count (it is in the Inbox and in "Replies received"), and a bounced recruiter with a reply on record does not count', async () => {
    const inbox = await prisma.conversationMessage.count({ where: { direction: 'INBOUND', classification: 'HUMAN_REPLY', conversation: { organizationId: w.orgId, recruiterBlastId: X } } });
    expect(inbox).toBe(1); // the colleague's reply is a message the Inbox and "Replies received" still count
    const bouncedWithReply = await prisma.recruiterBlastRecipient.count({ where: { blastId: X, status: 'BOUNCED', repliedAt: { not: null } } });
    expect(bouncedWithReply).toBe(1);
    expect((await rec.recruiterCountsByBlast([X])).get(X)!.replied).toBe(2); // neither is in it
  });

  it('the SQL and the Prisma form of the one definition agree on every row of the send', async () => {
    const viaWhere = await prisma.recruiterBlastRecipient.findMany({ where: { blastId: X, ...rec.recruiterRepliedWhere }, select: { email: true } });
    const viaSql = await prisma.$queryRaw<{ email: string }[]>`
      SELECT r."email" FROM "RecruiterBlastRecipient" r WHERE r."blastId" = ${X} AND ${rec.recruiterRepliedSql()}`;
    expect(viaWhere.map((r) => r.email).sort()).toEqual(viaSql.map((r) => r.email).sort());
  });
});
