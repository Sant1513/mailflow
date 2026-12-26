import { beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * Out-of-office answers and follow-ups: an automatic answer never counts as a reply, the day it names is kept, and the follow-up
 * page can leave out recruiters who are still away.
 */
const db = {
  recruiterBlast: { findUnique: vi.fn(async (): Promise<any> => ({ rootBlastId: 'root', workspaceId: 'w1' })), update: vi.fn(async () => ({})) },
  recruiterBlastGroup: { findMany: vi.fn(async (): Promise<any[]> => []) },
  recruiterBlastRecipient: { findMany: vi.fn(), updateMany: vi.fn(async () => ({ count: 1 })), deleteMany: vi.fn(async () => ({ count: 0 })), createMany: vi.fn(async () => ({ count: 0 })) },
  emailSuppression: { findMany: vi.fn(async (): Promise<any[]> => []) },
  $transaction: vi.fn(async (fn: (tx: unknown) => unknown) => fn(db)),
};
vi.mock('@/lib/db/client', () => ({ prisma: db }));

const fu = await import('@/lib/recruiterSend/followUp');
const { markRecruiterAutoReply } = await import('@/lib/recruiterSend/replies');

const NOW = new Date('2026-12-26T10:00:00Z');
const t = (d: string) => new Date(d);
const row = (email: string, over: Record<string, unknown> = {}) => ({
  email, name: null, data: null, status: 'SENT', groupId: 'g1', sentAt: t('2026-12-18T09:00:00Z'), repliedAt: null, openCount: 0, openedAt: null,
  autoReplyAt: null, awayUntil: null, blast: { mode: 'BCC' }, ...over,
});

describe('who is away', () => {
  beforeEach(() => vi.clearAllMocks());

  it('marks a recruiter whose out-of-office after the last email names a day still ahead, and nobody else', async () => {
    db.recruiterBlastRecipient.findMany.mockResolvedValueOnce([
      row('away@c.com', { autoReplyAt: t('2026-12-18T09:05:00Z'), awayUntil: t('2027-01-05T00:00:00Z') }),
      // back already: the day has come
      row('back@c.com', { autoReplyAt: t('2026-12-18T09:05:00Z'), awayUntil: t('2026-12-24T00:00:00Z') }),
      // an auto-reply with no day in it
      row('nodate@c.com', { autoReplyAt: t('2026-12-18T09:05:00Z'), awayUntil: null }),
      // the out-of-office answered an EARLIER round; a later email has gone out since, so it says nothing about now
      row('old@c.com', { sentAt: t('2026-12-20T09:00:00Z'), autoReplyAt: t('2026-12-18T09:05:00Z'), awayUntil: t('2027-01-05T00:00:00Z') }),
      row('plain@c.com'),
    ]);
    const list = await fu.chainCandidates('root', null, NOW);
    expect(list.map((c) => [c.email, c.awayUntil ? 'away' : 'here'])).toEqual([['away@c.com', 'away'], ['back@c.com', 'here'], ['nodate@c.com', 'here'], ['old@c.com', 'here'], ['plain@c.com', 'here']]);
    expect(list[0]!.awayUntil).toEqual(t('2027-01-05T00:00:00Z'));
  });

  it('uses the newest automatic answer when a recruiter has more than one', async () => {
    db.recruiterBlastRecipient.findMany.mockResolvedValueOnce([
      row('x@c.com', { autoReplyAt: t('2026-12-18T09:05:00Z'), awayUntil: t('2027-01-05T00:00:00Z') }),
      row('x@c.com', { groupId: 'g2', autoReplyAt: t('2026-12-19T09:05:00Z'), awayUntil: t('2027-01-20T00:00:00Z') }),
    ]);
    expect((await fu.chainCandidates('root', null, NOW))[0]!.awayUntil).toEqual(t('2027-01-20T00:00:00Z'));
  });

  it('an out-of-office is not a reply: the recruiter stays in a "no reply" group', async () => {
    db.recruiterBlastRecipient.findMany.mockResolvedValueOnce([row('away@c.com', { autoReplyAt: t('2026-12-18T09:05:00Z'), awayUntil: t('2027-01-05T00:00:00Z') })]);
    const [c] = await fu.chainCandidates('root', null, NOW);
    expect(c).toMatchObject({ replied: false });
    expect(fu.segmentOf(c!)).toBe('NO_REPLY_UNKNOWN');
  });
});

describe('counts and the audience', () => {
  beforeEach(() => vi.clearAllMocks());
  const person = (over: Record<string, unknown> = {}) => ({ replied: false, opened: null, bounced: false, suppressed: false, awayUntil: null, ...over });
  const list = [person(), person({ opened: true }), person({ awayUntil: t('2027-01-05') }), person({ opened: false, awayUntil: t('2027-01-05') }), person({ bounced: true, awayUntil: t('2027-01-05') }), person({ replied: true })];

  it('counts those who are away apart, and leaves them out of the groups when asked', () => {
    const on = fu.segmentCountsFor(list as never, true);
    expect(on).toMatchObject({ NO_REPLY_UNKNOWN: 1, NO_REPLY_OPENED: 1, NO_REPLY_UNOPENED: 0, REPLIED: 1, bounced: 1, total: 6, away: 2 });
    const off = fu.segmentCountsFor(list as never, false);
    expect(off).toMatchObject({ NO_REPLY_UNKNOWN: 2, NO_REPLY_OPENED: 1, NO_REPLY_UNOPENED: 1, REPLIED: 1, bounced: 1, total: 6, away: 2 });
  });

  it('a bounced recruiter is never "away": they are counted as bounced', () => {
    expect(fu.isAway(person({ bounced: true, awayUntil: t('2027-01-05') }) as never)).toBe(false);
    expect(fu.isAway(person({ awayUntil: t('2027-01-05') }) as never)).toBe(true);
  });

  it('applyAudience puts the away ones on the list only when told not to leave them out', async () => {
    const rows = [row('here@c.com'), row('away@c.com', { autoReplyAt: t('2026-12-18T09:05:00Z'), awayUntil: t('2099-01-05T00:00:00Z') })];
    db.recruiterBlastRecipient.findMany.mockResolvedValue(rows);
    const emails = () => (db.recruiterBlastRecipient.createMany.mock.calls.at(-1) as any)?.[0].data.map((r: { email: string }) => r.email);
    expect(await fu.applyAudience('draft', 'root', ['NO_REPLY_UNKNOWN'])).toBe(2);
    expect(emails()).toEqual(['here@c.com', 'away@c.com']);
    expect(await fu.applyAudience('draft', 'root', ['NO_REPLY_UNKNOWN'], { leaveOutAway: true })).toBe(1);
    expect(emails()).toEqual(['here@c.com']);
  });
});

describe('markRecruiterAutoReply', () => {
  beforeEach(() => vi.clearAllMocks());

  it('keeps the day for an out-of-office, for every round, and never overwrites a newer answer', async () => {
    await markRecruiterAutoReply('round2', 'Priya@C.com', t('2026-12-19T09:00:00Z'), 'OUT_OF_OFFICE', t('2027-01-05T00:00:00Z'));
    expect(db.recruiterBlastRecipient.updateMany).toHaveBeenCalledWith({
      where: { blast: { OR: [{ id: 'root' }, { rootBlastId: 'root' }] }, email: 'priya@c.com', OR: [{ autoReplyAt: null }, { autoReplyAt: { lt: t('2026-12-19T09:00:00Z') } }] },
      data: { autoReplyAt: t('2026-12-19T09:00:00Z'), autoReplyKind: 'OUT_OF_OFFICE', awayUntil: t('2027-01-05T00:00:00Z') },
    });
  });

  it('an auto-reply that is not an out-of-office carries no day, and a reply flag is never touched', async () => {
    await markRecruiterAutoReply('b1', 'x@c.com', t('2026-12-19T09:00:00Z'), 'AUTO_REPLY', t('2027-01-05T00:00:00Z'));
    const call = db.recruiterBlastRecipient.updateMany.mock.calls.at(-1) as any;
    expect(call[0].data).toEqual({ autoReplyAt: t('2026-12-19T09:00:00Z'), autoReplyKind: 'AUTO_REPLY', awayUntil: null });
    expect(call[0].data).not.toHaveProperty('repliedAt');
  });
});
