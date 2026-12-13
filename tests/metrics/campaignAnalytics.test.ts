import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { describeDb, days } from './db';
import { seedCampaign, seedEmail, seedWorld, type World } from './seed';

/**
 * The campaign page's numbers (CAMP-01, CAMP-03, CAMP-04, CAMP-08): replied / bounced / delivered / opened / clicked per delivered email, never above 100%,
 * and each tile equals the rows its drill lists. Oracles: P0-CAMP-01, P0-DASH-03.
 */
const holder = vi.hoisted(() => ({ session: null as any }));
vi.mock('@/lib/auth/session', async (importOriginal) => {
  const real = await importOriginal<typeof import('@/lib/auth/session')>();
  return { ...real, requireSession: vi.fn(async () => holder.session), requireRole: vi.fn(async () => holder.session) };
});
const { prisma } = await import('@/lib/db/client');
const { loadDrill } = await import('@/lib/analytics/drill');
const route = await import('@/app/api/campaigns/[id]/analytics/route');
const { campaignStats } = await import('@/lib/quickSend/stats');
const ledger = await import('@/lib/analytics/sendLedger');

describeDb('campaign analytics reconcile with their drills', () => {
  let w: World;
  let camp: { id: string; batchId: string; workspaceId: string };
  const now = new Date();
  const sent = new Date(now.getTime() - days(3));

  const analytics = async (query = '') => (await route.GET(new Request(`http://localhost/api/campaigns/${camp.id}/analytics${query}`) as any, { params: { id: camp.id } } as any)).json();
  const drill = (kind: string, params: Record<string, string> = {}) =>
    loadDrill({ kind, scope: { workspaceId: w.ws }, organizationId: w.orgId, isSuperAdmin: true, isAdmin: true, campaignId: camp.id, view: params.view, page: 1, skip: 0, take: 200, withBody: false, params: new URLSearchParams({ campaignId: camp.id, ...params }) });

  beforeAll(async () => {
    w = await seedWorld(prisma);
    holder.session = { userId: w.userId, organizationId: w.orgId, workspaceId: w.ws, role: 'ADMIN', viewingAs: null };
    camp = await seedCampaign(prisma, w);
    // 10 sent: 2 bounced (one of them also "opened" by a bounce scanner), 1 opened by a person twice, 1 opened only by a scanner in the first seconds,
    // 1 opened and clicked, 1 replied by a person, 1 out-of-office reply (not a reply), 2 plain delivered, 1 failed
    await seedEmail(prisma, w, camp, { who: 'b1', sentAt: sent, bouncedAfterMin: 4, opens: [[300]] });
    await seedEmail(prisma, w, camp, { who: 'b2', sentAt: sent, bouncedAfterMin: 5 });
    await seedEmail(prisma, w, camp, { who: 'o1', sentAt: sent, opens: [[600], [7200]] });
    await seedEmail(prisma, w, camp, { who: 's1', sentAt: sent, opens: [[5]] });
    await seedEmail(prisma, w, camp, { who: 'oc', sentAt: sent, opens: [[900]], clicks: [[1000]] });
    await seedEmail(prisma, w, camp, { who: 'r1', sentAt: sent, reply: 'human' });
    await seedEmail(prisma, w, camp, { who: 'ooo', sentAt: sent, reply: 'auto' });
    await seedEmail(prisma, w, camp, { who: 'd1', sentAt: sent });
    await seedEmail(prisma, w, camp, { who: 'd2', sentAt: sent });
    await seedEmail(prisma, w, camp, { who: 'f1', sentAt: sent, status: 'FAILED' });
  }, 120_000);

  afterAll(async () => {
    await w?.cleanup();
    await prisma.$disconnect();
  });

  it('counts each email once, of delivered emails, and never above 100%', async () => {
    const { stats } = await analytics();
    expect(stats).toMatchObject({ sent: 9, bounced: 2, delivered: 7, opens: 2, clicks: 1, replied: 1, totalOpens: 3, unopened: 5 });
    expect(stats.openRate).toBeCloseTo(100 * (2 / 7), 0);
    expect(stats.replyRate).toBeCloseTo(100 * (1 / 7), 0);
    expect(stats.bounceRate).toBeCloseTo(100 * (2 / 9), 0);
    for (const k of ['openRate', 'clickRate', 'replyRate', 'bounceRate'] as const) expect(stats[k], k).toBeLessThanOrEqual(100);
    // the old formula: every conversation on the email threads was "replied" (the human and the out-of-office thread both exist: 2 of 9)
    const [old] = await prisma.$queryRaw<{ n: number }[]>`SELECT count(DISTINCT cv.id)::int AS n FROM "EmailJob" j JOIN "Conversation" cv ON cv."gmailThreadId" = j."gmailThreadId" WHERE j."campaignId" = ${camp.id}`;
    expect(old!.n).toBe(2);
  });

  it('each tile opens the emails it counted', async () => {
    const { stats } = await analytics();
    for (const [outcome, n] of [['sent', stats.sent], ['bounced', stats.bounced], ['delivered', stats.delivered], ['opened', stats.opens], ['clicked', stats.clicks], ['replied', stats.replied], ['unopened', stats.unopened]] as const) {
      expect((await drill('emails-sent', { outcome })).total, outcome).toBe(n);
    }
    // Total opens opens the hits it counted, not the scanner's, nor the bounced email's
    expect((await drill('opens')).total).toBe(stats.totalOpens);
    // the replied tab lists the same conversations
    const tab = await analytics('?tab=replied');
    expect(tab.tabData.total).toBe(stats.replied);
    // the read tab = the opened people, the unopened tab = delivered emails nobody opened
    expect((await analytics('?tab=read')).tabData.total).toBe(stats.opens);
    expect((await analytics('?tab=unopened')).tabData.total).toBe(stats.unopened);
  });

  it('Quick Send stats and the send ledger count opens the same way (CAMP-14, INS-03)', async () => {
    const { stats } = await analytics();
    const q = await campaignStats(camp.id);
    expect(q).toMatchObject({ opened: stats.opens, clicked: stats.clicks, replied: stats.replied, bounced: stats.bounced });
    // the ledger's "people who opened": no scanner hit in the first minute, no bounced email
    const opened = await ledger.ledgerOpenTotals({ organizationId: w.orgId, from: new Date(now.getTime() - days(30)), to: new Date(now.getTime() + 3_600_000), status: 'SENT' });
    expect(opened).toEqual({ people: stats.opens, emails: stats.opens });
  });
});
