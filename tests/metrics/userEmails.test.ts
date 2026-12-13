import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { describeDb, days } from './db';
import { seedBlast, seedCampaign, seedEmail, seedWorld, type World } from './seed';

/**
 * ADM-02: the Organization page's "Emails sent" per person is the send ledger (campaigns + Quick Send + Recruiter Bulk Send), its footer is the
 * ledger total, and each number opens the ledger rows it counted. Oracle: P0-ADM-02.
 */
const { prisma } = await import('@/lib/db/client');
const { loadDrill } = await import('@/lib/analytics/drill');
const { emailsSentByUser } = await import('@/lib/metrics/userEmails');
const { userActivityReport } = await import('@/lib/analytics/metrics');
const ledger = await import('@/lib/analytics/sendLedger');

describeDb('emails sent per person = the send ledger', () => {
  let w: World;
  const now = new Date();
  const ago = (d: number) => new Date(now.getTime() - days(d));

  beforeAll(async () => {
    w = await seedWorld(prisma);
    // person 1: 3 campaign emails and 2 Quick Send emails; person 2: only Recruiter Bulk Send (2 Bcc messages to 5 + 3 recruiters), the case that showed 0
    const camp = await seedCampaign(prisma, w);
    for (const who of ['a', 'b', 'c']) await seedEmail(prisma, w, camp, { who, sentAt: ago(2) });
    const quick = await seedCampaign(prisma, w, { quick: true });
    for (const who of ['q1', 'q2']) await seedEmail(prisma, w, quick, { who, sentAt: ago(2) });
    await seedEmail(prisma, w, camp, { who: 'old', sentAt: ago(45) });
    await seedBlast(prisma, w, {
      key: 'p2', createdById: w.otherUserId, startedAt: ago(3),
      recipients: Array.from({ length: 8 }, (_, i) => ({ email: `p${i}@co.example.com`, status: 'SENT' as const })),
      groups: [{ seq: 1, status: 'SENT', recipientCount: 5, sentAt: ago(3) }, { seq: 2, status: 'SENT', recipientCount: 3, sentAt: ago(3) }],
    });
  }, 120_000);

  afterAll(async () => {
    await w?.cleanup();
    await prisma.$disconnect();
  });

  it("counts everything a person launched, including the Recruiter Bulk Send that used to show 0", async () => {
    const r = await emailsSentByUser(w.orgId, { from: ago(30), to: now });
    expect(r.byUser.get(w.userId)).toMatchObject({ emails: 5, bySource: { campaign: 3, quickSend: 2, recruiter: 0, inboxReply: 0 } });
    expect(r.byUser.get(w.otherUserId)).toMatchObject({ emails: 2, bySource: { campaign: 0, quickSend: 0, recruiter: 2, inboxReply: 0 } });
    expect(r.total.emails).toBe(7);
    expect(r.unattributed.emails).toBe(0);
    // the old page formula (campaign emails per creator only) shows person 2 as 0
    const [old] = await prisma.$queryRaw<{ n: number }[]>`SELECT count(*)::int AS n FROM "EmailJob" j JOIN "Campaign" c ON c.id = j."campaignId" WHERE c."createdById" = ${w.otherUserId} AND j.status = 'SENT'`;
    expect(old!.n).toBe(0);
  });

  it('equals the independent SQL of the audit (campaign emails + Recruiter messages per launcher)', async () => {
    const from = ago(30);
    const rows = await prisma.$queryRaw<{ uid: string; n: number }[]>`
      SELECT uid, sum(n)::int AS n FROM (
        SELECT c."createdById" AS uid, count(*) AS n FROM "EmailJob" j JOIN "Campaign" c ON c.id = j."campaignId" WHERE j.status = 'SENT' AND c."organizationId" = ${w.orgId} AND j."sentAt" >= ${from}::timestamptz AT TIME ZONE 'UTC' GROUP BY 1
        UNION ALL
        SELECT b."createdById", count(*) FROM "RecruiterBlastGroup" g JOIN "RecruiterBlast" b ON b.id = g."blastId" WHERE g.status = 'SENT' AND g."recipientCount" > 0 AND b."organizationId" = ${w.orgId} AND g."sentAt" >= ${from}::timestamptz AT TIME ZONE 'UTC' GROUP BY 1
      ) x GROUP BY 1`;
    const r = await emailsSentByUser(w.orgId, { from, to: now });
    for (const row of rows) expect(r.byUser.get(row.uid)?.emails, row.uid).toBe(row.n);
  });

  it('the page, its footer and its drill are the same number', async () => {
    const report = await userActivityReport(w.orgId, 30, now);
    const row = report.rows.find((u) => u.id === w.otherUserId)!;
    expect(row.emailsSent).toBe(2);
    expect(report.emailsTotal).toBe(7);
    expect(report.rows.reduce((t, u) => t + u.emailsSent, 0) + report.emailsUnattributed).toBe(report.emailsTotal);
    const drill = (params: Record<string, string>) => loadDrill({ kind: 'ledger', scope: { organizationId: w.orgId }, organizationId: w.orgId, isSuperAdmin: true, isAdmin: true, page: 1, skip: 0, take: 100, withBody: false, params: new URLSearchParams({ days: '30', only: 'sent', ...params }) });
    expect((await drill({ user: w.otherUserId })).total).toBe(2);
    expect((await drill({ user: w.userId })).total).toBe(5);
    expect((await drill({})).total).toBe(report.emailsTotal);
    // and the ledger's own report says the same total
    const l = await ledger.ledgerReport({ organizationId: w.orgId, from: ago(30), to: now, status: 'SENT' });
    expect(l.totals.emails).toBe(report.emailsTotal);
  });
});
