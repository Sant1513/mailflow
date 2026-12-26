import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Prisma } from '@prisma/client';
import { hasScratch, resetAll, scratchPrisma } from './scratchDb';
import { seedBlast, seedWorld, type World } from '../metrics/seed';

/**
 * The follow-up nudge and the out-of-office columns on a real (scratch) Postgres, because their SQL and the new columns are
 * invisible to the unit tests (which mock the database).
 *
 * Sends (all finished, first emails unless said):
 *   due       finished 6 days ago, 4 delivered, 1 wrote back          -> due, 3 have not replied
 *   fresh     finished 2 days ago                                     -> too early
 *   stale     finished 40 days ago                                    -> too late to nag
 *   followed  finished 8 days ago and already has a follow-up         -> done
 *   allback   finished 6 days ago, every delivered recruiter replied  -> nobody to remind
 */
describe.skipIf(!hasScratch)('Follow-up due and out-of-office (scratch database)', () => {
  let prisma: Awaited<ReturnType<typeof scratchPrisma>>;
  let w: World;
  let due = '';
  let fresh = '';
  let stale = '';
  let followed = '';
  let allback = '';
  const now = new Date();
  const DAY = 86_400_000;
  let due_: typeof import('@/lib/recruiterSend/followUpDue');
  let fu: typeof import('@/lib/recruiterSend/followUp');
  let replies: typeof import('@/lib/recruiterSend/replies');

  const rc = (n: string, status: 'SENT' | 'BOUNCED' | 'SKIPPED' = 'SENT', repliedAt?: Date) => ({ email: `${n}@co.example.com`, status, ...(repliedAt ? { repliedAt } : {}) });
  const ago = (days: number) => new Date(now.getTime() - days * DAY);

  beforeAll(async () => {
    prisma = await scratchPrisma();
    await resetAll(prisma);
    due_ = await import('@/lib/recruiterSend/followUpDue');
    fu = await import('@/lib/recruiterSend/followUp');
    replies = await import('@/lib/recruiterSend/replies');
    w = await seedWorld(prisma);
    const send = (key: string, finished: number, recipients: ReturnType<typeof rc>[]) =>
      seedBlast(prisma, w, { key, mode: 'INDIVIDUAL', startedAt: ago(finished + 0.1), recipients: recipients.map((r) => ({ ...r, sentAt: ago(finished) })), groups: [{ seq: 1, status: 'SENT', recipientCount: recipients.length, sentAt: ago(finished) }] });
    due = await send('due', 6, [rc('d1', 'SENT', ago(5)), rc('d2'), rc('d3'), rc('d4')]);
    fresh = await send('fresh', 2, [rc('f1'), rc('f2')]);
    stale = await send('stale', 40, [rc('s1'), rc('s2')]);
    followed = await send('followed', 8, [rc('p1'), rc('p2')]);
    allback = await send('allback', 6, [rc('a1', 'SENT', ago(5)), rc('a2', 'SENT', ago(5))]);
    await seedBlast(prisma, w, { key: 'followedchild', mode: 'INDIVIDUAL', startedAt: ago(1), parent: { id: followed, rootId: followed, round: 2 }, recipients: [rc('p1'), rc('p2')], groups: [{ seq: 1, status: 'SENT', recipientCount: 2, sentAt: ago(1) }] });
    for (const [id, days] of [[due, 6], [fresh, 2], [stale, 40], [followed, 8], [allback, 6]] as const) {
      await prisma.recruiterBlast.update({ where: { id }, data: { completedAt: ago(days) } });
    }
  }, 120_000);

  afterAll(async () => {
    await w?.cleanup();
    await prisma?.$disconnect();
  });

  const scope = (orgId: string) => Prisma.sql`b."organizationId" = ${orgId}`;
  const mailboxes = () => ({ workspaceId: { in: [w.ws, w.ws2] } });

  it('lists only the finished first email that is 4 to 30 days old, has no follow-up and still has recruiters who have not replied', async () => {
    const list = await due_.dueFollowUpSends(scope(w.orgId), mailboxes(), now);
    expect(list.map((s) => s.id)).toEqual([due]);
    expect(list[0]).toMatchObject({ sent: 4, replied: 1, notReplied: 3, daysSince: 6 });
    expect([fresh, stale, followed, allback].some((id) => list.some((s) => s.id === id))).toBe(false);
  });

  it('respects the scope: another organisation sees nothing', async () => {
    expect(await due_.dueFollowUpSends(scope('another-org'), mailboxes(), now)).toEqual([]);
  });

  it('stores an out-of-office on every row of the recruiter and leaves "replied" alone', async () => {
    const until = new Date(now.getTime() + 9 * DAY);
    await replies.markRecruiterAutoReply(due, 'D2@co.example.com', ago(1), 'OUT_OF_OFFICE', until);
    await replies.markRecruiterAutoReply(due, 'd3@co.example.com', ago(1), 'AUTO_REPLY', null);
    const rows = await prisma.recruiterBlastRecipient.findMany({ where: { blastId: due, email: { in: ['d2@co.example.com', 'd3@co.example.com'] } }, orderBy: { email: 'asc' } });
    expect(rows.map((r) => [r.autoReplyKind, r.awayUntil?.getTime() ?? null, r.repliedAt])).toEqual([['OUT_OF_OFFICE', until.getTime(), null], ['AUTO_REPLY', null, null]]);
  });

  it('marks as away only a recruiter whose out-of-office came after the last email and whose day is still ahead', async () => {
    const list = await fu.chainCandidates(due, null, now);
    const by = Object.fromEntries(list.map((c) => [c.email, c]));
    expect(by['d2@co.example.com']!.awayUntil).toBeInstanceOf(Date);
    expect(by['d2@co.example.com']!.replied).toBe(false);
    expect(by['d3@co.example.com']!.awayUntil).toBeNull(); // an automatic answer without a date
    expect(by['d4@co.example.com']!.awayUntil).toBeNull();
    const counts = fu.segmentCountsFor(list, true);
    expect(counts.away).toBe(1);
    expect(fu.segmentCountsFor(list, false).away).toBe(1);
    // left out: d2 is not in the groups when away recruiters are left out, and is when they are not
    expect(counts.total).toBe(fu.segmentCountsFor(list, false).total);
  });

  it('forgets an out-of-office whose day has passed, or that answered an earlier email', async () => {
    const later = new Date(now.getTime() + 12 * DAY);
    expect((await fu.chainCandidates(due, null, later)).find((c) => c.email === 'd2@co.example.com')!.awayUntil).toBeNull();
    await replies.markRecruiterAutoReply(due, 'd4@co.example.com', ago(30), 'OUT_OF_OFFICE', new Date(now.getTime() + 9 * DAY));
    expect((await fu.chainCandidates(due, null, now)).find((c) => c.email === 'd4@co.example.com')!.awayUntil).toBeNull();
  });
});
