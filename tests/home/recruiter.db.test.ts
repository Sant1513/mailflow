import { afterAll, beforeAll, expect, it } from 'vitest';
import { describeDb, days } from './db';
import { seedRecruiterEngagement, seedStandard, seedWorld, type World } from './seed';

/** The Recruiter KPI row: each tile equals the list behind it (kind home-recruiter) and the rows the seed made. */
describeDb('Home Recruiter KPIs on a scratch database', () => {
  let w: World;
  let prisma: typeof import('@/lib/db/client')['prisma'];
  let adapter: typeof import('@/lib/home/metricsAdapter');
  let drill: typeof import('@/lib/analytics/drill');
  let win: { from: Date; to: Date };
  const scopeOf = (role: 'SUPER_ADMIN' | 'ADMIN' | 'OPERATOR', workspaceId: string | null) => ({ organizationId: w.orgId, workspaceId, userId: 'u', role: role as any });
  const query = (metric: string, o: { org?: boolean; admin?: boolean; q?: string; take?: number; page?: number } = {}) => {
    const take = o.take ?? 25;
    const page = o.page ?? 1;
    return {
      kind: 'home-recruiter', scope: o.org === false ? { workspaceId: w.ws1 } : { organizationId: w.orgId }, organizationId: w.orgId, isSuperAdmin: o.admin !== false, isAdmin: o.admin !== false,
      since: win.from.toISOString(), until: win.to.toISOString(), page, skip: (page - 1) * take, take, withBody: false, q: o.q,
      params: new URLSearchParams({ metric, asOf: w.now.toISOString() }),
    } as any;
  };

  beforeAll(async () => {
    ({ prisma } = await import('@/lib/db/client'));
    adapter = await import('@/lib/home/metricsAdapter');
    drill = await import('@/lib/analytics/drill');
    w = await seedWorld(prisma);
    const s = await seedStandard(prisma, w);
    await seedRecruiterEngagement(prisma, w, s.rb1);
    win = { from: new Date(w.now.getTime() - days(30)), to: new Date(w.now.getTime() + 1) };
  }, 120_000);
  afterAll(async () => {
    await w?.cleanup();
    await prisma?.$disconnect();
  }, 120_000);

  it('workspace one: replied, opened and due-a-follow-up equal what was seeded', async () => {
    const k = (await adapter.recruiterKpis(scopeOf('ADMIN', w.ws1), win, w.now))!;
    expect(k.replied).toBe(3 + 2); // rec005-007 and f001-002
    expect(k.openedRecruiters).toBe(5); // rec008-012; the scanner hit and the bounced one do not count
    expect(k.individualDelivered).toBe(16 + 10); // delivered individual copies of RB1
    expect(k.followUpCandidates).toBe(8); // RB3's eight silent recruiters; RB4 was followed up, RB1 is under 3 days old
    expect(k.sends).toBe(20 + 10 + 10 + 4);
    expect(k.bounced).toBe(4);
  });

  it('each tile equals the total of its list, and the list names the right people', async () => {
    const k = (await adapter.recruiterKpis(scopeOf('ADMIN', w.ws1), win, w.now))!;
    const replied = await drill.loadDrill(query('replied', { org: false }));
    const opened = await drill.loadDrill(query('opened', { org: false }));
    const followup = await drill.loadDrill(query('followup', { org: false }));
    expect(replied.total).toBe(k.replied);
    expect(opened.total).toBe(k.openedRecruiters);
    expect(followup.total).toBe(k.followUpCandidates);
    expect(replied.rows.map((r) => r.title).sort()).toEqual(['f001', 'f002', 'rec005', 'rec006', 'rec007'].map((x) => `${x}@recipients.example.com`).sort());
    expect(opened.rows.map((r) => r.title).sort()).toEqual(['rec008', 'rec009', 'rec010', 'rec011', 'rec012'].map((x) => `${x}@recipients.example.com`).sort());
    expect(followup.rows.every((r) => /^f\d{3}@/.test(r.title))).toBe(true);
    expect(followup.rows.map((r) => r.title)).not.toContain('f001@recipients.example.com');
  });

  it('the organisation view adds the other workspace\'s old send to the follow-ups, and lists agree with tiles there too', async () => {
    const k = (await adapter.recruiterKpis(scopeOf('SUPER_ADMIN', null), win, w.now))!;
    expect(k.followUpCandidates).toBe(8 + 8);
    expect((await drill.loadDrill(query('followup'))).total).toBe(k.followUpCandidates);
    expect((await drill.loadDrill(query('replied'))).total).toBe(k.replied);
  });

  it('Emails opened: campaign opens and Recruiter copies are one list, and its total is the two counts added', async () => {
    const engagement = await import('@/lib/metrics/engagement');
    const jobs = await prisma.emailJob.findMany({ where: { campaign: { organizationId: w.orgId, workspaceId: w.ws1 }, status: 'SENT' }, select: { id: true, campaignId: true, toEmail: true, sentAt: true } });
    expect(jobs.length).toBeGreaterThan(3);
    // A person opened every one of them five minutes after sending; two more hits are a link scanner (kept for the record, never counted).
    await prisma.emailTrackingEvent.createMany({
      data: [
        ...jobs.map((j) => ({ campaignId: j.campaignId, emailJobId: j.id, email: j.toEmail, type: 'OPEN', createdAt: new Date(j.sentAt!.getTime() + 5 * 60_000) })),
        ...jobs.slice(0, 2).map((j) => ({ campaignId: j.campaignId, emailJobId: j.id, email: j.toEmail, type: 'OPEN', automated: true, createdAt: new Date(j.sentAt!.getTime() + 5_000) })),
      ],
    });
    try {
      const emailsOpened = (o: { org?: boolean; admin?: boolean; q?: string; take?: number; page?: number } = {}) => ({ ...query('opened', o), kind: 'emails-opened' });
      const campaign = await engagement.campaignEngagement({ workspaceId: w.ws1 }, { from: win.from });
      const k = (await adapter.recruiterKpis(scopeOf('ADMIN', w.ws1), win, w.now))!;
      expect(campaign.opened).toBeGreaterThan(0);
      expect(k.openedRecruiters).toBe(5);

      const all = await drill.loadDrill(emailsOpened({ org: false, take: 500 }));
      expect(all.total).toBe(campaign.opened + k.openedRecruiters);
      expect(all.rows).toHaveLength(all.total);
      const types = all.rows.map((r) => r.fields.find((f) => f.label === 'Type')?.value);
      expect(types.filter((t) => t === 'Recruiter Bulk Send')).toHaveLength(k.openedRecruiters);
      expect(types.filter((t) => t === 'Campaign' || t === 'Quick Send')).toHaveLength(campaign.opened);
      // Paging walks the whole list once: no row twice, none missing.
      const seen: string[] = [];
      for (let page = 1; page <= Math.ceil(all.total / 4); page++) seen.push(...(await drill.loadDrill(emailsOpened({ org: false, take: 4, page }))).rows.map((r) => r.id));
      expect(new Set(seen).size).toBe(all.total);
      expect(seen).toEqual(all.rows.map((r) => r.id));

      // Search reaches the Recruiter rows too (a recruiter's address and the subject of the send).
      expect((await drill.loadDrill(emailsOpened({ org: false, q: 'rec009' }))).rows.map((r) => r.title)).toEqual(['rec009@recipients.example.com']);
      const bySubject = await drill.loadDrill(emailsOpened({ org: false, q: 'Subject ' }));
      expect(bySubject.total).toBeGreaterThanOrEqual(k.openedRecruiters);

      // Someone who cannot open Recruiter sends gets the campaign emails only, and the same list as the old campaign-only one.
      const operator = await drill.loadDrill(emailsOpened({ org: false, admin: false, take: 500 }));
      expect(operator.total).toBe(campaign.opened);
      expect(operator.rows.map((r) => r.id)).toEqual((await drill.loadDrill({ ...query('opened', { org: false, admin: false, take: 500 }), kind: 'emails-sent', params: new URLSearchParams({ outcome: 'opened' }) })).rows.map((r) => r.id));
    } finally {
      await prisma.emailTrackingEvent.deleteMany({ where: { emailJobId: { in: jobs.map((j) => j.id) } } });
    }
  });

  it('search narrows, paging adds up, and an operator is refused', async () => {
    expect((await drill.loadDrill(query('replied', { q: 'f00' }))).total).toBe(2);
    const first = await drill.loadDrill(query('followup', { take: 3, page: 1 }));
    const ids = new Set<string>();
    for (let page = 1; page <= Math.ceil(first.total / 3); page++) for (const r of (await drill.loadDrill(query('followup', { take: 3, page }))).rows) ids.add(r.id);
    expect(ids.size).toBe(first.total);
    await expect(drill.loadDrill(query('replied', { admin: false, org: false }))).rejects.toMatchObject({ status: 403 });
    expect(await adapter.recruiterKpis(scopeOf('OPERATOR', w.ws1), win, w.now)).toBeNull();
  });
});
