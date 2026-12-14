import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { describeDb, days, minutes } from './db';
import { seedCampaign, seedConversation, seedEmail, seedSuppression, seedWorld, type World } from './seed';

/**
 * Package B, items 1.2 / 1.3 / 1.4 / 1.5 / 1.10 on the dashboard: every changed tile = the rows its drill lists =
 * an independent SQL of a different shape (the oracles in docs/dashboard-audit/queries/P0-*.sql). Synthetic data only.
 */
const { prisma } = await import('@/lib/db/client');
const { loadDrill } = await import('@/lib/analytics/drill');
const metrics = await import('@/lib/analytics/metrics');
const unsub = await import('@/lib/metrics/unsubscribes');
const convs = await import('@/lib/metrics/conversations');
const replies = await import('@/lib/metrics/replies');
const funnelMod = await import('@/lib/metrics/funnel');
const eng = await import('@/lib/metrics/engagement');

type Scope = { workspaceId: string } | { organizationId: string };

describeDb('dashboard numbers reconcile with their drills', () => {
  let w: World;
  const now = new Date();
  const since = new Date(now.getTime() - days(30));
  const sentAt = new Date(now.getTime() - days(2));
  let main: { id: string; batchId: string; workspaceId: string };

  /** Opens a drill exactly as the dashboard's Drill component asks for it: since = the window start, view / outcome in the params. */
  const drill = async (kind: string, scope: Scope, params: Record<string, string> = {}, windowed = true) => {
    const p = new URLSearchParams({ ...(windowed ? { since: since.toISOString() } : {}), ...params });
    const res = await loadDrill({
      kind, scope, organizationId: w.orgId, isSuperAdmin: true, isAdmin: true, since: windowed ? since.toISOString() : undefined, campaignId: params.campaignId, view: params.view,
      page: 1, skip: 0, take: 100, withBody: false, params: p,
    });
    return res;
  };
  const sql = async <T = Record<string, unknown>>(strings: TemplateStringsArray, ...values: unknown[]) => prisma.$queryRaw<T[]>(strings as any, ...values);

  beforeAll(async () => {
    w = await seedWorld(prisma);
    main = await seedCampaign(prisma, w);

    // ── suppressions (1.2): 3 people unsubscribed, 4 addresses bounced, 1 manual block, 1 old unsubscribe (outside 30 days), 1 in the other workspace
    for (const [i, who] of ['u1', 'u2', 'u3'].entries()) await seedSuppression(prisma, w, { email: `${who}@people.example.com`, reason: 'UNSUBSCRIBED', at: new Date(now.getTime() - days(i + 1)) });
    for (const who of ['b1', 'b2', 'b3', 'b4']) await seedSuppression(prisma, w, { email: `${who}@people.example.com`, reason: 'BOUNCED', at: new Date(now.getTime() - days(3)) });
    await seedSuppression(prisma, w, { email: 'm1@people.example.com', reason: 'MANUAL', at: new Date(now.getTime() - days(3)) });
    await seedSuppression(prisma, w, { email: 'old@people.example.com', reason: 'UNSUBSCRIBED', at: new Date(now.getTime() - days(60)) });
    await seedSuppression(prisma, w, { email: 'other@people.example.com', reason: 'UNSUBSCRIBED', workspaceId: w.ws2, at: new Date(now.getTime() - days(2)) });
    await seedSuppression(prisma, w, { email: 'otherb@people.example.com', reason: 'BOUNCED', workspaceId: w.ws2, at: new Date(now.getTime() - days(2)) });

    // ── conversations (1.5): 2 need a reply (one OPEN, one IN_PROGRESS), 3 await a reply, 2 resolved (1 with a person's reply), 1 bounce-only thread that must not count anywhere
    await seedConversation(prisma, w, { key: 'n1', status: 'OPEN', kind: 'human', unread: true });
    await seedConversation(prisma, w, { key: 'n2', status: 'IN_PROGRESS', kind: 'human' });
    for (const k of ['a1', 'a2', 'a3']) await seedConversation(prisma, w, { key: k, status: 'WAITING_FOR_STUDENT', kind: 'ours-only' });
    await seedConversation(prisma, w, { key: 'r1', status: 'RESOLVED', kind: 'human' });
    await seedConversation(prisma, w, { key: 'r2', status: 'CLOSED', kind: 'ours-only' });
    await seedConversation(prisma, w, { key: 'rp1', status: 'OPEN', kind: 'reports-only', unread: true });
    await seedConversation(prisma, w, { key: 'ow1', status: 'OPEN', kind: 'human', workspaceId: w.ws2 });
    // a Recruiter Bulk Send thread: a person replied (it must not count as a campaign reply)
    await seedConversation(prisma, w, { key: 'rec1', status: 'OPEN', kind: 'human', blastId: 'blast_x' });

    // ── engagement (1.3 / 1.4 / 1.10): 6 emails, 1 bounced, 1 replied (with a human reply in its own thread), 2 opened (one of them the replied one)
    const e = (spec: Parameters<typeof seedEmail>[3]) => seedEmail(prisma, w, main, spec);
    await e({ who: 'e1', sentAt });
    await e({ who: 'e2', sentAt, opens: [[300], [900], [1200]] });
    await e({ who: 'e3', sentAt, opens: [[600]], reply: 'human' });
    await e({ who: 'e4', sentAt, bouncedAfterMin: 3, opens: [[300]] });
    await e({ who: 'e5', sentAt, reply: 'auto' });
    await e({ who: 'e6', sentAt, clicks: [[120]] });
  }, 120_000);

  afterAll(async () => {
    await w?.cleanup();
    await prisma.$disconnect();
  });

  const WS: Scope = { workspaceId: '' };

  // ── 1.2 ───────────────────────────────────────────────────────────────────
  it('Unsubscribes counts only people who opted out; bounced addresses are their own tile; each = its drill = SQL', async () => {
    const scope = { workspaceId: w.ws };
    const win = { from: since };
    const tile = await unsub.unsubscribedCount(scope, win);
    const blocked = await unsub.bouncedAddressesBlockedCount(scope, win);
    expect(tile).toBe(3);                              // u1..u3 (the old one is outside the window, 'other' is another workspace)
    expect(blocked).toBe(5);                           // b1..b4 and e4, the engagement email that bounced (the manual block is neither)
    expect((await drill('suppressions', scope, { view: 'unsubscribed' })).total).toBe(tile);
    expect((await drill('suppressions', scope, { view: 'bounced-blocked' })).total).toBe(blocked);
    // the independent SQL (docs/dashboard-audit/queries/P0-DASH-01 shape)
    const [row] = await sql<{ unsub: number; bounced: number; everything: number }>`
      SELECT count(*) FILTER (WHERE reason = 'UNSUBSCRIBED')::int AS unsub, count(*) FILTER (WHERE reason = 'BOUNCED')::int AS bounced, count(*)::int AS everything
      FROM "EmailSuppression" WHERE "workspaceId" = ${w.ws} AND "createdAt" >= ${since}`;
    expect(row).toEqual({ unsub: tile, bounced: blocked, everything: 9 });
    // the old tile counted everything (9: unsubscribes, bounces and the manual block): the number this replaces
    expect((await drill('suppressions', scope)).total).toBe(9);
  });

  it('the organization scope adds the other workspace, for both tiles', async () => {
    const scope = { organizationId: w.orgId };
    expect(await unsub.unsubscribedCount(scope, { from: since })).toBe(4);
    expect(await unsub.bouncedAddressesBlockedCount(scope, { from: since })).toBe(6);
    expect((await drill('suppressions', scope, { view: 'unsubscribed' })).total).toBe(4);
    expect((await drill('suppressions', scope, { view: 'bounced-blocked' })).total).toBe(6);
  });

  // ── 1.5 ───────────────────────────────────────────────────────────────────
  it('Needs reply / Awaiting reply / Resolved are the same in the tile, the drill and the Inbox list rule', async () => {
    const scope = { workspaceId: w.ws };
    const t = await metrics.totals(scope, new Date(), since);
    expect({ needs: t.openConversations, awaiting: t.awaitingConversations, resolved: t.resolvedConversations }).toEqual({ needs: 5, awaiting: 3, resolved: 2 });
    // 5 = n1, n2, rec1 (a Recruiter thread is still a conversation in the Inbox) and the two engagement emails that got an answer (e3 a person, e5 an out-of-office);
    // the bounce-only thread rp1 is left out
    expect((await drill('conversations', scope, { view: 'needs-reply' }, false)).total).toBe(5);
    expect((await drill('conversations', scope, { view: 'open' }, false)).total).toBe(5);          // the old name now means needs-reply
    expect((await drill('conversations', scope, { view: 'awaiting-reply' }, false)).total).toBe(3);
    expect((await drill('conversations', scope, { view: 'resolved' }, false)).total).toBe(2);
    expect((await drill('conversations', scope, { view: 'unread' }, false)).total).toBe(t.unread);
    expect(t.unread).toBe(1);                                                                         // n1; the bounce-only unread thread rp1 is not an unread conversation
    // independent SQL: statuses and the hidden-thread rule written out by hand
    const [row] = await sql<{ needs: number; awaiting: number; resolved: number }>`
      SELECT count(*) FILTER (WHERE c.status IN ('OPEN','IN_PROGRESS'))::int AS needs,
             count(*) FILTER (WHERE c.status = 'WAITING_FOR_STUDENT')::int AS awaiting,
             count(*) FILTER (WHERE c.status IN ('RESOLVED','CLOSED'))::int AS resolved
      FROM "Conversation" c
      WHERE c."workspaceId" = ${w.ws}
        AND NOT (EXISTS (SELECT 1 FROM "ConversationMessage" m WHERE m."conversationId" = c.id AND m.classification IN ('BOUNCE','DELIVERY_FAILURE'))
                 AND NOT EXISTS (SELECT 1 FROM "ConversationMessage" m WHERE m."conversationId" = c.id AND (m.direction = 'OUTBOUND' OR m.classification NOT IN ('BOUNCE','DELIVERY_FAILURE'))))`;
    expect(row).toEqual({ needs: t.openConversations, awaiting: t.awaitingConversations, resolved: t.resolvedConversations });
    // the old "Open conversations" tile added the first two buckets together: 5 + 3 = 8 here (3,547 in production, of which 137 needed a reply)
    expect(t.openConversations + t.awaitingConversations).toBe(8);
  });

  it('the resolution rate only looks at conversations a person wrote in', async () => {
    const b = await convs.conversationBuckets({ workspaceId: w.ws });
    // people wrote in n1, n2, r1, rec1 and e3; of those only r1 is resolved. Old rate: resolved / everything = 2 / 10
    expect(b.withHumanReply).toBe(5);
    expect(b.resolvedWithHumanReply).toBe(1);
    expect(convs.resolutionRate(b)).toBe(0.2);
  });

  // ── 1.3 ───────────────────────────────────────────────────────────────────
  it('Replies received counts campaign replies only; Recruiter replies are separate; tile = drill', async () => {
    const scope = { workspaceId: w.ws };
    const r = await replies.repliesByChannel(scope, { from: since }, { includeRecruiter: false });
    // campaign-side human reply messages: n1, n2, r1 (conversations) + e3's own thread = 4; rec1 is Recruiter
    expect(r.received.campaign).toBe(4);
    expect((await drill('replies', scope, { channel: 'campaign' })).total).toBe(r.received.campaign);
    expect((await drill('replies', scope, { channel: 'recruiter' })).total).toBe(1);
    expect((await drill('replies', scope, {})).total).toBe(5);       // no channel: both, as the organization page counts
    const [row] = await sql<{ n: number }>`
      SELECT count(*)::int AS n FROM "ConversationMessage" m JOIN "Conversation" c ON c.id = m."conversationId"
      WHERE c."workspaceId" = ${w.ws} AND c."recruiterBlastId" IS NULL AND m.direction = 'INBOUND' AND m.classification = 'HUMAN_REPLY' AND m."receivedAt" >= ${since}`;
    expect(row!.n).toBe(r.received.campaign);
  });

  it('Reply rate = emails that got a reply / delivered emails, never messages / sent', async () => {
    const scope = { workspaceId: w.ws };
    const r = await replies.repliesByChannel(scope, { from: since }, { includeRecruiter: false });
    expect(r.campaign).toMatchObject({ sent: 6, delivered: 5, replied: 1 });          // e4 bounced; e5's out-of-office is not a reply
    expect(r.campaign.replyRate.rate).toBeCloseTo(0.2, 10);                            // 1 of 5 delivered
    expect((await drill('emails-sent', scope, { outcome: 'replied' })).total).toBe(1);
  });

  // ── 1.4 / 1.10 ────────────────────────────────────────────────────────────
  it('Opened / clicked / open rate: per delivered email, tile = campaign table = drill', async () => {
    const scope = { workspaceId: w.ws };
    const stats = await metrics.trackingStats(scope, since);
    expect(stats.delivered).toBe(5);
    expect(stats.uniqueOpens).toBe(2);                 // e2 (three hits, one email) and e3; e4 bounced
    expect(stats.uniqueClicks).toBe(1);                // e6
    expect(stats.openRate).toBe(40);
    expect((await drill('emails-sent', scope, { outcome: 'opened' })).total).toBe(stats.uniqueOpens);
    expect((await drill('emails-sent', scope, { outcome: 'clicked' })).total).toBe(stats.uniqueClicks);
    // the campaign table row, all time
    const [row] = (await metrics.campaignPerformance(scope, 8)).filter((c) => c.id === main.id);
    expect(row).toMatchObject({ sent: 6, delivered: 5, bounced: 1, opens: 2, clicks: 1, replied: 1, totalOpens: 4 });
    expect(row!.openRate).toBe(40);
    expect(row!.openRate!).toBeLessThanOrEqual(100);                                    // the old row said 4 / 6 raw events = 67% and could pass 100
    expect((await drill('emails-sent', scope, { outcome: 'opened', campaignId: main.id }, false)).total).toBe(row!.opens);
    // independent SQL
    const [o] = await sql<{ opened: number; delivered: number }>`
      SELECT count(DISTINCT j.id) FILTER (WHERE EXISTS (SELECT 1 FROM "EmailTrackingEvent" e WHERE e."emailJobId" = j.id AND e.type = 'OPEN' AND e.automated = false AND e."createdAt" >= j."sentAt" + interval '60 seconds'))::int AS opened,
             count(*)::int AS delivered
      FROM "EmailJob" j WHERE j."campaignId" = ${main.id} AND j.status = 'SENT'
        AND lower(j."toEmail") NOT IN (SELECT lower(email) FROM "EmailSuppression" WHERE reason = 'BOUNCED' AND "createdAt" >= j."sentAt")`;
    expect(o).toEqual({ opened: 2, delivered: 5 });
  });

  it('The delivery funnel adds up to emails sent and each slice opens its own emails', async () => {
    const scope = { workspaceId: w.ws };
    const f = await funnelMod.campaignFunnel(scope, { from: since });
    expect(f.sent).toBe(6);
    expect(f.slices.reduce((a, s) => a + s.value, 0)).toBe(6);                          // the old ring (sent + failed + queued + replied) did not
    expect(Object.fromEntries(f.slices.map((s) => [s.key, s.value]))).toEqual({ bounced: 1, replied: 1, opened: 1, delivered: 3 });
    for (const s of f.slices) expect((await drill('emails-sent', scope, { outcome: s.outcome })).total).toBe(s.value);
    // the funnel's emails are exactly the cohort of emails sent
    expect((await eng.campaignEngagement(scope, { from: since })).sent).toBe(f.sent);
  });

  it('the dashboard window start behaves the same as the drill’s `since` (IST-shift safe)', async () => {
    // a send 1 minute either side of the window start is in / out for the tile and the drill alike
    const scope = { workspaceId: w.ws };
    const edge = await seedCampaign(prisma, w, { name: 'Edge' });
    await seedEmail(prisma, w, edge, { who: 'edge-in', sentAt: new Date(since.getTime() + minutes(1)) });
    await seedEmail(prisma, w, edge, { who: 'edge-out', sentAt: new Date(since.getTime() - minutes(1)) });
    const tile = (await eng.campaignEngagement(scope, { from: since }, { campaignId: edge.id })).sent;
    expect(tile).toBe(1);
    expect((await drill('emails-sent', scope, { outcome: 'sent', campaignId: edge.id })).total).toBe(tile);
    void WS;
  });
});
