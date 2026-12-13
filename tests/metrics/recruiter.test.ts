import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { describeDb, days, hours } from './db';
import { seedBlast, seedConversation, seedWorld, type World } from './seed';

/**
 * Recruiter Bulk Send in one vocabulary (lib/metrics/recruiter.ts): Accepted / Delivered so far / Bounced / Skipped, thread-based replies
 * credited once to the round before the reply, progress that reaches 100%, and the follow-up panel's bounced count.
 * Each number = the list its drill opens = an independent SQL (docs/dashboard-audit/queries/P0-REC-02, P0-REC-03).
 */
const { prisma } = await import('@/lib/db/client');
const { loadDrill } = await import('@/lib/analytics/drill');
const rec = await import('@/lib/metrics/recruiter');
const followUp = await import('@/lib/recruiterSend/followUp');

describeDb('recruiter numbers reconcile', () => {
  let w: World;
  const now = new Date();
  const t0 = new Date(now.getTime() - days(20));   // the first send starts
  const t1 = new Date(now.getTime() - days(10));   // the follow-up starts
  let root = '';
  let round2 = '';

  const drill = (kind: string, blastId: string, view: string, scope: { organizationId: string } | { workspaceId: string } = { organizationId: '' }) =>
    loadDrill({ kind, scope: 'organizationId' in scope && !scope.organizationId ? { organizationId: w.orgId } : scope, organizationId: w.orgId, isSuperAdmin: true, isAdmin: true, blastId, view, page: 1, skip: 0, take: 100, withBody: false, params: new URLSearchParams({ blastId, view }) });

  beforeAll(async () => {
    w = await seedWorld(prisma);
    const rc = (email: string, status: any) => ({ email, status });
    root = await seedBlast(prisma, w, {
      key: 'root', startedAt: t0,
      recipients: [...['r1', 'r2', 'r3', 'r4', 'r5', 'r6'].map((r) => rc(`${r}@co.example.com`, 'SENT')), rc('r7@co.example.com', 'BOUNCED'), rc('r8@co.example.com', 'SKIPPED'), rc('r9@co.example.com', 'FAILED'), rc('r10@co.example.com', 'QUEUED')],
      groups: [{ seq: 1, status: 'SENT', recipientCount: 7, sentAt: t0 }, { seq: 2, status: 'SENT', recipientCount: 0, sentAt: t0 }, { seq: 3, status: 'PENDING', recipientCount: 1 }],
    });
    round2 = await seedBlast(prisma, w, {
      key: 'round2', startedAt: t1, parent: { id: root, rootId: root, round: 2 },
      recipients: ['r2', 'r3', 'r4'].map((r) => rc(`${r}@co.example.com`, 'SENT')),
      groups: [{ seq: 1, status: 'SENT', recipientCount: 3, sentAt: t1 }],
    });
    // reply conversations (the person wrote 60 minutes after `at`; the thread key is "<gmail thread>#<replier>")
    const reply = (key: string, replier: string, at: Date, blastId: string, kind: 'human' | 'auto-only' = 'human') =>
      seedConversation(prisma, w, { key, status: 'OPEN', kind, blastId, at: new Date(at.getTime() - hours(1)), gmailThreadId: `thr_${key}#${replier}` });
    await reply('c1', 'r1@co.example.com', new Date(t0.getTime() + days(1)), root);          // a recruiter emailed in round 1 answers round 1
    await reply('c2', 'alias@co.example.com', new Date(t0.getTime() + days(2)), root);      // a colleague answers from another address
    await reply('c3', 'r2@co.example.com', new Date(t1.getTime() + days(1)), root);          // stored on the first send, but the answer came after the follow-up: credited to round 2
    await reply('c4', 'r5@co.example.com', new Date(t0.getTime() + days(3)), root, 'auto-only'); // an out-of-office is not a reply
    await reply('c5', 'r3@co.example.com', new Date(t1.getTime() + days(2)), round2);        // stored on round 2
  }, 120_000);

  afterAll(async () => {
    await w?.cleanup();
    await prisma.$disconnect();
  });

  it('Accepted / Delivered so far / Bounced / Skipped / Failed / Waiting say one thing and add up', async () => {
    const c = (await rec.recruiterCountsByBlast([root])).get(root)!;
    expect(c).toMatchObject({ recipients: 10, accepted: 7, delivered: 6, bounced: 1, skipped: 1, failed: 1, waiting: 1 });
    expect(c.accepted + c.skipped + c.failed + c.waiting).toBe(c.recipients);
    expect(c.bounceRate.rate).toBeCloseTo(1 / 7, 10);        // bounced of accepted
    expect(c.opened).toBeNull();                              // a BCC send cannot say who opened
    // the old list said "6 sent / 10": the dashboard formula (groups) said 7; the vocabulary makes both explicit
    const [row] = await prisma.$queryRaw<{ sent: number; bounced: number; accepted: number }[]>`
      SELECT count(*) FILTER (WHERE status = 'SENT')::int AS sent, count(*) FILTER (WHERE status = 'BOUNCED')::int AS bounced, count(*) FILTER (WHERE status IN ('SENT','BOUNCED'))::int AS accepted
      FROM "RecruiterBlastRecipient" WHERE "blastId" = ${root}`;
    expect(row).toEqual({ sent: c.delivered, bounced: c.bounced, accepted: c.accepted });
    for (const [view, n] of [['accepted', 7], ['delivered', 6], ['bounced', 1]] as const) expect((await drill('recruiter-recipients', root, view)).total).toBe(n);
  });

  it('Replies are found by Gmail thread, counted once, and credited to the round before the reply', async () => {
    const counts = await rec.recruiterCountsByBlast([root, round2]);
    expect(counts.get(root)).toMatchObject({ replied: 2, repliedFromOtherAddress: 1 });        // c1, and c2 from an alias
    expect(counts.get(round2)).toMatchObject({ replied: 2, repliedFromOtherAddress: 0 });      // c3 (answered after round 2 began) and c5
    // REC-05: the rounds add up to the chain, nobody is counted twice
    const chain = await prisma.$queryRaw<{ n: number }[]>`
      SELECT count(DISTINCT cv.id)::int AS n FROM "Conversation" cv JOIN "ConversationMessage" m ON m."conversationId" = cv.id AND m.direction = 'INBOUND' AND m.classification = 'HUMAN_REPLY'
      WHERE cv."recruiterBlastId" IN (${root}, ${round2})`;
    expect(counts.get(root)!.replied + counts.get(round2)!.replied).toBe(chain[0]!.n);
    // tile = drill
    expect((await drill('recruiter-recipients', root, 'replied')).total).toBe(2);
    expect((await drill('recruiter-recipients', round2, 'replied')).total).toBe(2);
    const first = await drill('recruiter-recipients', root, 'replied');
    expect(first.rows.filter((r) => r.badge?.text === 'From another address')).toHaveLength(1);
  });

  it('a completed send reads 100%: empty groups are not messages', async () => {
    const m = await rec.recruiterMessageCounts(root);
    expect(m).toEqual({ sent: 1, total: 2, empty: 1 });          // group 2 holds no recruiter; group 3 is still pending
    const done = await seedBlast(prisma, w, { key: 'done', startedAt: t0, recipients: [{ email: 'x1@co.example.com', status: 'SENT' }], groups: [{ seq: 1, status: 'SENT', recipientCount: 1, sentAt: t0 }, { seq: 2, status: 'SENT', recipientCount: 0, sentAt: t0 }] });
    const d = await rec.recruiterMessageCounts(done);
    expect(d.sent).toBe(d.total);                                 // the old "1 / 2" (50%) is now 1 / 1
  });

  it('the window cohort uses the sends started in it, for both the numerator and the denominator', async () => {
    const scope = { organizationId: w.orgId };
    const all = await rec.recruiterEngagement(scope, {}, 'all');
    const first = await rec.recruiterEngagement(scope, {}, 'first');
    const follow = await rec.recruiterEngagement(scope, {}, 'follow-up');
    expect(first.replied + follow.replied).toBe(all.replied);
    expect(follow).toMatchObject({ accepted: 3, delivered: 3, replied: 2 });
    // only the follow-up started in the last 15 days
    const recent = await rec.recruiterEngagement(scope, { from: new Date(now.getTime() - days(15)) }, 'all');
    expect(recent).toMatchObject({ accepted: 3, replied: 2 });
    const cohort = await rec.recruiterReplyCohort(scope, { from: new Date(now.getTime() - days(15)) });
    expect(cohort).toMatchObject({ sent: 3, delivered: 3, replied: 2 });
    expect(cohort.replyRate.rate).toBeCloseTo(2 / 3, 10);
  });

  it('the follow-up panel counts every bounced recruiter, including one that only ever bounced (REC-08)', async () => {
    const list = await followUp.chainCandidates(root);
    const counts = followUp.segmentCounts(list);
    // r7 bounced in round 1 and has no SENT row: it is counted (the panel showed 64 of 760 because such recruiters were dropped)
    expect(counts.bounced).toBe(1);
    expect(list.map((c) => c.email)).toContain('r7@co.example.com');
    const [row] = await prisma.$queryRaw<{ n: number }[]>`
      SELECT count(DISTINCT lower(r.email))::int AS n FROM "RecruiterBlastRecipient" r JOIN "RecruiterBlast" b ON b.id = r."blastId"
      WHERE (b.id = ${root} OR b."rootBlastId" = ${root}) AND r.status = 'BOUNCED'`;
    expect(counts.bounced).toBe(row!.n);
  });
});
