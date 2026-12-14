import { afterAll, beforeAll, expect, it } from 'vitest';
import { utcTimestamp } from '@/lib/db/utcTimestamp';
import { describeDb, days, hours } from './db';
import { seedConversation, seedStandard, seedWorld, type World } from './seed';

/** The KPI row against the drills behind it: cohort tiles, and the Opened and Replied tiles (the dictionary's, per channel). The Recruiter row's Replied is in tests/integration/recruiterReplied.test.ts. */
describeDb('Home KPI row on a scratch database', () => {
  let w: World;
  let prisma: typeof import('@/lib/db/client')['prisma'];
  let adapter: typeof import('@/lib/home/metricsAdapter');
  let drill: typeof import('@/lib/analytics/drill');
  let win: { from: Date; to: Date };
  const scopeOf = (role: 'SUPER_ADMIN' | 'ADMIN' | 'OPERATOR', workspaceId: string | null) => ({ organizationId: w.orgId, workspaceId, userId: 'u', role: role as any });
  const dq = (kind: string, params: Record<string, string>, o: { org?: boolean; admin?: boolean } = {}) =>
    ({
      kind, scope: o.org === false ? { workspaceId: w.ws1 } : { organizationId: w.orgId }, organizationId: w.orgId, isSuperAdmin: o.admin !== false, isAdmin: o.admin !== false,
      since: win.from.toISOString(), until: win.to.toISOString(), page: 1, skip: 0, take: 50, withBody: false, params: new URLSearchParams(params),
    }) as any;

  beforeAll(async () => {
    ({ prisma } = await import('@/lib/db/client'));
    adapter = await import('@/lib/home/metricsAdapter');
    drill = await import('@/lib/analytics/drill');
    w = await seedWorld(prisma);
    const s = await seedStandard(prisma, w);
    win = { from: new Date(w.now.getTime() - days(30)), to: new Date(w.now.getTime() + 1) };
    // Opens: p001 twice, p002, p003 by people; p004 only by a scanner; one more person opened a workspace-two campaign.
    const jobs = await prisma.emailJob.findMany({ where: { campaignId: s.c1.id }, orderBy: { sentAt: 'asc' }, take: 4, select: { id: true, toEmail: true } });
    const job2 = await prisma.emailJob.findFirst({ where: { campaignId: s.c2.id }, select: { id: true, toEmail: true } });
    const ev = (campaignId: string, j: { id: string; toEmail: string }, automated: boolean, at: Date) => ({ campaignId, emailJobId: j.id, email: j.toEmail, type: 'OPEN' as const, automated, userAgent: 'Mozilla/5.0 (test)', createdAt: at });
    await prisma.$transaction(async (tx) => {
      await tx.$executeRawUnsafe('SET LOCAL session_replication_role = replica');
      const at = new Date(w.now.getTime() - days(1));
      await tx.emailTrackingEvent.createMany({
        data: [ev(s.c1.id, jobs[0]!, false, at), ev(s.c1.id, jobs[0]!, false, new Date(at.getTime() + 60_000)), ev(s.c1.id, jobs[1]!, false, at), ev(s.c1.id, jobs[2]!, false, at), ev(s.c1.id, jobs[3]!, true, at), ev(s.c2.id, job2!, false, at)],
      });
    });
    // Replies: two to campaign mail, one to a Recruiter send, an auto-reply and a reply outside the window (not counted).
    await seedConversation(prisma, w, { workspaceId: w.ws1, who: 'k1', accountId: w.acc.a1, last: 'HUMAN_REPLY', at: new Date(w.now.getTime() - hours(5)) });
    await seedConversation(prisma, w, { workspaceId: w.ws1, who: 'k2', accountId: w.acc.a1, last: 'HUMAN_REPLY', at: new Date(w.now.getTime() - days(3)) });
    await seedConversation(prisma, w, { workspaceId: w.ws1, who: 'k3', accountId: w.acc.a1, last: 'HUMAN_REPLY', at: new Date(w.now.getTime() - days(2)), recruiterBlastId: s.rb1.id });
    await seedConversation(prisma, w, { workspaceId: w.ws1, who: 'k4', accountId: w.acc.a1, last: 'AUTO_REPLY', at: new Date(w.now.getTime() - days(2)) });
    await seedConversation(prisma, w, { workspaceId: w.ws1, who: 'k5', accountId: w.acc.a1, last: 'HUMAN_REPLY', at: new Date(w.now.getTime() - days(40)) });
    await seedConversation(prisma, w, { workspaceId: w.ws2, who: 'k6', accountId: w.acc.b1, last: 'HUMAN_REPLY', at: new Date(w.now.getTime() - days(2)) });
  }, 120_000);
  afterAll(async () => {
    await w?.cleanup();
    await prisma?.$disconnect();
  }, 120_000);

  it('cohort tiles equal their lists for every channel and a workspace', async () => {
    for (const channel of ['all', 'campaign', 'quick', 'recruiter'] as const) {
      const k = await adapter.kpiSnapshot(scopeOf('ADMIN', w.ws1), win, channel);
      const list = async (metric: string) => (await drill.loadDrill(dq('home-cohort', { metric, channel }, { org: false }))).total;
      expect(await list('sent'), `${channel} sent`).toBe(k.sends);
      expect(await list('people'), `${channel} people`).toBe(k.people);
      expect(await list('delivered'), `${channel} delivered`).toBe(k.delivered);
      expect(await list('bounced'), `${channel} bounced`).toBe(k.bounced);
      expect(await list('unsub'), `${channel} unsubscribed`).toBe(k.unsubscribed);
      expect(k.delivered + k.bounced).toBe(k.sends);
      expect(k.deliveredPct === null || k.deliveredPct <= 100).toBe(true);
    }
  });

  it('Opened: the dictionary\'s count (delivered emails a person opened, scanners out) equals the emails-sent list and an independent count', async () => {
    const opened = async (scope: ReturnType<typeof scopeOf>, channel: 'all' | 'campaign' | 'quick' | 'recruiter') => (await adapter.kpiSnapshot(scope, win, channel)).opened;
    const independent = async (workspaceId: string | null, channels?: string[]) => {
      const rows = await prisma.$queryRaw<{ n: bigint }[]>`
        SELECT COUNT(*) AS n FROM "EmailJob" j JOIN "Campaign" c ON c."id" = j."campaignId"
        WHERE j."status" = 'SENT' AND j."sentAt" >= ${utcTimestamp(win.from)} AND j."sentAt" < ${utcTimestamp(win.to)}
          AND c."organizationId" = ${w.orgId} AND (${workspaceId}::text IS NULL OR c."workspaceId" = ${workspaceId})
          AND (${channels ?? null}::text[] IS NULL OR (CASE WHEN c."description" = ANY(ARRAY['Quick Send', 'QUICK_SEND_SEND_ON_APPROVAL']) THEN 'QUICK_SEND' ELSE 'CAMPAIGN' END) = ANY(${channels ?? []}::text[]))
          AND NOT EXISTS (SELECT 1 FROM "EmailSuppression" s WHERE s."workspaceId" IN (SELECT wo."id" FROM "Workspace" wo WHERE wo."organizationId" = c."organizationId") AND s."reason" = 'BOUNCED' AND lower(s."email") = lower(j."toEmail") AND s."createdAt" >= j."sentAt")
          AND EXISTS (SELECT 1 FROM "EmailTrackingEvent" e WHERE e."emailJobId" = j."id" AND e."type" = 'OPEN' AND e."automated" = false AND e."createdAt" >= j."sentAt" + interval '60 seconds')`;
      return Number(rows[0]?.n ?? 0);
    };
    const ws1 = await opened(scopeOf('ADMIN', w.ws1), 'all');
    expect(ws1.count).toBe(await independent(w.ws1));
    expect((await drill.loadDrill(dq('emails-sent', { outcome: 'opened' }, { org: false }))).total).toBe(ws1.count);
    const org = await opened(scopeOf('SUPER_ADMIN', null), 'all');
    expect(org.count).toBe(await independent(null));
    expect((await drill.loadDrill(dq('emails-sent', { outcome: 'opened' }))).total).toBe(org.count);
    expect(org.count).toBeGreaterThanOrEqual(ws1.count);
    // One mail channel opens only that channel's emails, in the tile and in its list; a Recruiter-only view has no mail opens.
    for (const [channel, key] of [['campaign', 'CAMPAIGN'], ['quick', 'QUICK_SEND']] as const) {
      const one = await opened(scopeOf('ADMIN', w.ws1), channel);
      expect(one.count, channel).toBe(await independent(w.ws1, [key]));
      expect((await drill.loadDrill(dq('emails-sent', { outcome: 'opened', channel: key }, { org: false }))).total, channel).toBe(one.count);
    }
    expect((await opened(scopeOf('ADMIN', w.ws1), 'recruiter')).count).toBe(0);
    // a rate is never above 100% and divides by delivered
    expect(ws1.pct === null || ws1.pct <= 100).toBe(true);
  });

  it('Replied: human replies in the window, split mail / recruiter, equal to the home-replies list', async () => {
    const all = await adapter.kpiSnapshot(scopeOf('ADMIN', w.ws1), win, 'all');
    expect(all.replied.count).toBe(3); // k1, k2 (mail) + k3 (recruiter); not the auto-reply, not 40 days ago, not the other workspace
    // the same function the Dashboard's "Replies received" tile calls
    const dash = await (await import('@/lib/metrics/replies')).repliesByChannel({ workspaceId: w.ws1 }, win, { includeRecruiter: true });
    expect(dash.received.total).toBe(all.replied.count);
    const mail = await adapter.kpiSnapshot(scopeOf('ADMIN', w.ws1), win, 'campaign');
    expect(mail.replied.count).toBe(2);
    expect(mail.replied.basis).toMatch(/cannot be told apart/);
    const rec = await adapter.kpiSnapshot(scopeOf('ADMIN', w.ws1), win, 'recruiter');
    expect(rec.replied.count).toBe(1);
    for (const [channel, n] of [['all', 3], ['campaign', 2], ['quick', 2], ['recruiter', 1]] as const) {
      expect((await drill.loadDrill(dq('home-replies', { channel }, { org: false }))).total, channel).toBe(n);
    }
    expect((await adapter.kpiSnapshot(scopeOf('SUPER_ADMIN', null), win, 'all')).replied.count).toBe(4);
    expect((await drill.loadDrill(dq('home-replies', { channel: 'all' }))).total).toBe(4);
  });

  it('an operator\'s Replied and list leave Recruiter replies out', async () => {
    const op = await adapter.kpiSnapshot(scopeOf('OPERATOR', w.ws1), win, 'all');
    expect(op.replied.count).toBe(2);
    expect((await drill.loadDrill(dq('home-replies', { channel: 'all' }, { org: false, admin: false }))).total).toBe(2);
    await expect(drill.loadDrill(dq('home-replies', { channel: 'recruiter' }, { org: false, admin: false }))).rejects.toMatchObject({ status: 403 });
  });

  it('the previous period gives the comparison: same definition, earlier days', async () => {
    const prev = { from: new Date(win.from.getTime() - days(30)), to: win.from };
    const pair = await adapter.kpiPair(scopeOf('SUPER_ADMIN', null), win, prev, 'all');
    expect(pair.previous?.sends).toBe(5); // the five sends of 45 days ago
    expect(pair.previous?.bounced).toBe(1);
    expect((await adapter.kpiPair(scopeOf('SUPER_ADMIN', null), win, null, 'all')).previous).toBeNull();
  });
});
