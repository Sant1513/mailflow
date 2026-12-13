import { afterAll, beforeAll, expect, it } from 'vitest';
import { describeDb, days } from './db';
import { seedExceptions, seedStandard, seedWorld, type LedgerRow, type World } from './seed';

/**
 * The Home / health numbers against a real (scratch) Postgres. Three ways to the same number must agree:
 *   1. the cohort SQL (lib/home/cohort.ts)
 *   2. an expectation counted in JS from the rows the seed wrote (tests/home/seed.ts ledger) — never touches SQL
 *   3. a plainly written second SQL (EXISTS, no CTEs) — "independent SQL"
 */
describeDb('Home cohort on a scratch database', () => {
  let w: World;
  let prisma: typeof import('@/lib/db/client')['prisma'];
  let cohort: typeof import('@/lib/home/cohort');
  let health: typeof import('@/lib/home/mailboxHealth');
  let scopeLib: typeof import('@/lib/home/scope');
  let win: { from: Date; to: Date };

  const scopeOf = (role: 'SUPER_ADMIN' | 'ADMIN' | 'OPERATOR', workspaceId: string | null, userId?: string) => ({
    organizationId: w.orgId,
    workspaceId,
    userId: userId ?? (role === 'SUPER_ADMIN' ? w.users.superAdmin : role === 'ADMIN' ? w.users.admin : w.users.operator),
    role: role as any,
  });
  const inWindow = (r: LedgerRow) => r.at >= win.from && r.at < win.to;
  const mine = (workspaceId: string | null, channels: string[]) => (r: LedgerRow) => inWindow(r) && (workspaceId === null || r.ws === workspaceId) && channels.includes(r.channel);
  const distinct = (rows: LedgerRow[]) => new Set(rows.map((r) => r.person)).size;

  beforeAll(async () => {
    ({ prisma } = await import('@/lib/db/client'));
    cohort = await import('@/lib/home/cohort');
    health = await import('@/lib/home/mailboxHealth');
    scopeLib = await import('@/lib/home/scope');
    w = await seedWorld(prisma);
    await seedStandard(prisma, w);
    win = { from: new Date(w.now.getTime() - days(30)), to: new Date(w.now.getTime() + 1) };
  }, 120_000);
  afterAll(async () => {
    await w?.cleanup();
    await prisma?.$disconnect();
  }, 120_000);

  it('seeded the world the tests assume', () => {
    expect(w.ledger.length).toBeGreaterThan(150);
    expect(w.ledger.filter((r) => r.channel === 'recruiter').length).toBe(16 + 4 + 10 + 8);
  });

  it('cohort totals equal the ledger for the organisation, per channel and together', async () => {
    const t = await cohort.cohortTotals(scopeOf('SUPER_ADMIN', null), win, ['campaign', 'quick', 'recruiter']);
    for (const ch of ['campaign', 'quick', 'recruiter'] as const) {
      const rows = w.ledger.filter(mine(null, [ch]));
      expect(t.byChannel[ch].sends, `${ch} sends`).toBe(rows.length);
      expect(t.byChannel[ch].people, `${ch} people`).toBe(distinct(rows));
      expect(t.byChannel[ch].bounced, `${ch} bounced`).toBe(rows.filter((r) => r.bounced).length);
      expect(t.byChannel[ch].bouncedPeople, `${ch} bounced people`).toBe(distinct(rows.filter((r) => r.bounced)));
      expect(t.byChannel[ch].unsubscribedPeople, `${ch} unsubscribed`).toBe(distinct(rows.filter((r) => r.unsub)));
    }
    const all = w.ledger.filter(mine(null, ['campaign', 'quick', 'recruiter']));
    expect(t.all.sends).toBe(all.length);
    expect(t.all.people).toBe(distinct(all));
    expect(t.all.bounced).toBe(all.filter((r) => r.bounced).length);
    // One person emailed by two channels counts once in the combined people but once per channel in each channel.
    expect(t.all.people).toBeLessThan(t.byChannel.campaign.people + t.byChannel.quick.people + t.byChannel.recruiter.people);
  });

  it('a rate can never exceed 100%: bounced and unsubscribed are subsets of the cohort', async () => {
    const t = await cohort.cohortTotals(scopeOf('SUPER_ADMIN', null), win, ['campaign', 'quick', 'recruiter']);
    for (const c of [t.all, ...Object.values(t.byChannel)]) {
      expect(c.bounced).toBeLessThanOrEqual(c.sends);
      expect(c.bouncedPeople).toBeLessThanOrEqual(c.people);
      expect(c.unsubscribedPeople).toBeLessThanOrEqual(c.people);
    }
  });

  it('matches a plainly written second query (EXISTS, no CTE) for campaign mail', async () => {
    const rows = await prisma.$queryRaw<{ sends: bigint; bounced: bigint; people: bigint }[]>`
      SELECT COUNT(*) AS sends,
             COUNT(*) FILTER (WHERE EXISTS (SELECT 1 FROM "EmailSuppression" s WHERE s."reason" = 'BOUNCED' AND s."campaignId" = j."campaignId" AND lower(s."email") = lower(j."toEmail"))) AS bounced,
             COUNT(DISTINCT lower(j."toEmail")) AS people
      FROM "EmailJob" j JOIN "Campaign" c ON c."id" = j."campaignId"
      WHERE c."organizationId" = ${w.orgId} AND j."status" = 'SENT' AND j."sentAt" >= ${win.from} AND j."sentAt" < ${win.to}
        AND COALESCE(c."description", '') <> 'Quick Send'`;
    const t = await cohort.cohortTotals(scopeOf('SUPER_ADMIN', null), win, ['campaign']);
    expect(Number(rows[0]!.sends)).toBe(t.byChannel.campaign.sends);
    expect(Number(rows[0]!.bounced)).toBe(t.byChannel.campaign.bounced);
    expect(Number(rows[0]!.people)).toBe(t.byChannel.campaign.people);
  });

  it('matches a plainly written second query for Recruiter Bulk Send', async () => {
    const rows = await prisma.$queryRaw<{ sends: bigint; bounced: bigint; people: bigint }[]>`
      SELECT COUNT(*) AS sends, COUNT(*) FILTER (WHERE r."status" = 'BOUNCED') AS bounced, COUNT(DISTINCT lower(r."email")) AS people
      FROM "RecruiterBlastRecipient" r JOIN "RecruiterBlastGroup" g ON g."id" = r."groupId" JOIN "RecruiterBlast" b ON b."id" = g."blastId"
      WHERE b."organizationId" = ${w.orgId} AND g."status" = 'SENT' AND r."status" IN ('SENT', 'BOUNCED') AND g."sentAt" >= ${win.from} AND g."sentAt" < ${win.to}`;
    const t = await cohort.cohortTotals(scopeOf('SUPER_ADMIN', null), win, ['recruiter']);
    expect(Number(rows[0]!.sends)).toBe(t.byChannel.recruiter.sends);
    expect(Number(rows[0]!.bounced)).toBe(t.byChannel.recruiter.bounced);
    expect(Number(rows[0]!.people)).toBe(t.byChannel.recruiter.people);
  });

  it('one workspace sees only its own rows; the other workspace is excluded', async () => {
    const t1 = await cohort.cohortTotals(scopeOf('ADMIN', w.ws1), win, ['campaign', 'quick', 'recruiter']);
    const rows1 = w.ledger.filter(mine(w.ws1, ['campaign', 'quick', 'recruiter']));
    expect(t1.all.sends).toBe(rows1.length);
    expect(t1.all.people).toBe(distinct(rows1));
    const t2 = await cohort.cohortTotals(scopeOf('ADMIN', w.ws2), win, ['campaign', 'quick', 'recruiter']);
    expect(t2.all.sends).toBe(w.ledger.filter(mine(w.ws2, ['campaign', 'quick', 'recruiter'])).length);
    expect(t1.all.sends + t2.all.sends).toBe(cohortAllSends(await cohort.cohortTotals(scopeOf('SUPER_ADMIN', null), win, ['campaign', 'quick', 'recruiter'])));
  });

  it('the window is the send time: the 45-day-old sends are outside 30 days and inside 60', async () => {
    const wide = { from: new Date(w.now.getTime() - days(60)), to: win.to };
    const t30 = await cohort.cohortTotals(scopeOf('SUPER_ADMIN', null), win, ['campaign']);
    const t60 = await cohort.cohortTotals(scopeOf('SUPER_ADMIN', null), wide, ['campaign']);
    expect(t60.byChannel.campaign.sends - t30.byChannel.campaign.sends).toBe(5);
    expect(t60.byChannel.campaign.bounced - t30.byChannel.campaign.bounced).toBe(1);
  });

  it('per mailbox: sends and bounces match the ledger, worst first, with reasons', async () => {
    const report = await health.mailboxHealthReport(scopeOf('SUPER_ADMIN', null), win, 'all', w.now);
    for (const [name, id] of Object.entries(w.acc)) {
      const row = report.rows.find((r) => r.id === id)!;
      const led = w.ledger.filter((r) => inWindow(r) && r.accountId === id);
      expect(row.sent, `${name} sent`).toBe(led.length);
      expect(row.bounced, `${name} bounced`).toBe(led.filter((r) => r.bounced).length);
    }
    const a1 = report.rows.find((r) => r.id === w.acc.a1)!;
    // a1: campaign 40 (6 bounced: 3 policy, 1 spam, 2 unknown), quick 10, recruiter 20 (4 bounced) → 70 sends, 10 bounced.
    expect(a1.sent).toBe(70);
    expect(a1.bounced).toBe(10);
    expect(a1.ratePct).toBeCloseTo(14.3, 1);
    expect(a1.level).toBe('rest');
    expect(a1.categories).toMatchObject({ POLICY_BLOCK: 3, SPAM_BLOCK: 1, USER_UNKNOWN: 6 });
    expect(a1.byChannel.campaign).toEqual({ sent: 40, bounced: 6 });
    expect(a1.byChannel.quick).toEqual({ sent: 10, bounced: 0 });
    expect(a1.byChannel.recruiter).toEqual({ sent: 20, bounced: 4 });
    // The worst mailbox is first; the expired one is listed (it carried sends), with its status.
    expect(report.rows[0]!.status !== 'CONNECTED' || report.rows[0]!.id === w.acc.a1).toBe(true);
    const expired = report.rows.find((r) => r.id === w.acc.expired)!;
    expect(expired.status).toBe('EXPIRED');
    expect(expired.sent).toBe(5);
    // A mailbox that sent nothing has no rate (too few sends), not 0%.
    const unread = report.rows.find((r) => r.id === w.acc.unread)!;
    expect(unread.ratePct).toBeNull();
    expect(unread.level).toBe('none');
  });

  it('overall health row equals the sum of the mailbox rows and the cohort totals', async () => {
    const report = await health.mailboxHealthReport(scopeOf('SUPER_ADMIN', null), win, 'all', w.now);
    const t = await cohort.cohortTotals(scopeOf('SUPER_ADMIN', null), win, ['campaign', 'quick', 'recruiter']);
    expect(report.overall.sent).toBe(t.all.sends);
    expect(report.overall.bounced).toBe(t.all.bounced);
    expect(report.rows.reduce((a, r) => a + r.sent, 0)).toBe(report.overall.sent);
    expect(report.rows.reduce((a, r) => a + r.bounced, 0)).toBe(report.overall.bounced);
    // The reason mix adds up to the bounced sends.
    expect(Object.values(report.overall.categories).reduce((a, n) => a + n, 0)).toBe(report.overall.bounced);
  });

  it('an operator sees only their own mailboxes, and the totals add up to those rows', async () => {
    const report = await health.mailboxHealthReport(scopeOf('OPERATOR', w.ws1), win, 'all', w.now);
    expect(report.rows.map((r) => r.id)).toEqual([w.acc.a2]);
    expect(report.channels).toEqual(['campaign', 'quick']);
    expect(report.overall.sent).toBe(report.rows[0]!.sent);
    expect(report.overall.sent).toBe(w.ledger.filter((r) => inWindow(r) && r.accountId === w.acc.a2 && r.channel !== 'recruiter').length);
  });

  it('the channel filter narrows the cohort; an operator asking for Recruiter gets nothing, not an error', async () => {
    const r = await health.mailboxHealthReport(scopeOf('SUPER_ADMIN', null), win, 'recruiter', w.now);
    expect(r.overall.sent).toBe(w.ledger.filter(mine(null, ['recruiter'])).length);
    const op = await health.mailboxHealthReport(scopeOf('OPERATOR', w.ws1), win, 'recruiter', w.now);
    expect(op.overall.sent).toBe(0);
    expect(op.channels).toEqual([]);
  });

  it('soft bounces: notices and people in the window, not hard bounces, scoped to the workspace', async () => {
    const org = await cohort.softBounceStats(scopeOf('SUPER_ADMIN', null), win);
    expect(org.notices).toBe(6); // 5 in ws1 + 1 in ws2; the 40-day-old one is outside
    expect(org.byCategory).toEqual({ MAILBOX_FULL: 2, TEMPORARY: 4 });
    const ws1 = await cohort.softBounceStats(scopeOf('ADMIN', w.ws1), win);
    expect(ws1.notices).toBe(5);
    expect(ws1.people).toBe(4);
    const rec = await cohort.softBounceStats(scopeOf('ADMIN', w.ws1), win, ['recruiter']);
    expect(rec.notices).toBe(1);
    const mail = await cohort.softBounceStats(scopeOf('ADMIN', w.ws1), win, ['campaign', 'quick']);
    expect(mail.notices).toBe(4);
  });

  it('the delivery strip: rolling windows, reputation share and the worst mailbox', async () => {
    const strip = await health.deliveryStrip(scopeOf('SUPER_ADMIN', null), 'all', w.now);
    const all = strip.channels.find((c) => c.channel === 'all')!;
    const rows = w.ledger.filter((r) => r.at >= new Date(w.now.getTime() - days(30)));
    expect(all.cells['30d'].sent).toBe(rows.length);
    expect(all.cells['30d'].bounced).toBe(rows.filter((r) => r.bounced).length);
    const last7 = rows.filter((r) => r.at >= new Date(w.now.getTime() - days(7)));
    expect(all.cells['7d'].sent).toBe(last7.length);
    expect(all.cells['7d'].bounced).toBe(last7.filter((r) => r.bounced).length);
    // Policy + spam blocks are 4 of the 15 bounces of the last 7 days (3 policy + 1 spam of 6+1+4+... see ledger).
    const b7 = last7.filter((r) => r.bounced);
    const rep = b7.filter((r) => r.category === 'POLICY_BLOCK' || r.category === 'SPAM_BLOCK').length;
    expect(strip.reputation.bounces).toBe(b7.length);
    expect(strip.reputation.pct).toBeCloseTo((rep / b7.length) * 100, 0);
    expect(strip.worstMailbox?.id).toBe(w.acc.a1);
    expect(strip.mailboxesToRest).toBe(1);
    expect(strip.soft7.notices).toBe(6);
  });

  it('exposes a scope helper that matches the session: an operator never gets another user\'s mailbox', () => {
    expect(scopeLib.mailboxWhere(scopeOf('OPERATOR', w.ws1))).toMatchObject({ userId: w.users.operator });
    expect(scopeLib.mailboxWhere(scopeOf('ADMIN', w.ws1))).not.toHaveProperty('userId');
  });
});

describeDb('Home exceptions on a scratch database', () => {
  let w: World;
  let prisma: typeof import('@/lib/db/client')['prisma'];
  let ex: typeof import('@/lib/home/exceptions');
  const scopeOf = (role: 'SUPER_ADMIN' | 'ADMIN' | 'OPERATOR', workspaceId: string | null) => ({
    organizationId: w.orgId,
    workspaceId,
    userId: role === 'SUPER_ADMIN' ? w.users.superAdmin : role === 'ADMIN' ? w.users.admin : w.users.operator,
    role: role as any,
  });
  const find = (list: { exceptions: { id: string }[] }, id: string) => (list.exceptions as any[]).find((e) => e.id === id);

  beforeAll(async () => {
    ({ prisma } = await import('@/lib/db/client'));
    ex = await import('@/lib/home/exceptions');
    w = await seedWorld(prisma);
    await seedStandard(prisma, w);
    await seedExceptions(prisma, w);
  }, 120_000);
  afterAll(async () => {
    await w?.cleanup();
    await prisma?.$disconnect();
  }, 120_000);

  it('finds the paused campaign with mail queued, not the running one that sent 10 hours ago', async () => {
    const list = await ex.collectExceptions({ scope: scopeOf('ADMIN', w.ws1), reviewWhere: null, now: w.now });
    const e = find(list, 'stuck-campaigns');
    expect(e.count).toBe(1);
    expect(e.items[0].label).toBe('Paused outreach');
    expect(e.items[0].ageHours).toBeCloseTo(50, 0);
    expect(e.items[0].detail).toContain('7 still queued');
    expect(e.severity).toBe('warning');
  });

  it('the organisation view adds the other workspace, and a paused-for-100-hours campaign makes it critical', async () => {
    const list = await ex.collectExceptions({ scope: scopeOf('SUPER_ADMIN', null), reviewWhere: { organizationId: w.orgId }, now: w.now });
    const e = find(list, 'stuck-campaigns');
    expect(e.count).toBe(2);
    expect(e.severity).toBe('critical');
    expect(e.items[0].label).toBe('Paused other team');
    expect(list.exceptions[0]!.severity).toBe('critical');
  });

  it('stuck Recruiter sends are for admins only', async () => {
    const admin = await ex.collectExceptions({ scope: scopeOf('ADMIN', w.ws1), reviewWhere: null, now: w.now });
    const e = find(admin, 'stuck-recruiter');
    expect(e.count).toBe(1);
    expect(e.items[0].label).toBe('Stuck recruiter send');
    expect(e.items[0].detail).toContain('12 recruiters still waiting');
    const op = await ex.collectExceptions({ scope: scopeOf('OPERATOR', w.ws1), reviewWhere: null, now: w.now });
    expect(find(op, 'stuck-recruiter')).toBeUndefined();
  });

  it('approvals: one waiting more than 4 hours, one approved and never sent; only for reviewers', async () => {
    const reviewer = await ex.collectExceptions({ scope: scopeOf('ADMIN', w.ws1), reviewWhere: { workspaceId: { in: [w.ws1] } }, now: w.now });
    expect(find(reviewer, 'approvals-pending').count).toBe(1);
    expect(find(reviewer, 'approvals-pending').items[0].label).toBe('Waiting 6h');
    expect(find(reviewer, 'approvals-unsent').count).toBe(1);
    const op = await ex.collectExceptions({ scope: scopeOf('OPERATOR', w.ws1), reviewWhere: null, now: w.now });
    expect(find(op, 'approvals-pending')).toBeUndefined();
  });

  it('mailboxes: the one not read for 5 days is listed, the expired one that carried sends is "disconnected"', async () => {
    const list = await ex.collectExceptions({ scope: scopeOf('ADMIN', w.ws1), reviewWhere: null, now: w.now });
    const unread = find(list, 'mailbox-unread');
    expect(unread.items.map((i: any) => i.label)).toEqual([`box.unread@${w.tag}.example.com`]);
    expect(unread.items[0].ageHours).toBeGreaterThan(100);
    const broken = find(list, 'mailbox-broken');
    expect(broken.items.map((i: any) => i.label)).toEqual([`box.expired@${w.tag}.example.com`]);
    // An operator is told only about their own mailbox, which is fine.
    const op = await ex.collectExceptions({ scope: scopeOf('OPERATOR', w.ws1), reviewWhere: null, now: w.now });
    expect(find(op, 'mailbox-unread')).toBeUndefined();
    expect(find(op, 'mailbox-broken')).toBeUndefined();
  });

  it('replies nobody answered: the human reply 30 hours old, not our own last message, an auto-reply or a resolved thread', async () => {
    const list = await ex.collectExceptions({ scope: scopeOf('ADMIN', w.ws1), reviewWhere: null, now: w.now });
    const e = find(list, 'unanswered-replies');
    expect(e.count).toBe(1);
    expect(e.items[0].detail).toContain('cv1@recipients.example.com');
  });

  it('a Recruiter-only view hides campaign exceptions, and the any-channel ones stay', async () => {
    const list = await ex.collectExceptions({ scope: scopeOf('ADMIN', w.ws1), reviewWhere: { workspaceId: { in: [w.ws1] } }, now: w.now }, 'recruiter');
    expect(find(list, 'stuck-campaigns')).toBeUndefined();
    expect(find(list, 'approvals-pending')).toBeUndefined();
    expect(find(list, 'stuck-recruiter')).toBeDefined();
    expect(find(list, 'mailbox-unread')).toBeDefined();
  });

  it('a rule that fails says so instead of showing "all clear"', async () => {
    const spy = (await import('vitest')).vi.spyOn(prisma, '$queryRaw').mockRejectedValue(new Error('boom'));
    const quiet = (await import('vitest')).vi.spyOn(console, 'error').mockImplementation(() => undefined);
    try {
      const list = await ex.collectExceptions({ scope: scopeOf('ADMIN', w.ws1), reviewWhere: null, now: w.now });
      expect(list.failed).toEqual(expect.arrayContaining(['stuck campaigns', 'stuck Recruiter sends', 'unanswered replies']));
    } finally {
      spy.mockRestore();
      quiet.mockRestore();
    }
  });
});

function cohortAllSends(t: { all: { sends: number } }): number {
  return t.all.sends;
}
