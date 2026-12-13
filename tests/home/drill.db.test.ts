import { afterAll, beforeAll, expect, it } from 'vitest';
import { describeDb, days } from './db';
import { seedStandard, seedWorld, type LedgerRow, type World } from './seed';

/**
 * Tile = drill = independent count: the number a Home / health tile shows, the total at the top of the list behind it
 * (GET /api/drill?kind=home-cohort, through the real loadDrill registry) and a count made in JS from the seeded rows.
 */
describeDb('Home drill (home-cohort) on a scratch database', () => {
  let w: World;
  let prisma: typeof import('@/lib/db/client')['prisma'];
  let drill: typeof import('@/lib/analytics/drill');
  let cohort: typeof import('@/lib/home/cohort');
  let health: typeof import('@/lib/home/mailboxHealth');
  let from: Date;
  let to: Date;

  const query = (o: { metric?: string; channel?: string; accountId?: string; category?: string; org?: boolean; admin?: boolean; superAdmin?: boolean; take?: number; page?: number; q?: string } = {}) => {
    const params = new URLSearchParams();
    if (o.metric) params.set('metric', o.metric);
    if (o.channel) params.set('channel', o.channel);
    if (o.accountId) params.set('accountId', o.accountId);
    if (o.category) params.set('category', o.category);
    const take = o.take ?? 25;
    const page = o.page ?? 1;
    return {
      kind: 'home-cohort',
      scope: o.org === false ? { workspaceId: w.ws1 } : { organizationId: w.orgId },
      organizationId: w.orgId,
      isSuperAdmin: o.superAdmin ?? true,
      isAdmin: o.admin ?? true,
      since: from.toISOString(),
      until: to.toISOString(),
      page, skip: (page - 1) * take, take, withBody: false, q: o.q, params,
    } as any;
  };
  const scopeOf = (role: 'SUPER_ADMIN' | 'ADMIN' | 'OPERATOR', workspaceId: string | null) => ({ organizationId: w.orgId, workspaceId, userId: 'u', role: role as any });
  const led = (pred: (r: LedgerRow) => boolean) => w.ledger.filter((r) => r.at >= from && r.at < to && pred(r));
  const distinct = (rows: LedgerRow[]) => new Set(rows.map((r) => r.person)).size;

  beforeAll(async () => {
    ({ prisma } = await import('@/lib/db/client'));
    drill = await import('@/lib/analytics/drill');
    cohort = await import('@/lib/home/cohort');
    health = await import('@/lib/home/mailboxHealth');
    w = await seedWorld(prisma);
    await seedStandard(prisma, w);
    from = new Date(w.now.getTime() - days(30));
    to = new Date(w.now.getTime() + 1);
  }, 120_000);
  afterAll(async () => {
    await w?.cleanup();
    await prisma?.$disconnect();
  }, 120_000);

  it('is registered in the drill registry', () => {
    expect(drill.DRILL_KINDS).toContain('home-cohort');
  });

  it('every tile of the organisation view equals the total of its list and the JS count', async () => {
    const t = await cohort.cohortTotals(scopeOf('SUPER_ADMIN', null), { from, to }, ['campaign', 'quick', 'recruiter']);
    const all = led(() => true);
    const cases: [string, number, number][] = [
      ['sent', t.all.sends, all.length],
      ['people', t.all.people, distinct(all)],
      ['delivered', t.all.sends - t.all.bounced, all.filter((r) => !r.bounced).length],
      ['bounced', t.all.bounced, all.filter((r) => r.bounced).length],
      ['unsub', t.all.unsubscribedPeople, distinct(all.filter((r) => r.unsub))],
    ];
    for (const [metric, tile, expected] of cases) {
      const res = await drill.loadDrill(query({ metric }));
      expect(res.total, `${metric}: list total vs tile`).toBe(tile);
      expect(res.total, `${metric}: list total vs JS count`).toBe(expected);
    }
  });

  it('per channel, the list equals the channel tile', async () => {
    const t = await cohort.cohortTotals(scopeOf('SUPER_ADMIN', null), { from, to }, ['campaign', 'quick', 'recruiter']);
    for (const ch of ['campaign', 'quick', 'recruiter'] as const) {
      expect((await drill.loadDrill(query({ metric: 'sent', channel: ch }))).total).toBe(t.byChannel[ch].sends);
      expect((await drill.loadDrill(query({ metric: 'bounced', channel: ch }))).total).toBe(t.byChannel[ch].bounced);
      expect((await drill.loadDrill(query({ metric: 'people', channel: ch }))).total).toBe(t.byChannel[ch].people);
      expect((await drill.loadDrill(query({ metric: 'unsub', channel: ch }))).total).toBe(t.byChannel[ch].unsubscribedPeople);
    }
  });

  it('the workspace view lists only that workspace', async () => {
    const t = await cohort.cohortTotals(scopeOf('ADMIN', w.ws1), { from, to }, ['campaign', 'quick', 'recruiter']);
    const res = await drill.loadDrill(query({ metric: 'sent', org: false }));
    expect(res.total).toBe(t.all.sends);
    expect(res.total).toBe(led((r) => r.ws === w.ws1).length);
  });

  it('a mailbox and a reason narrow the list to exactly the health table cells', async () => {
    const report = await health.mailboxHealthReport(scopeOf('SUPER_ADMIN', null), { from, to }, 'all', w.now);
    for (const row of report.rows) {
      expect((await drill.loadDrill(query({ metric: 'sent', accountId: row.id }))).total, `${row.emailAddress} sent`).toBe(row.sent);
      expect((await drill.loadDrill(query({ metric: 'bounced', accountId: row.id }))).total, `${row.emailAddress} bounced`).toBe(row.bounced);
      for (const [cat, n] of Object.entries(row.categories)) {
        expect((await drill.loadDrill(query({ metric: 'bounced', accountId: row.id, category: cat }))).total, `${row.emailAddress} ${cat}`).toBe(n);
      }
    }
    for (const [cat, n] of Object.entries(report.overall.categories)) {
      expect((await drill.loadDrill(query({ metric: 'bounced', category: cat }))).total, `overall ${cat}`).toBe(n);
    }
  });

  it('rows carry the details a person needs: who, which send, which mailbox, why it bounced', async () => {
    const res = await drill.loadDrill(query({ metric: 'bounced', channel: 'campaign', category: 'POLICY_BLOCK' }));
    expect(res.total).toBe(3);
    const row = res.rows[0]!;
    expect(row.badge?.text).toContain('Bounced');
    const labels = Object.fromEntries(row.fields.map((x) => [x.label, x.value]));
    expect(labels['Campaign']).toBe('C1 outreach');
    expect(labels['Sent from mailbox']).toBe(`box.a1@${w.tag}.example.com`);
    expect(labels['Bounce reason']).toMatch(/block/i);
    expect(row.href).toMatch(/^\/campaigns\//);
  });

  it('pages add up to the total with no row twice', async () => {
    const first = await drill.loadDrill(query({ metric: 'sent', take: 40, page: 1 }));
    const ids = new Set<string>();
    let n = 0;
    for (let page = 1; page <= Math.ceil(first.total / 40); page++) {
      const res = await drill.loadDrill(query({ metric: 'sent', take: 40, page }));
      for (const r of res.rows) ids.add(r.id);
      n += res.rows.length;
    }
    expect(n).toBe(first.total);
    expect(ids.size).toBe(first.total);
  });

  it('people mode lists one row per person, with how many times they were emailed', async () => {
    const res = await drill.loadDrill(query({ metric: 'people', take: 100, q: 'p020' }));
    expect(res.total).toBe(1);
    const labels = Object.fromEntries(res.rows[0]!.fields.map((x) => [x.label, x.value]));
    expect(labels['Emails in this window']).toBe('3'); // C-ish: campaign C1, Quick Send Q1, Recruiter RB1
    expect(labels['Channels']).toContain('Recruiter');
  });

  it('search narrows the list but never widens it', async () => {
    const res = await drill.loadDrill(query({ metric: 'sent', q: 'q00' }));
    expect(res.total).toBe(9);
    expect(res.rows.every((r) => r.title.startsWith('q00'))).toBe(true);
  });

  it('an operator cannot open Recruiter Bulk Send, or a mailbox of another workspace', async () => {
    await expect(drill.loadDrill(query({ channel: 'recruiter', admin: false, superAdmin: false, org: false }))).rejects.toMatchObject({ status: 403 });
    // With channel=all an operator gets campaign and Quick Send only.
    const op = await drill.loadDrill(query({ metric: 'sent', admin: false, superAdmin: false, org: false }));
    expect(op.total).toBe(led((r) => r.ws === w.ws1 && r.channel !== 'recruiter').length);
    // A mailbox of the workspace in view is fine; another workspace's mailbox is not.
    const own = await drill.loadDrill(query({ metric: 'sent', accountId: w.acc.a1, admin: false, superAdmin: false, org: false }));
    expect(own.total).toBe(led((r) => r.accountId === w.acc.a1 && r.channel !== 'recruiter').length);
    await expect(drill.loadDrill(query({ metric: 'sent', accountId: w.acc.b1, admin: false, superAdmin: false, org: false }))).rejects.toMatchObject({ status: 403 });
  });

  it('rejects ids and reasons that are not plain tokens instead of ignoring them', async () => {
    await expect(drill.loadDrill(query({ accountId: "x'; drop table" }))).rejects.toMatchObject({ status: 400 });
    await expect(drill.loadDrill(query({ metric: 'bounced', category: 'bad reason!' }))).rejects.toMatchObject({ status: 400 });
  });
});
