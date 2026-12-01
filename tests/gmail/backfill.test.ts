import { describe, expect, it, vi, beforeEach } from 'vitest';

/**
 * Bringing in replies a mailbox never synced (lib/gmail/backfill.ts): it reads the INBOX from a moment, works through it in
 * windows, never touches a working history cursor, and gives a mailbox without one the profile's history id read BEFORE it listed.
 */
const db = { emailProviderAccount: { update: vi.fn().mockResolvedValue({}) } };
vi.mock('@/lib/db/client', () => ({ prisma: db }));

class GmailHistoryGone extends Error {}
const syncAccount = vi.fn();
vi.mock('@/lib/gmail/sync', () => ({ GmailHistoryGone, gmailSourceFor: vi.fn(), syncAccount }));

const { backfillMailbox } = await import('@/lib/gmail/backfill');

const mk = (n: number) => Array.from({ length: n }, (_, i) => ({ messageId: `m${i}`, threadId: `t${i}`, labelIds: null }));
function source(over: Record<string, unknown> = {}) {
  return {
    getProfileHistoryId: vi.fn().mockResolvedValue('5000'),
    listInboxSince: vi.fn().mockResolvedValue(mk(450)),
    listHistory: vi.fn().mockResolvedValue({ entries: [], historyId: '5000' }),
    ...over,
  } as any;
}
const result = (over: Record<string, unknown> = {}) => ({ listed: 0, fetched: 1, stored: 1, duplicates: 0, ignored: 2, outbound: 0, errors: [], ...over });

beforeEach(() => {
  vi.clearAllMocks();
  syncAccount.mockResolvedValue(result());
});

describe('backfillMailbox', () => {
  it('works through the inbox in windows, quietly, without moving the history cursor itself', async () => {
    const s = source();
    const r = await backfillMailbox({ id: 'a1', emailAddress: 'x@y.com', gmailHistoryId: '100' } as any, { sinceMs: 1_000_000, source: s, windowSize: 200 });
    expect(s.listInboxSince).toHaveBeenCalledWith(1_000_000, 20_000, undefined);
    expect(r.capped).toBe(false);
    expect(syncAccount).toHaveBeenCalledTimes(3); // 200 + 200 + 50
    for (const call of syncAccount.mock.calls) expect(call[2]).toMatchObject({ quiet: true, dryRun: undefined });
    expect(syncAccount.mock.calls.map((c) => c[2].entries.length)).toEqual([200, 200, 50]);
    expect(r.listed).toBe(450);
    expect(r.stored).toBe(3);
  });

  it('gives a mailbox with no cursor the profile history id it read BEFORE listing', async () => {
    const order: string[] = [];
    const s = source({
      getProfileHistoryId: vi.fn(async () => { order.push('profile'); return '5000'; }),
      listInboxSince: vi.fn(async () => { order.push('list'); return mk(3); }),
    });
    const r = await backfillMailbox({ id: 'a1', emailAddress: 'x@y.com', gmailHistoryId: null } as any, { sinceMs: 1, source: s });
    expect(order).toEqual(['profile', 'list']);
    expect(r.cursorSet).toBe(true);
    expect(db.emailProviderAccount.update).toHaveBeenCalledWith({ where: { id: 'a1' }, data: expect.objectContaining({ gmailHistoryId: '5000', syncStuckSince: null }) });
  });

  it('also replaces a cursor whose history Gmail no longer keeps', async () => {
    const s = source({ listHistory: vi.fn().mockRejectedValue(new GmailHistoryGone()) });
    const r = await backfillMailbox({ id: 'a1', emailAddress: 'x@y.com', gmailHistoryId: '100' } as any, { sinceMs: 1, source: s });
    expect(r.cursorSet).toBe(true);
  });

  it('leaves a working cursor alone', async () => {
    const r = await backfillMailbox({ id: 'a1', emailAddress: 'x@y.com', gmailHistoryId: '100' } as any, { sinceMs: 1, source: source() });
    expect(r.cursorSet).toBe(false);
    // only the reply scan's mark moves; the working history cursor is untouched
    expect(db.emailProviderAccount.update).toHaveBeenCalledTimes(1);
    expect(db.emailProviderAccount.update.mock.calls[0]![0].data).toEqual({ replyScanAt: expect.any(Date), replyScanError: null });
  });

  it('hands over to the reply scan from the moment it listed', async () => {
    await backfillMailbox({ id: 'a1', emailAddress: 'x@y.com', gmailHistoryId: null } as any, { sinceMs: 1, source: source({ listInboxSince: vi.fn().mockResolvedValue(mk(3)) }) });
    const marks = db.emailProviderAccount.update.mock.calls.map((c) => c[0].data);
    expect(marks.some((d: any) => d.replyScanAt instanceof Date)).toBe(true);
    expect(marks.some((d: any) => d.gmailHistoryId === '5000')).toBe(true);
  });

  it('gives no cursor when something failed, so the next run still has the gap to cover', async () => {
    syncAccount.mockResolvedValue(result({ errors: ['m1: Backend Error'] }));
    const r = await backfillMailbox({ id: 'a1', emailAddress: 'x@y.com', gmailHistoryId: null } as any, { sinceMs: 1, source: source({ listInboxSince: vi.fn().mockResolvedValue(mk(3)) }) });
    expect(r.cursorSet).toBe(false);
    expect(r.errors).toEqual(['m1: Backend Error']);
    expect(db.emailProviderAccount.update).not.toHaveBeenCalled();
  });

  it('says so when a mailbox has more mail than one run reads (the oldest part was not read)', async () => {
    const r = await backfillMailbox({ id: 'a1', emailAddress: 'x@y.com', gmailHistoryId: '100' } as any, { sinceMs: 1, maxMessages: 3, source: source({ listInboxSince: vi.fn().mockResolvedValue(mk(3)) }) });
    expect(r.capped).toBe(true);
  });

  it('a date slice (untilMs) reads only that period and moves neither the mark nor the cursor', async () => {
    const s = source({ listInboxSince: vi.fn().mockResolvedValue(mk(3)) });
    const r = await backfillMailbox({ id: 'a1', emailAddress: 'x@y.com', gmailHistoryId: null } as any, { sinceMs: 1_000, untilMs: 9_000, source: s });
    expect(s.listInboxSince).toHaveBeenCalledWith(1_000, 20_000, 9_000);
    expect(r.stored).toBe(1);
    expect(r.cursorSet).toBe(false);
    expect(db.emailProviderAccount.update).not.toHaveBeenCalled();
  });

  it('a dry run reports what it read and changes nothing', async () => {
    syncAccount.mockResolvedValue(result({ stored: 0, preview: [{ gmailMessageId: 'm0', from: 'hr@acme.com', subject: 'Re: x', at: new Date(), classification: 'HUMAN_REPLY' }] }));
    const r = await backfillMailbox({ id: 'a1', emailAddress: 'x@y.com', gmailHistoryId: null } as any, { sinceMs: 1, source: source({ listInboxSince: vi.fn().mockResolvedValue(mk(3)) }), dryRun: true });
    expect(syncAccount.mock.calls[0]![2]).toMatchObject({ dryRun: true });
    expect(r.preview).toHaveLength(1);
    expect(r.cursorSet).toBe(false);
    expect(db.emailProviderAccount.update).not.toHaveBeenCalled();
  });
});
