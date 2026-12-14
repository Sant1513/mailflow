import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { describeDb, days, hours } from './db';
import { seedBlast, seedCampaign, seedEmail, seedSuppression, seedWorld, type World } from './seed';

/**
 * Deliverability and Reports on every channel (INS-01, INS-02, INS-06): each channel's bounce and unsubscribe rate on its own sends,
 * the total as emails added up, and the Reports sending numbers equal to the send ledger. Oracles: P0-INS-01, P0-INS-06.
 */
const holder = vi.hoisted(() => ({ session: null as any }));
vi.mock('@/lib/auth/session', async (importOriginal) => {
  const real = await importOriginal<typeof import('@/lib/auth/session')>();
  return { ...real, requireSession: vi.fn(async () => holder.session), requireRole: vi.fn(async () => holder.session) };
});

const { prisma } = await import('@/lib/db/client');
const { loadDrill } = await import('@/lib/analytics/drill');
const dm = await import('@/lib/metrics/deliverability');
const ledger = await import('@/lib/analytics/sendLedger');
const reports = await import('@/app/api/reports/route');
const deliverabilityRoute = await import('@/app/api/deliverability/route');

describeDb('deliverability by channel reconciles', () => {
  let w: World;
  const now = new Date();
  const from = new Date(now.getTime() - days(30));
  const scope = () => ({ workspaceId: w.ws });
  const ago = (d: number) => new Date(now.getTime() - days(d));

  const drill = (kind: string, params: Record<string, string>, isAdmin = true) =>
    loadDrill({ kind, scope: scope(), organizationId: w.orgId, isSuperAdmin: false, isAdmin, since: from.toISOString(), view: params.view, page: 1, skip: 0, take: 100, withBody: false, params: new URLSearchParams({ since: from.toISOString(), ...params }) });

  beforeAll(async () => {
    w = await seedWorld(prisma);
    holder.session = { userId: w.userId, organizationId: w.orgId, workspaceId: w.ws, role: 'ADMIN', viewingAs: null };
    const camp = await seedCampaign(prisma, w);
    // campaign: 9 sent in the window (2 bounced, 1 unsubscribed, 1 opened by a person, 1 opened by a scanner), 1 sent long ago, 1 failed
    const sent = ago(3);
    await seedEmail(prisma, w, camp, { who: 'c1', sentAt: sent, bouncedAfterMin: 5 });
    await seedEmail(prisma, w, camp, { who: 'c2', sentAt: sent, bouncedAfterMin: 6 });
    await seedEmail(prisma, w, camp, { who: 'c3', sentAt: sent, unsubscribedAfterMin: 120 });
    await seedEmail(prisma, w, camp, { who: 'c4', sentAt: sent, opens: [[300]] });
    await seedEmail(prisma, w, camp, { who: 'c5', sentAt: sent, opens: [[10]] });
    for (const who of ['c6', 'c7', 'c8', 'c9']) await seedEmail(prisma, w, camp, { who, sentAt: sent });
    await seedEmail(prisma, w, camp, { who: 'old', sentAt: ago(40) });
    await seedEmail(prisma, w, camp, { who: 'bad', sentAt: sent, status: 'FAILED' });
    // Quick Send: 4 sent (1 bounced, 1 unsubscribed)
    const quick = await seedCampaign(prisma, w, { quick: true });
    await seedEmail(prisma, w, quick, { who: 'q1', sentAt: ago(2), bouncedAfterMin: 3 });
    await seedEmail(prisma, w, quick, { who: 'q2', sentAt: ago(2), unsubscribedAfterMin: 90 });
    for (const who of ['q3', 'q4']) await seedEmail(prisma, w, quick, { who, sentAt: ago(2) });
    // Recruiter Bulk Send: one Bcc message (g1) to 6 recruiters (2 bounced, 1 unsubscribed afterwards), an empty group, a pending group
    await seedBlast(prisma, w, {
      key: 'rb', startedAt: ago(5),
      recipients: [...['r1', 'r2', 'r3', 'r4'].map((r) => ({ email: `${r}@co.example.com`, status: 'SENT' as const })), ...['r5', 'r6'].map((r) => ({ email: `${r}@co.example.com`, status: 'BOUNCED' as const })), { email: 'r7@co.example.com', status: 'SKIPPED' as const }],
      groups: [{ seq: 1, status: 'SENT', recipientCount: 6, sentAt: ago(4) }, { seq: 2, status: 'SENT', recipientCount: 0, sentAt: ago(4) }, { seq: 3, status: 'PENDING', recipientCount: 1 }],
    });
    await seedSuppression(prisma, w, { email: 'r2@co.example.com', reason: 'UNSUBSCRIBED', at: ago(3) });
    await seedSuppression(prisma, w, { email: 'r5@co.example.com', reason: 'UNSUBSCRIBED', at: ago(3) }); // bounced and unsubscribed: counted as bounced only
    // an old Recruiter send, and another workspace's campaign and Recruiter send: not in this workspace's numbers
    await seedBlast(prisma, w, { key: 'old', startedAt: ago(45), recipients: [{ email: 'o1@co.example.com', status: 'SENT' }], groups: [{ seq: 1, status: 'SENT', recipientCount: 1, sentAt: ago(44) }] });
    const other = await seedCampaign(prisma, w, { workspaceId: w.ws2 });
    for (const who of ['x1', 'x2', 'x3']) await seedEmail(prisma, w, other, { who, sentAt: ago(1), bouncedAfterMin: 4 });
    await seedBlast(prisma, w, { key: 'other', workspaceId: w.ws2, startedAt: ago(5), recipients: [{ email: 'z1@co.example.com', status: 'BOUNCED' }], groups: [{ seq: 1, status: 'SENT', recipientCount: 1, sentAt: ago(4) }] });
  }, 120_000);

  afterAll(async () => {
    await w?.cleanup();
    await prisma.$disconnect();
  });

  it('each channel is judged on its own sends; the total adds them up', async () => {
    const d = await dm.deliverabilityByChannel(scope(), { from }, { includeRecruiter: true });
    const by = Object.fromEntries(d.channels.map((c) => [c.channel, c]));
    expect(by.campaign).toMatchObject({ messages: 9, sent: 9, bounced: 2, delivered: 7, unsubscribed: 1, unit: 'emails' });
    expect(by['quick-send']).toMatchObject({ messages: 4, sent: 4, bounced: 1, delivered: 3, unsubscribed: 1 });
    expect(by.recruiter).toMatchObject({ messages: 1, sent: 6, bounced: 2, delivered: 4, unsubscribed: 1, unit: 'recruiters', opened: null });
    expect(by.campaign!.bounceRate.rate).toBeCloseTo(2 / 9, 10);
    expect(by.campaign!.unsubscribeRate.rate).toBeCloseTo(1 / 7, 10);
    expect(by.campaign!.opened).toEqual({ count: 1, of: 7, rate: 1 / 7 });     // the 10-second open is a scanner
    expect(by.recruiter!.bounceRate.rate).toBeCloseTo(2 / 6, 10);
    expect(by.recruiter!.unsubscribeRate.rate).toBeCloseTo(1 / 4, 10);
    expect(d.total).toMatchObject({ messages: 14, sent: 19, bounced: 5, delivered: 14, unsubscribed: 3 });
    expect(d.total.bounceRate.rate).toBeCloseTo(5 / 19, 10);
  });

  it('equals an independent SQL over the sends of every channel', async () => {
    const [o] = await prisma.$queryRaw<{ sent: number; bounced: number }[]>`
      WITH u AS (
        SELECT 'campaign' AS src, lower(j."toEmail") AS email, j."sentAt" AS at, c."workspaceId" AS ws FROM "EmailJob" j JOIN "Campaign" c ON c.id = j."campaignId"
          WHERE j.status = 'SENT' AND j."sentAt" >= ${from}::timestamptz AT TIME ZONE 'UTC' AND c."workspaceId" = ${w.ws}
        UNION ALL
        SELECT 'recruiter', lower(r.email), g."sentAt", b."workspaceId" FROM "RecruiterBlastRecipient" r JOIN "RecruiterBlastGroup" g ON g.id = r."groupId" JOIN "RecruiterBlast" b ON b.id = g."blastId"
          WHERE r.status IN ('SENT','BOUNCED') AND g.status = 'SENT' AND g."sentAt" >= ${from}::timestamptz AT TIME ZONE 'UTC' AND b."workspaceId" = ${w.ws}
      ),
      -- a recruiter row is bounced by its own status, an email by a bounce suppression of the address from the send onwards
      ub AS (
        SELECT u.src, u.email, u.at,
          CASE WHEN u.src = 'recruiter' THEN EXISTS (SELECT 1 FROM "RecruiterBlastRecipient" rr JOIN "RecruiterBlastGroup" gg ON gg.id = rr."groupId" WHERE lower(rr.email) = u.email AND rr.status = 'BOUNCED' AND gg."sentAt" = u.at)
               ELSE EXISTS (SELECT 1 FROM "EmailSuppression" s WHERE s."workspaceId" = u.ws AND lower(s.email) = u.email AND s.reason = 'BOUNCED' AND s."createdAt" >= u.at) END AS bounced
        FROM u
      )
      SELECT count(*)::int AS sent, count(*) FILTER (WHERE bounced)::int AS bounced FROM ub`;
    const d = await dm.deliverabilityByChannel(scope(), { from }, { includeRecruiter: true });
    expect(d.total).toMatchObject({ sent: o!.sent, bounced: o!.bounced });
  });

  it('every number opens the rows it counted', async () => {
    expect((await drill('emails-sent', { channel: 'CAMPAIGN', outcome: 'sent' })).total).toBe(9);
    expect((await drill('emails-sent', { channel: 'CAMPAIGN', outcome: 'bounced' })).total).toBe(2);
    expect((await drill('emails-sent', { channel: 'CAMPAIGN', outcome: 'unsubscribed' })).total).toBe(1);
    expect((await drill('emails-sent', { channel: 'QUICK_SEND', outcome: 'bounced' })).total).toBe(1);
    expect((await drill('emails-sent', { outcome: 'opened' })).total).toBe(1);
    expect((await drill('recruiter-emails-sent', { view: 'all' })).total).toBe(6);
    expect((await drill('recruiter-emails-sent', { view: 'bounced' })).total).toBe(2);
    expect((await drill('recruiter-emails-sent', { view: 'delivered' })).total).toBe(4);
    await expect(drill('recruiter-emails-sent', { view: 'all' }, false)).rejects.toMatchObject({ status: 403 });
  });

  it('Recruiter Bulk Send is left out for anyone who is not an admin', async () => {
    const d = await dm.deliverabilityByChannel(scope(), { from }, { includeRecruiter: false });
    expect(d.channels.map((c) => c.channel)).toEqual(['campaign', 'quick-send']);
    expect(d.total).toMatchObject({ messages: 13, sent: 13 });
  });

  it('the Reports sending numbers equal the send ledger for the same scope and window', async () => {
    const to = new Date(now.getTime() + hours(1));
    const l = await ledger.ledgerReport({ organizationId: w.orgId, workspaceIds: [w.ws], from, to, status: 'SENT', sources: ['CAMPAIGN', 'QUICK_SEND', 'RECRUITER'] });
    const d = await dm.deliverabilityByChannel(scope(), { from, to }, { includeRecruiter: true });
    const src = Object.fromEntries(l.bySource.map((s) => [s.source, s.emails]));
    expect({ campaign: src.CAMPAIGN, quick: src.QUICK_SEND, recruiter: src.RECRUITER }).toEqual({ campaign: 9, quick: 4, recruiter: 1 });
    expect(d.total.messages).toBe(l.totals.emails);
    // the route says the same, with the unit stated per channel
    const res = await reports.GET(new Request(`http://localhost/api/reports?from=${from.toISOString().slice(0, 10)}&to=${now.toISOString().slice(0, 10)}`) as any, {} as any);
    const j = await res.json();
    expect(j.campaigns.emailsSent).toBe(14);
    expect(j.campaigns.channels.map((c: any) => [c.channel, c.messages, c.sent])).toEqual([['campaign', 9, 9], ['quick-send', 4, 4], ['recruiter', 1, 6]]);
    expect(j.campaigns).toMatchObject({ delivered: 10, openRate: 10, bounceRate: 26.3 }); // 1 of 10 delivered campaign and Quick Send emails; 5 of 19 reached in all
  });

  it('the Deliverability route reports the same numbers, per channel', async () => {
    const res = await deliverabilityRoute.GET(new Request('http://localhost/api/deliverability?days=30') as any, {} as any);
    const j = await res.json();
    expect(j).toMatchObject({ scope: 'workspace', messages: 14, sent: 19 });
    expect(j.channels.map((c: any) => [c.channel, c.bounced])).toEqual([['campaign', 2], ['quick-send', 1], ['recruiter', 2]]);
    expect(j.rates.bounce.rate).toBeCloseTo(5 / 19, 10);
    expect(j.rates.unsubscribe.rate).toBeCloseTo(3 / 14, 10);
  });
});
