import { afterAll, beforeAll, expect, it } from 'vitest';
import { describeDb, days, hours } from './db';
import { seedConversation, seedStandard, seedWorld, type World } from './seed';

/** The KPI row against the drills behind it: cohort tiles, and the provisional Opened and Replied tiles. */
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

  it('Opened: different people with a non-scanner open, equal to the unique-opens list, always campaigns and Quick Send', async () => {
    const ws1 = await adapter.kpiSnapshot(scopeOf('ADMIN', w.ws1), win, 'all');
    expect(ws1.opened.count).toBe(3);
    expect(ws1.opened.provisional).toBe(true);
    expect((await drill.loadDrill(dq('unique-opens', {}, { org: false }))).total).toBe(3);
    const org = await adapter.kpiSnapshot(scopeOf('SUPER_ADMIN', null), win, 'all');
    expect(org.opened.count).toBe(4);
    expect((await drill.loadDrill(dq('unique-opens', {}))).total).toBe(4);
    // A single mail channel still reports campaigns + Quick Send together; a Recruiter-only view has no mail opens.
    expect((await adapter.kpiSnapshot(scopeOf('ADMIN', w.ws1), win, 'campaign')).opened.count).toBe(3);
    expect((await adapter.kpiSnapshot(scopeOf('ADMIN', w.ws1), win, 'recruiter')).opened.count).toBe(0);
  });

  it('Replied: human replies in the window, split mail / recruiter, equal to the home-replies list', async () => {
    const all = await adapter.kpiSnapshot(scopeOf('ADMIN', w.ws1), win, 'all');
    expect(all.replied.count).toBe(3); // k1, k2 (mail) + k3 (recruiter); not the auto-reply, not 40 days ago, not the other workspace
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
