import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { describeDb, days, minutes } from './db';
import { seedCampaign, seedEmail, seedWorld, type World } from './seed';

/**
 * Engagement of campaign and Quick Send emails (lib/metrics/engagement.ts): the open / reply / bounce numbers
 * every dashboard shares. Reconciliation: known counts built into the seed = the metric = an independent SQL
 * of a different shape = the list the drill shows (campaignOutcomeIds).
 */
const { prisma } = await import('@/lib/db/client');
const eng = await import('@/lib/metrics/engagement');
const { rated } = await import('@/lib/metrics/types');

describe('rated() can never exceed 100%', () => {
  it('clamps the numerator to its cohort', () => {
    expect(rated(5, 4)).toEqual({ count: 4, of: 4, rate: 1 });
    expect(rated(0, 0).rate).toBeNull();
    expect(rated(1, 4).rate).toBe(0.25);
  });
});

describeDb('campaign engagement reconciles', () => {
  let w: World;
  const now = new Date();
  const sentAt = new Date(now.getTime() - days(2));
  let main: { id: string; batchId: string; workspaceId: string };
  let quick: { id: string; batchId: string; workspaceId: string };
  let other: { id: string; batchId: string; workspaceId: string };

  beforeAll(async () => {
    w = await seedWorld(prisma);
    main = await seedCampaign(prisma, w);
    quick = await seedCampaign(prisma, w, { quick: true });
    other = await seedCampaign(prisma, w, { workspaceId: w.ws2, createdById: w.otherUserId });
    const e = (spec: Parameters<typeof seedEmail>[3]) => seedEmail(prisma, w, main, spec);
    // main campaign, 10 emails sent 2 days ago:
    await e({ who: 'a1', sentAt });                                                   // delivered, nothing else
    await e({ who: 'a2', sentAt, opens: [[30]] });                                     // only a hit 30 s after sending: a scanner, not an open
    await e({ who: 'a3', sentAt, opens: [[5 * 60]] });                                 // a real open
    await e({ who: 'a4', sentAt, opens: [[10 * 60], [20 * 60], [30 * 60]] });          // three hits, still ONE email opened (never above 100%)
    await e({ who: 'a5', sentAt, opens: [[10 * 60, true]] });                          // flagged automated
    await e({ who: 'a6', sentAt, opens: [[3600]], bouncedAfterMin: 5 });               // opened but the address bounced: neither opened nor delivered
    await e({ who: 'a7', sentAt, opens: [[3600]], reply: 'human' });                   // opened and replied
    await e({ who: 'a8', sentAt, reply: 'human' });                                    // replied without an open (images blocked)
    await e({ who: 'a9', sentAt, reply: 'auto' });                                     // out-of-office: not a reply
    await e({ who: 'a10', sentAt, clicks: [[120]], unsubscribedAfterMin: 30 });        // clicked, then unsubscribed
    await seedEmail(prisma, w, main, { who: 'a11', sentAt, status: 'FAILED' });        // failed: not in the cohort
    await seedEmail(prisma, w, main, { who: 'a12', sentAt: new Date(now.getTime() - days(40)), opens: [[600]] }); // sent long ago: outside a 30-day window
    await seedEmail(prisma, w, quick, { who: 'q1', sentAt, opens: [[900]] });
    await seedEmail(prisma, w, quick, { who: 'q2', sentAt });
    await seedEmail(prisma, w, other, { who: 'o1', sentAt, opens: [[900]] });
  }, 120_000);

  afterAll(async () => {
    await w?.cleanup();
    await prisma.$disconnect();
  });

  const win = () => ({ from: new Date(now.getTime() - days(30)), to: new Date(now.getTime() + minutes(1)) });

  it('counts the campaign cohort the way the definition says', async () => {
    const r = await eng.campaignEngagement({ workspaceId: w.ws }, win(), { campaignId: main.id });
    expect(r.sent).toBe(10);                // a1..a10 (the FAILED and the 40-day-old email are not in the cohort)
    expect(r.bounced).toBe(1);              // a6
    expect(r.delivered).toBe(9);
    expect(r.opened).toBe(3);               // a3, a4, a7 (a2 scanner, a5 automated, a6 bounced)
    expect(r.replied).toBe(2);              // a7, a8 (a9 is an auto-reply)
    expect(r.clicked).toBe(1);              // a10
    expect(r.unsubscribed).toBe(1);         // a10
    expect(r.openRate).toMatchObject({ count: 3, of: 9 });
    expect(r.openRate.rate).toBeCloseTo(3 / 9, 6);
    expect(r.bounceRate).toMatchObject({ count: 1, of: 10 });
    expect(r.replyRate).toMatchObject({ count: 2, of: 9 });
  });

  it('workspace scope = this workspace only, organisation scope = every workspace; Quick Send is a channel', async () => {
    const ws = await eng.campaignEngagement({ workspaceId: w.ws }, win());
    expect(ws.sent).toBe(12);               // 10 campaign + 2 Quick Send
    const org = await eng.campaignEngagement({ organizationId: w.orgId }, win());
    expect(org.sent).toBe(13);              // + the other workspace's email
    expect(org.opened).toBe(ws.opened + 1);
    const q = await eng.campaignEngagement({ workspaceId: w.ws }, win(), { channels: ['QUICK_SEND'] });
    expect(q).toMatchObject({ sent: 2, opened: 1 });
    const c = await eng.campaignEngagement({ workspaceId: w.ws }, win(), { channels: ['CAMPAIGN'] });
    expect(c.sent).toBe(10);
  });

  it('matches an independent SQL written another way (joins and distinct counts, not the cohort CTE)', async () => {
    const [o] = await prisma.$queryRawUnsafe<any[]>(
      `SELECT count(DISTINCT j.id)::int AS sent,
              count(DISTINCT j.id) FILTER (WHERE s.id IS NOT NULL)::int AS bounced,
              count(DISTINCT j.id) FILTER (WHERE s.id IS NULL AND e.id IS NOT NULL)::int AS opened,
              count(DISTINCT j.id) FILTER (WHERE s.id IS NULL AND m.id IS NOT NULL)::int AS replied
       FROM "EmailJob" j
       JOIN "Campaign" c ON c.id = j."campaignId"
       LEFT JOIN "EmailSuppression" s ON s.email = lower(j."toEmail") AND s.reason = 'BOUNCED' AND s."createdAt" >= j."sentAt" AND s."workspaceId" IN (SELECT id FROM "Workspace" WHERE "organizationId" = c."organizationId")
       LEFT JOIN "EmailTrackingEvent" e ON e."emailJobId" = j.id AND e.type = 'OPEN' AND NOT e.automated AND e."createdAt" >= j."sentAt" + interval '60 seconds'
       LEFT JOIN "Conversation" cv ON cv."gmailThreadId" = j."gmailThreadId" AND cv."emailProviderAccountId" = j."emailProviderAccountId"
       LEFT JOIN "ConversationMessage" m ON m."conversationId" = cv.id AND m.direction = 'INBOUND' AND m.classification = 'HUMAN_REPLY'
       WHERE c."workspaceId" = '${w.ws}' AND j.status = 'SENT' AND j."sentAt" >= now() - interval '30 days'`,
    );
    const r = await eng.campaignEngagement({ workspaceId: w.ws }, win());
    expect({ sent: r.sent, bounced: r.bounced, opened: r.opened, replied: r.replied }).toEqual({ sent: o.sent, bounced: o.bounced, opened: o.opened, replied: o.replied });
  });

  it('tile = drill: every outcome lists exactly the emails it counts', async () => {
    const scope = { workspaceId: w.ws };
    const r = await eng.campaignEngagement(scope, win());
    const expected: Record<string, number> = {
      sent: r.sent, bounced: r.bounced, delivered: r.delivered, opened: r.opened, clicked: r.clicked, replied: r.replied, unsubscribed: r.unsubscribed, unopened: r.delivered - r.opened,
    };
    for (const [outcome, count] of Object.entries(expected)) {
      const list = await eng.campaignOutcomeIds(scope, win(), outcome as any, {}, { take: 500 });
      expect(list.total, outcome).toBe(count);
      expect(list.ids.length, outcome).toBe(count);
      expect(new Set(list.ids).size, outcome).toBe(count);
    }
  });

  it('the funnel stages are mutually exclusive and add up to the emails sent', async () => {
    const scope = { workspaceId: w.ws };
    const stages = ['stage:bounced', 'stage:replied', 'stage:opened', 'stage:delivered'] as const;
    const lists = await Promise.all(stages.map((s) => eng.campaignOutcomeIds(scope, win(), s, {}, { take: 500 })));
    const all = lists.flatMap((l) => l.ids);
    const sent = (await eng.campaignEngagement(scope, win())).sent;
    expect(all.length).toBe(sent);
    expect(new Set(all).size).toBe(sent);
  });

  it('per campaign: never above 100%, and a window narrows the cohort by send time', async () => {
    const byCampaign = await eng.campaignEngagementByCampaign([main.id, quick.id]);
    for (const e of byCampaign.values()) {
      for (const rate of [e.openRate, e.clickRate, e.replyRate, e.bounceRate]) if (rate.rate !== null) expect(rate.rate).toBeLessThanOrEqual(1);
    }
    expect(byCampaign.get(main.id)).toMatchObject({ sent: 11 });                       // all time: a12 is sent too
    const hits = await eng.campaignOpenHits([main.id]);
    expect(hits.get(main.id)).toBe(6);                                                  // raw human hits >= 60 s on DELIVERED emails: a3 (1), a4 (3), a7 (1), a12 (1); a6 bounced so its hit is not counted
  });

  it('a campaign whose thread has a human reply lists its conversation', async () => {
    const ids = await eng.repliedConversationIds(main.id);
    expect(ids.length).toBe(2);
  });
});
