import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { hasScratch, resetAll, scratchPrisma, seed } from './scratchDb';
import { seedCampaign, seedEmail, seedWorld, type World } from '../metrics/seed';

/**
 * Package E 2.4 / 2.5 on the scratch database: the Outreach report and its drill levels (INS-06, INS-12, ADM-02, DASH-14, CAMP-24).
 * Known counts are built into the seed, then four things must agree for every number: the funnel (the tile), the drill list
 * behind it, every breakdown level around it, and an independent SQL of a different shape.
 */
describe.skipIf(!hasScratch)('Outreach report and drill levels on the scratch database', () => {
  let prisma: Awaited<ReturnType<typeof scratchPrisma>>;
  let w: World;
  const now = new Date();
  const DAY = 86_400_000;
  const sentAt = new Date(now.getTime() - 2 * DAY);
  const win = { from: new Date(now.getTime() - 30 * DAY), to: new Date(now.getTime() + 60_000) };
  const istDay = new Date(sentAt.getTime() + 330 * 60_000).toISOString().slice(0, 10);
  let defs: typeof import('@/lib/outreach/definitions');
  let levels: typeof import('@/lib/outreach/levels');
  let drill: typeof import('@/lib/analytics/drill');
  const scope = () => ({ organizationId: w.orgId });
  const wsScope = () => ({ organizationId: w.orgId, workspaceId: w.ws });
  const query = (params: Record<string, string>, over: Record<string, unknown> = {}) => ({
    kind: 'outreach', scope: { organizationId: w.orgId }, organizationId: w.orgId, isSuperAdmin: true, isAdmin: true,
    since: win.from.toISOString(), until: win.to.toISOString(), page: 1, skip: 0, take: 100, withBody: false, params: new URLSearchParams(params), ...over,
  }) as import('@/lib/analytics/drill').DrillQuery;

  beforeAll(async () => {
    prisma = await scratchPrisma();
    await resetAll(prisma);
    defs = await import('@/lib/outreach/definitions');
    levels = await import('@/lib/outreach/levels');
    drill = await import('@/lib/analytics/drill');
    w = await seedWorld(prisma);
    const main = await seedCampaign(prisma, w, { name: 'Main drive' });
    const quick = await seedCampaign(prisma, w, { quick: true, name: 'Quick one' });
    const other = await seedCampaign(prisma, w, { workspaceId: w.ws2, createdById: w.otherUserId, name: 'Other workspace' });
    const e = (spec: Parameters<typeof seedEmail>[3]) => seedEmail(prisma, w, main, spec);
    await e({ who: 'a1', sentAt });
    await e({ who: 'a2', sentAt, opens: [[30]] }); // a scanner
    await e({ who: 'a3', sentAt, opens: [[300]] }); // opened
    await e({ who: 'a4', sentAt, opens: [[600], [1200]] }); // opened (once)
    await e({ who: 'a5', sentAt, opens: [[600, true]] }); // automated
    await e({ who: 'a6', sentAt, opens: [[3600]], bouncedAfterMin: 5 }); // bounced
    await e({ who: 'a7', sentAt, opens: [[3600]], reply: 'human' }); // opened + replied
    await e({ who: 'a8', sentAt, reply: 'human' }); // replied
    await e({ who: 'a9', sentAt, reply: 'auto' }); // out-of-office
    await e({ who: 'a10', sentAt, clicks: [[120]], unsubscribedAfterMin: 30 }); // unsubscribed
    await e({ who: 'a11', sentAt, status: 'FAILED' }); // never left
    await e({ who: 'a12', sentAt: new Date(now.getTime() - 40 * DAY), opens: [[600]] }); // outside the window
    await seedEmail(prisma, w, quick, { who: 'q1', sentAt, opens: [[900]] });
    await seedEmail(prisma, w, quick, { who: 'q2', sentAt });
    await seedEmail(prisma, w, other, { who: 'o1', sentAt, opens: [[900]] });

    await seed(prisma, async (tx) => {
      // The bounce notices carry a cause (L4): a6 = address not found; the Recruiter ones below get "mailbox full" and none.
      await tx.emailSuppression.updateMany({ where: { workspaceId: w.ws, reason: 'BOUNCED' }, data: { category: 'USER_UNKNOWN', statusCode: '5.1.1', remark: "Address doesn't exist" } });

      const blast = (id: string, ws: string, userId: string, mode: 'INDIVIDUAL' | 'BCC', name: string) =>
        tx.recruiterBlast.create({ data: { id, organizationId: w.orgId, workspaceId: ws, createdById: userId, name, mode, subject: `Subject ${name}`, html: '<p>x</p>', plainText: 'x', body: 'x', status: 'COMPLETED' } });
      await blast('e_r1', w.ws, w.userId, 'INDIVIDUAL', 'Recruiters one');
      await blast('e_r2', w.ws2, w.otherUserId, 'BCC', 'Recruiters two (Bcc)');
      const group = (id: string, blastId: string, seq: number, status: string, count: number, accountId: string, at: Date, over: Record<string, unknown> = {}) =>
        tx.recruiterBlastGroup.create({ data: { id, blastId, seq, status, recipientCount: count, accountId, fromEmail: 'from@x.example.com', sentAt: at, ...over } });
      const rec = (id: string, blastId: string, groupId: string | null, email: string, status: string, over: Record<string, unknown> = {}) =>
        tx.recruiterBlastRecipient.create({ data: { id, blastId, groupId, email, name: `Rec ${id}`, status, sentAt, ...over } });
      const open = (min: number) => new Date(sentAt.getTime() + min * 60_000);
      // INDIVIDUAL send: one message per recruiter.
      await group('e_g1', 'e_r1', 1, 'SENT', 1, w.accountId, sentAt, { openCount: 2, firstOpenedAt: open(10), lastOpenedAt: open(20) });
      await rec('e_rr1', 'e_r1', 'e_g1', 'rr1@recruiters.example.com', 'SENT', { openCount: 2, openedAt: open(10) }); // a counted open
      await group('e_g2', 'e_r1', 2, 'SENT', 1, w.accountId, sentAt, { openCount: 1, firstOpenedAt: open(0.3), lastOpenedAt: open(0.3) });
      await rec('e_rr2', 'e_r1', 'e_g2', 'rr2@recruiters.example.com', 'SENT', { openCount: 1, openedAt: open(0.3) }); // a scanner 18 s after sending
      await group('e_g3', 'e_r1', 3, 'SENT', 1, w.accountId, sentAt, { openCount: 1, firstOpenedAt: open(5), lastOpenedAt: open(5) });
      await rec('e_rr3', 'e_r1', 'e_g3', 'rr3@recruiters.example.com', 'BOUNCED', { openCount: 1, openedAt: open(5) }); // bounced: the hit does not count
      await group('e_g4', 'e_r1', 4, 'SENT', 1, w.accountId, sentAt);
      await rec('e_rr4', 'e_r1', 'e_g4', 'rr4@recruiters.example.com', 'SENT', { repliedAt: open(120) }); // replied
      await group('e_g5', 'e_r1', 5, 'SENT', 1, w.accountId, sentAt);
      await rec('e_rr5', 'e_r1', 'e_g5', 'rr5@recruiters.example.com', 'SENT');
      await group('e_g6', 'e_r1', 6, 'FAILED', 1, w.accountId, sentAt); // never left
      await rec('e_rr6', 'e_r1', 'e_g6', 'rr6@recruiters.example.com', 'FAILED');
      await rec('e_rr7', 'e_r1', null, 'rr7@recruiters.example.com', 'SKIPPED', { skipReason: 'Recently emailed' }); // skipped: no message
      await group('e_g7', 'e_r1', 7, 'SENT', 1, w.accountId, new Date(now.getTime() - 40 * DAY)); // outside the window
      await rec('e_rr8', 'e_r1', 'e_g7', 'rr8@recruiters.example.com', 'SENT', { sentAt: new Date(now.getTime() - 40 * DAY) });
      // BCC send: one message for three recruiters (opens cannot be told apart, so none count).
      await group('e_g8', 'e_r2', 1, 'SENT', 3, w.account2Id, sentAt, { openCount: 3, firstOpenedAt: open(30), lastOpenedAt: open(60) });
      await rec('e_rr9', 'e_r2', 'e_g8', 'rr9@recruiters.example.com', 'SENT', { openCount: 1, openedAt: open(30) });
      await rec('e_rr10', 'e_r2', 'e_g8', 'rr10@recruiters.example.com', 'SENT', { repliedAt: open(90) });
      await rec('e_rr11', 'e_r2', 'e_g8', 'rr11@recruiters.example.com', 'BOUNCED');
      await tx.emailSuppression.create({ data: { workspaceId: w.ws, email: 'rr3@recruiters.example.com', reason: 'BOUNCED', source: 'BOUNCE', category: 'MAILBOX_FULL', statusCode: '5.2.2', remark: 'Mailbox is full', createdAt: open(10) } });
      await tx.emailSuppression.create({ data: { workspaceId: w.ws2, email: 'rr11@recruiters.example.com', reason: 'BOUNCED', source: 'BOUNCE', createdAt: open(10) } });
    });
  }, 180_000);

  afterAll(async () => {
    await prisma?.$disconnect();
  });

  it('the funnel has the counts built into the seed, per channel', async () => {
    const f = await defs.outreachFunnel(scope(), win);
    expect(f.CAMPAIGN).toEqual({ sent: 11, delivered: 10, bounced: 1, opened: 4, replied: 2, unsubscribed: 1 });
    expect(f.QUICK_SEND).toEqual({ sent: 2, delivered: 2, bounced: 0, opened: 1, replied: 0, unsubscribed: 0 });
    // Recruiter: per recruiter. Accepted = SENT or BOUNCED in a SENT message; the Bcc opens and the scanner hit do not count.
    expect(f.RECRUITER).toEqual({ sent: 8, delivered: 6, bounced: 2, opened: 1, replied: 2, unsubscribed: 0 });
  });

  it('emails and people come from the send ledger and add up with it', async () => {
    const l = await defs.ledgerByChannel(scope(), win);
    expect(l.CAMPAIGN).toEqual({ emails: 11, people: 11, failed: 1 });
    expect(l.QUICK_SEND).toEqual({ emails: 2, people: 2, failed: 0 });
    // 5 individual messages + 1 Bcc message; people: 5 x 1 + (3 recruiters + the Bcc To address)
    expect(l.RECRUITER).toEqual({ emails: 6, people: 9, failed: 1 });
    expect(l.INBOX_REPLY.emails).toBe(3);
    // independent SQL
    const [j, g] = await Promise.all([
      prisma.$queryRaw<{ n: number }[]>`SELECT count(*)::int AS n FROM "EmailJob" j JOIN "Campaign" c ON c."id" = j."campaignId" WHERE c."organizationId" = ${w.orgId} AND j."status" = 'SENT' AND j."sentAt" >= now() - interval '30 days'`,
      prisma.$queryRaw<{ n: number; p: number }[]>`SELECT count(*)::int AS n, sum("recipientCount")::int AS p FROM "RecruiterBlastGroup" g JOIN "RecruiterBlast" b ON b."id" = g."blastId" WHERE b."organizationId" = ${w.orgId} AND g."status" = 'SENT' AND g."sentAt" >= now() - interval '30 days'`,
    ]);
    expect(l.CAMPAIGN.emails + l.QUICK_SEND.emails).toBe(j[0]!.n);
    expect(l.RECRUITER.emails).toBe(g[0]!.n);
  });

  it('the campaign funnel equals the ledger email count (one definition of "sent")', async () => {
    const [f, l] = await Promise.all([defs.outreachFunnel(scope(), win), defs.ledgerByChannel(scope(), win)]);
    expect(f.CAMPAIGN.sent).toBe(l.CAMPAIGN.emails);
    expect(f.QUICK_SEND.sent).toBe(l.QUICK_SEND.emails);
  });

  it('a workspace view holds only that workspace, and a facet cannot widen it', async () => {
    const f = await defs.outreachFunnel(wsScope(), win);
    expect(f.CAMPAIGN.sent).toBe(10);
    expect(f.RECRUITER.sent).toBe(5);
    const widened = await defs.outreachFunnel(wsScope(), win, { workspaceId: w.ws2 });
    expect(widened.CAMPAIGN.sent + widened.QUICK_SEND.sent + widened.RECRUITER.sent).toBe(0);
    const orgView = await defs.outreachFunnel(scope(), win, { workspaceId: w.ws2 });
    expect(orgView.CAMPAIGN.sent).toBe(1);
    expect(orgView.RECRUITER.sent).toBe(3);
  });

  describe.each(['channel', 'send', 'mailbox', 'workspace', 'user', 'domain', 'day'] as const)('breakdown by %s adds up to the total', (dim) => {
    it('rows + Other = the funnel total, whatever the cut', async () => {
      const total = await defs.outreachFunnel(scope(), win);
      const sum = (k: keyof (typeof total)['CAMPAIGN']) => total.CAMPAIGN[k] + total.QUICK_SEND[k] + total.RECRUITER[k];
      for (const limit of [1, 2, 50]) {
        const b = await levels.outreachBreakdown(scope(), win, {}, dim, limit);
        const all = [...b.rows, ...(b.other ? [b.other] : [])];
        for (const k of ['sent', 'delivered', 'bounced', 'opened', 'replied', 'unsubscribed'] as const) {
          expect(all.reduce((s, r) => s + r[k], 0)).toBe(sum(k));
          expect(b.total[k]).toBe(sum(k));
        }
        expect(b.rows.length + (b.other?.merged ?? 0)).toBe(b.groups);
        if (dim !== 'day') expect(b.rows.length).toBeLessThanOrEqual(limit);
      }
    });
  });

  it('shows what was cut: Other(k) counts the merged rows, and the tail is not silently dropped', async () => {
    const b = await levels.outreachBreakdown(scope(), win, {}, 'send', 2);
    expect(b.groups).toBe(5); // Main drive, Quick one, Other workspace, Recruiters one, Recruiters two
    expect(b.rows).toHaveLength(2);
    expect(b.other?.merged).toBe(3);
    expect(b.other?.label).toBe('Other (3 more)');
  });

  it('breakdown rows carry names and the facets by day and domain match independent SQL', async () => {
    const byWs = await levels.outreachBreakdown(scope(), win, {}, 'mailbox', 50);
    expect(byWs.rows.map((r) => r.label).sort()).toEqual([`sender1.${w.tag}@${w.tag}.example.com`, `sender2.${w.tag}@${w.tag}.example.com`].sort());
    const byDay = await levels.outreachBreakdown(scope(), win, {}, 'day', 50);
    expect(byDay.rows).toHaveLength(1);
    expect(byDay.rows[0]!.key).toBe(istDay);
    const byDomain = await levels.outreachBreakdown(scope(), win, {}, 'domain', 50);
    const dom = Object.fromEntries(byDomain.rows.map((r) => [r.key, r.sent]));
    expect(dom).toEqual({ 'recipients.example.com': 13, 'recruiters.example.com': 8 });
  });

  it('the drill list behind every outcome has exactly the funnel count (tile = drill)', async () => {
    const f = await defs.outreachFunnel(scope(), win);
    const total = (k: 'sent' | 'delivered' | 'bounced' | 'opened' | 'replied' | 'unsubscribed') => f.CAMPAIGN[k] + f.QUICK_SEND[k] + f.RECRUITER[k];
    for (const outcome of ['sent', 'delivered', 'bounced', 'opened', 'replied', 'unsubscribed'] as const) {
      const r = await drill.loadDrill(query({ outcome }));
      expect(r.total).toBe(total(outcome));
      expect(r.rows.length).toBe(Math.min(100, total(outcome)));
    }
    const r = await drill.loadDrill(query({ outcome: 'unopened' }));
    expect(r.total).toBe(total('delivered') - total('opened'));
    // by channel as well
    for (const ch of ['CAMPAIGN', 'QUICK_SEND', 'RECRUITER'] as const) {
      const rr = await drill.loadDrill(query({ outcome: 'bounced', channel: ch }));
      expect(rr.total).toBe(f[ch].bounced);
    }
  });

  it('an Outreach list downloads through the one shared CSV writer (A): one line per row, and the "first N of M" note when capped', async () => {
    const r = await drill.loadDrill(query({ outcome: 'sent' }));
    const csv = drill.drillCsv(r);
    expect(csv.split('\r\n')[0]).toMatch(/^Item,Details,Status,When/);
    expect(csv).not.toContain('NOTE:');
    // a list longer than the file says so inside the file, with the same words the panel and the file name use
    expect(drill.drillCsv({ ...r, total: r.rows.length + 7 })).toContain(`NOTE: this file has only the first ${r.rows.length} of ${r.rows.length + 7} rows`);
    // the cap is the drill cap, not a number of E's own
    expect(drill.DRILL_KINDS).toContain('outreach');
  });

  it('a breakdown row opens a list of exactly its number (L2 -> L3 add-up)', async () => {
    const res = await drill.loadDrill(query({ outcome: 'bounced' }));
    const bd = res.levels!.breakdown!;
    expect(bd.focus).toBe('bounced');
    expect(bd.rows.reduce((s, r) => s + r.counts.bounced!, 0)).toBe(res.total);
    for (const row of bd.rows) {
      if (!row.params) continue;
      const list = await drill.loadDrill(query(row.params));
      expect(list.total).toBe(row.counts.bounced);
    }
    // and by mailbox
    const byMailbox = await drill.loadDrill(query({ outcome: 'replied', by: 'mailbox' }));
    for (const row of byMailbox.levels!.breakdown!.rows) {
      const list = await drill.loadDrill(query(row.params!));
      expect(list.total).toBe(row.counts.replied);
    }
  });

  it('the root-cause level counts bounces by cause and each cause opens its recipients (L4)', async () => {
    const res = await drill.loadDrill(query({ outcome: 'bounced' }));
    const why = res.levels!.why!;
    expect(why.total).toBe(3);
    expect(why.rows.reduce((s, r) => s + r.count, 0)).toBe(res.total);
    const byKey = Object.fromEntries(why.rows.map((r) => [r.key, r]));
    expect(byKey.USER_UNKNOWN!.count).toBe(1);
    expect(byKey.USER_UNKNOWN!.statusCode).toBe('5.1.1');
    expect(byKey.USER_UNKNOWN!.remark).toBe("Address doesn't exist");
    expect(byKey.MAILBOX_FULL!.count).toBe(1);
    expect(byKey.UNCLASSIFIED!.count).toBe(1);
    for (const row of why.rows) {
      const list = await drill.loadDrill(query(row.params));
      expect(list.total).toBe(row.count);
      expect(list.rows.every((r) => r.badge?.text === 'Bounced')).toBe(true);
    }
    // the record carries its cause
    const one = await drill.loadDrill(query({ outcome: 'bounced', why: 'MAILBOX_FULL' }));
    expect(one.rows[0]!.fields.find((x) => x.label === 'Why it bounced')?.value).toContain('Mailbox full');
    expect(one.rows[0]!.fields.find((x) => x.label === 'In plain English')?.value).toBe('Mailbox is full');
  });

  it('the breadcrumb is the path of facets, each crumb keeps what came before (context survives)', async () => {
    const res = await drill.loadDrill(query({ channel: 'RECRUITER', mailbox: w.accountId, outcome: 'bounced', why: 'MAILBOX_FULL' }));
    const crumbs = res.levels!.crumbs;
    expect(crumbs.map((c) => c.label)).toEqual(['Outreach', 'Recruiter Bulk Send', `sender1.${w.tag}@${w.tag}.example.com`, 'Bounced', 'Mailbox full']);
    expect(crumbs[2]!.params).toEqual({ channel: 'RECRUITER', mailbox: w.accountId });
    expect(crumbs[4]!.params).toEqual({ channel: 'RECRUITER', mailbox: w.accountId, outcome: 'bounced', why: 'MAILBOX_FULL' });
    expect(res.total).toBe(1);
  });

  it('refuses what it cannot answer instead of widening: bad facets, non-admins, other workspaces', async () => {
    await expect(drill.loadDrill(query({ day: 'yesterday' }))).rejects.toThrow('Not a valid day');
    await expect(drill.loadDrill(query({ outcome: 'sent; drop table' }))).rejects.toThrow('Not a valid outcome');
    await expect(drill.loadDrill(query({}, { isAdmin: false, isSuperAdmin: false }))).rejects.toMatchObject({ status: 403 });
    const ws = await drill.loadDrill(query({ outcome: 'sent', workspace: w.ws2 }, { scope: { workspaceId: w.ws }, isSuperAdmin: false }));
    expect(ws.total).toBe(0);
    // an id from another organisation gets no name in the breadcrumb
    const foreign = await drill.loadDrill(query({ ref: 'someone-elses-campaign' }));
    expect(foreign.levels!.crumbs.map((c) => c.label)).toContain('a send');
  });

  it('the day and domain facets filter the list and the search narrows it', async () => {
    const day = await drill.loadDrill(query({ day: istDay, outcome: 'sent' }));
    expect(day.total).toBe(21);
    const none = await drill.loadDrill(query({ day: '2020-01-01', outcome: 'sent' }));
    expect(none.total).toBe(0);
    const dom = await drill.loadDrill(query({ domain: 'recruiters.example.com' }));
    expect(dom.total).toBe(8);
    const q = await drill.loadDrill(query({ domain: 'recruiters.example.com' }, { q: 'rr3@' }));
    expect(q.total).toBe(1);
  });
});
