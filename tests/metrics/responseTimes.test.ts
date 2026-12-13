import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { describeDb, days, hours, minutes } from './db';
import { seedConversation, seedWorld, type World } from './seed';
import { summariseResponses, responseRecordOf, type ResponseRecord } from '@/lib/metrics/responseTimes';

/**
 * First response and answer rate on the human-inbound definition (DASH-05, INS-04, INS-08):
 * the first message a PERSON wrote → our next message after it. The oracle is docs/dashboard-audit/queries/P0-DASH-05 (human_inbound_next_out).
 */
const at = (iso: string) => new Date(iso);

describe('summariseResponses (pure)', () => {
  const rec = (mins: number | null, id = 'c'): ResponseRecord => ({ conversationId: id, assigneeId: null, firstHumanInboundAt: at('2026-12-01T10:00:00Z'), firstAnswerAt: mins === null ? null : new Date(at('2026-12-01T10:00:00Z').getTime() + minutes(mins)) });

  it('gives the median, P90 and mean of the answered conversations, with the sample', () => {
    const s = summariseResponses([rec(30), rec(60), rec(120), rec(600), rec(null)]);
    expect(s).toMatchObject({ withHumanInbound: 5, answered: 4, medianMinutes: 60, p90Minutes: 600, meanMinutes: 203 });
    expect(s.answerRate).toEqual({ count: 4, of: 5, rate: 0.8 });
  });

  it('says nothing instead of inventing a number when nobody was answered', () => {
    const s = summariseResponses([rec(null), rec(null)]);
    expect(s).toMatchObject({ withHumanInbound: 2, answered: 0, medianMinutes: null, p90Minutes: null, meanMinutes: null });
    expect(s.answerRate.rate).toBe(0);
    expect(summariseResponses([]).answerRate.rate).toBeNull();
  });

  it("reads a person's first reply, not our own first email, and an answer only after it", () => {
    const msg = (direction: string, classification: string, iso: string) => ({ direction, classification, sentAt: at(iso), receivedAt: direction === 'INBOUND' ? at(iso) : null });
    const r = responseRecordOf('c1', null, [
      msg('OUTBOUND', 'UNKNOWN', '2026-12-01T09:00:00Z'),      // our campaign email: NOT an answer
      msg('INBOUND', 'AUTO_REPLY', '2026-12-01T09:01:00Z'),    // an out-of-office: not a person
      msg('INBOUND', 'HUMAN_REPLY', '2026-12-01T10:00:00Z'),
      msg('OUTBOUND', 'UNKNOWN', '2026-12-01T10:45:00Z'),
    ]);
    expect(r).toMatchObject({ firstHumanInboundAt: at('2026-12-01T10:00:00Z'), firstAnswerAt: at('2026-12-01T10:45:00Z') });
    expect(responseRecordOf('c2', null, [msg('OUTBOUND', 'UNKNOWN', '2026-12-01T09:00:00Z'), msg('INBOUND', 'BOUNCE', '2026-12-01T09:01:00Z')])).toBeNull();
  });
});

const { prisma } = await import('@/lib/db/client');
const { loadDrill } = await import('@/lib/analytics/drill');
const rt = await import('@/lib/metrics/responseTimes');

describeDb('first response reconciles with its drill and an independent SQL', () => {
  let w: World;
  const now = new Date();
  const since = new Date(now.getTime() - days(30));
  const scope = () => ({ workspaceId: w.ws });

  const drill = (view: string, extra: Record<string, string> = {}, kind = 'conversations') =>
    loadDrill({ kind, scope: scope(), organizationId: w.orgId, isSuperAdmin: true, isAdmin: true, since: since.toISOString(), view, page: 1, skip: 0, take: 100, withBody: false, params: new URLSearchParams({ since: since.toISOString(), view, ...extra }) });

  beforeAll(async () => {
    w = await seedWorld(prisma);
    const when = (d: number) => new Date(now.getTime() - days(d));
    // the campaign email goes out first (at), the person writes 60 minutes later, we answer after weAnswerAfterMin
    await seedConversation(prisma, w, { key: 'a', status: 'RESOLVED', kind: 'human', at: when(5), weAnswerAfterMin: 30 });
    await seedConversation(prisma, w, { key: 'b', status: 'OPEN', kind: 'human', at: when(5), weAnswerAfterMin: 120, assigneeId: w.userId });
    await seedConversation(prisma, w, { key: 'c', status: 'CLOSED', kind: 'human', at: when(5), weAnswerAfterMin: 600, assigneeId: w.userId });
    await seedConversation(prisma, w, { key: 'd', status: 'OPEN', kind: 'human', at: when(5) });                                  // a person wrote, nobody answered
    await seedConversation(prisma, w, { key: 'e', status: 'WAITING_FOR_STUDENT', kind: 'auto-only', at: when(5) });              // an out-of-office is not a person
    await seedConversation(prisma, w, { key: 'f', status: 'OPEN', kind: 'reports-only', at: when(5) });                           // a bounce notice is not a person
    await seedConversation(prisma, w, { key: 'g', status: 'RESOLVED', kind: 'human', at: when(60), weAnswerAfterMin: 10 });      // the person wrote 60 days ago: outside the window
    await seedConversation(prisma, w, { key: 'h', status: 'IN_PROGRESS', kind: 'human', at: when(5), weAnswerAfterMin: 60, assigneeId: w.userId });
    await seedConversation(prisma, w, { key: 'x', status: 'OPEN', kind: 'human', at: when(5), weAnswerAfterMin: 5, workspaceId: w.ws2 }); // another workspace
  }, 120_000);

  afterAll(async () => {
    await w?.cleanup();
    await prisma.$disconnect();
  });

  it('the tiles equal an independent SQL (human reply, then our next message)', async () => {
    const [o] = await prisma.$queryRaw<{ n: number; answered: number; median: number; p90: number }[]>`
      SELECT count(*)::int AS n, count(ans)::int AS answered,
        percentile_disc(0.5) WITHIN GROUP (ORDER BY extract(epoch FROM ans - first_in) / 60)::int AS median,
        percentile_disc(0.9) WITHIN GROUP (ORDER BY extract(epoch FROM ans - first_in) / 60)::int AS p90
      FROM (
        SELECT h.t AS first_in,
          (SELECT min(o."sentAt") FROM "ConversationMessage" o WHERE o."conversationId" = cv.id AND o.direction = 'OUTBOUND' AND o."sentAt" > h.t) AS ans
        FROM "Conversation" cv
        CROSS JOIN LATERAL (SELECT min(coalesce(m."receivedAt", m."sentAt")) AS t FROM "ConversationMessage" m WHERE m."conversationId" = cv.id AND m.direction = 'INBOUND' AND m.classification = 'HUMAN_REPLY') h
        WHERE cv."workspaceId" = ${w.ws} AND h.t >= ${since}::timestamptz AT TIME ZONE 'UTC'
      ) x`;
    const s = await rt.responseTimes(scope(), { from: since });
    expect(o).toEqual({ n: 5, answered: 4, median: 60, p90: 600 });
    expect(s).toMatchObject({ withHumanInbound: o!.n, answered: o!.answered, medianMinutes: o!.median, p90Minutes: o!.p90 });
    expect(s.answerRate.rate).toBeCloseTo(4 / 5, 10);
    // the old dashboard rule (our first outbound message overall, which is our own campaign email) finds nobody
    const [old] = await prisma.$queryRaw<{ n: number }[]>`
      SELECT count(*)::int AS n FROM (
        SELECT min(coalesce(m."receivedAt", m."sentAt")) FILTER (WHERE m.direction = 'INBOUND' AND m.classification = 'HUMAN_REPLY') AS first_in, min(m."sentAt") FILTER (WHERE m.direction = 'OUTBOUND') AS first_out
        FROM "ConversationMessage" m JOIN "Conversation" cv ON cv.id = m."conversationId" WHERE cv."workspaceId" = ${w.ws} GROUP BY cv.id
      ) x WHERE first_in IS NOT NULL AND first_out > first_in`;
    expect(old!.n).toBe(0);
  });

  it('each tile opens the conversations it counted', async () => {
    const answered = await drill('responded');
    const unanswered = await drill('unanswered');
    const wrote = await drill('with-inbound');
    const s = await rt.responseTimes(scope(), { from: since });
    expect(answered.total).toBe(s.answered);
    expect(unanswered.total).toBe(s.withHumanInbound - s.answered);
    expect(wrote.total).toBe(s.withHumanInbound);
    expect(answered.rows.map((r) => r.id).sort()).toEqual((await rt.responseConversationIds(scope(), { from: since }, 'answered')).sort());
    // the bounce-only and out-of-office threads, the old reply and the other workspace are not in the sample
    const ids = wrote.rows.map((r) => r.id).join(' ');
    for (const k of ['cv_e_', 'cv_f_', 'cv_g_', 'cv_x_']) expect(ids).not.toContain(k);
  });

  it('an agent row counts their own conversations with the same rule, and the rows add up to the total', async () => {
    const by = await rt.responseTimesByAssignee(scope(), { from: since });
    expect(by).toHaveLength(1);
    expect(by[0]).toMatchObject({ userId: w.userId, withHumanInbound: 3, answered: 3, medianMinutes: 120, p90Minutes: 600 });
    const drilled = await drill('responded', { assigneeId: w.userId }, 'performance');
    expect(drilled.total).toBe(3);
  });

  it("Performance's sample is its own conversations (date range, agent, status), and Open = the Inbox Needs reply list", async () => {
    const p = (view: string, extra: Record<string, string> = {}) => drill(view, extra, 'performance');
    const all = await p('total');
    expect(all.total).toBe(6);                                       // a b c d e h: the bounce-only thread f, the 60-day-old g and the other workspace's x are not listed
    const needs = await p('open');
    const awaiting = await p('awaiting');
    const [inbox] = await prisma.$queryRaw<{ needs: number; awaiting: number }[]>`
      SELECT count(*) FILTER (WHERE status IN ('OPEN','IN_PROGRESS'))::int AS needs, count(*) FILTER (WHERE status = 'WAITING_FOR_STUDENT')::int AS awaiting
      FROM "Conversation" cv WHERE "workspaceId" = ${w.ws} AND NOT (NOT EXISTS (SELECT 1 FROM "ConversationMessage" m WHERE m."conversationId" = cv.id AND m.classification NOT IN ('BOUNCE','DELIVERY_FAILURE')))
        AND "createdAt" >= ${since}::timestamptz AT TIME ZONE 'UTC'`;
    expect(needs.total).toBe(inbox!.needs);
    expect(awaiting.total).toBe(inbox!.awaiting);
    // the answered ones in this range (g was created 60 days ago: outside it)
    expect((await p('responded')).total).toBe(4);
  });
});
