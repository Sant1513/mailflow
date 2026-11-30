import { describe, expect, it, vi, beforeEach } from 'vitest';

/**
 * The sync loop's progress guarantees. A mailbox that hadn't synced for weeks listed ~8,000
 * messages; listing alone used the whole time budget, the run stopped before its first batch,
 * the cursor never moved, and every later run stalled on the same window (2026-11-02).
 */
const db = {
  conversationMessage: { findMany: vi.fn().mockResolvedValue([]) },
  conversation: { findMany: vi.fn().mockResolvedValue([]) },
  emailJob: { findMany: vi.fn().mockResolvedValue([]) },
  contact: { findMany: vi.fn().mockResolvedValue([]) },
  recruiterBlastGroup: { findMany: vi.fn().mockResolvedValue([]) },
  emailProviderAccount: { update: vi.fn().mockResolvedValue({}) },
};
vi.mock('@/lib/db/client', () => ({ prisma: db }));
vi.mock('@/lib/gmail/oauth', () => ({ authorizedClientFor: vi.fn(), markAccountExpired: vi.fn() }));
vi.mock('@/lib/gmail/ingest', () => ({
  ingestInboundMessage: vi.fn().mockResolvedValue({ status: 'STORED' }),
  RetryLaterError: class RetryLaterError extends Error {},
}));

const { syncAccount, isTransientSyncError } = await import('@/lib/gmail/sync');
const { ingestInboundMessage, RetryLaterError } = await import('@/lib/gmail/ingest');

const account = { id: 'acc1', emailAddress: 'me@example.com', workspaceId: 'w1', gmailHistoryId: '100' } as any;

function sourceWith(count: number, listDelayMs = 0) {
  const entries = Array.from({ length: count }, (_, i) => ({
    messageId: `m${i}`,
    threadId: `t${i}`,
    labelIds: ['INBOX'],
    historyRecordId: String(101 + i),
  }));
  return {
    listHistory: vi.fn(async (_start: string, _max?: number) => {
      if (listDelayMs) await new Promise((r) => setTimeout(r, listDelayMs));
      return { entries, historyId: '999' };
    }),
    listRecentInbox: vi.fn(),
    getMessageMetadata: vi.fn(async (_id: string): Promise<any> => ({ threadId: 'tx', labelIds: ['INBOX'], fromEmail: 'stranger@x.com', inReplyTo: null, references: null })),
    getMessage: vi.fn(),
    getProfileHistoryId: vi.fn(),
  };
}

beforeEach(() => vi.clearAllMocks());

describe('Gmail sync progress', () => {
  it('lists the history in windows rather than the whole backlog at once', async () => {
    const source = sourceWith(3);
    await syncAccount(account, source as any);
    const max = source.listHistory.mock.calls[0]?.[1];
    expect(typeof max).toBe('number');
    expect(max).toBeGreaterThan(0);
  });

  it('still finishes one batch and moves the cursor when listing used the whole budget', async () => {
    const source = sourceWith(100, 30);
    const r = await syncAccount(account, source as any, { budgetMs: 10 });
    expect(r.remaining).toBeLessThan(100);
    expect(r.newHistoryId).not.toBeNull();
    expect(db.emailProviderAccount.update).toHaveBeenCalledWith(expect.objectContaining({ data: expect.objectContaining({ gmailHistoryId: r.newHistoryId }) }));
  });

  it('moves the cursor to the end of the window once everything listed is done', async () => {
    const r = await syncAccount(account, sourceWith(5) as any);
    expect(r.remaining).toBe(0);
    expect(r.newHistoryId).toBe('999');
  });

  it('fetches replies in threads started by a Recruiter Bulk Send', async () => {
    db.recruiterBlastGroup.findMany.mockImplementation(async ({ where }: any) =>
      where.OR.some((o: any) => o.gmailThreadId?.in?.includes('t1')) ? [{ gmailThreadId: 't1', messageIdHeader: '<s1>', accountId: 'acc1' }] : [],
    );
    const source = sourceWith(3);
    source.getMessage.mockResolvedValue({ id: 'm1', threadId: 't1', labelIds: ['INBOX'], payload: { headers: [] } });
    await syncAccount(account, source as any);
    expect(source.getMessage).toHaveBeenCalledWith('m1');
    expect(source.getMessage).toHaveBeenCalledTimes(1);
    expect(ingestInboundMessage).toHaveBeenCalledTimes(1);
    db.recruiterBlastGroup.findMany.mockReset().mockResolvedValue([]);
  });

  it('does not fetch our own copies of the bulk emails (SENT, in a recruiter thread), only what arrives in the inbox', async () => {
    db.recruiterBlastGroup.findMany.mockImplementation(async ({ where }: any) =>
      where.OR.some((o: any) => o.gmailThreadId?.in) ? [{ gmailThreadId: 't0', messageIdHeader: '<s0>', accountId: 'acc1' }, { gmailThreadId: 't1', messageIdHeader: '<s1>', accountId: 'acc1' }] : [],
    );
    const source = sourceWith(2);
    // m0: the bulk email itself in thread t0 (SENT); m1: a reply in thread t1 (INBOX)
    source.listHistory.mockResolvedValue({
      entries: [
        { messageId: 'm0', threadId: 't0', labelIds: ['SENT'], historyRecordId: '101' },
        { messageId: 'm1', threadId: 't1', labelIds: ['INBOX', 'UNREAD'], historyRecordId: '102' },
      ],
      historyId: '999',
    });
    source.getMessage.mockImplementation(async (id: string) => ({ id, threadId: id === 'm0' ? 't0' : 't1', labelIds: ['INBOX'], payload: { headers: [] } }));
    const r = await syncAccount(account, source as any);
    expect(source.getMessage).toHaveBeenCalledTimes(1);
    expect(source.getMessage).toHaveBeenCalledWith('m1');
    expect(r.outbound).toBe(1);
    db.recruiterBlastGroup.findMany.mockReset().mockResolvedValue([]);
  });
});

describe('Gmail sync — unsubscribe emails from the Unsubscribe button', () => {
  it('ingests a fresh-thread "Unsubscribe rb-…" from someone who is not a contact (a BCC recruiter)', async () => {
    const source = sourceWith(1);
    source.getMessageMetadata.mockResolvedValue({
      threadId: 'new-thread',
      labelIds: ['INBOX'],
      fromEmail: 'recruiter@company.com',
      inReplyTo: null,
      references: null,
      subject: 'Unsubscribe rb-abcdefgh1234.sig',
    } as any);
    source.getMessage.mockResolvedValue({ id: 'm0', threadId: 'new-thread', labelIds: ['INBOX'], payload: { headers: [] } });
    await syncAccount(account, source as any);
    expect(source.getMessage).toHaveBeenCalledWith('m0');
    expect(ingestInboundMessage).toHaveBeenCalledTimes(1);
  });

  it('a plain "Unsubscribe" from a stranger still has to pass the usual rules', async () => {
    const source = sourceWith(1);
    source.getMessageMetadata.mockResolvedValue({
      threadId: 'new-thread', labelIds: ['INBOX'], fromEmail: 'stranger@x.com', inReplyTo: null, references: null, subject: 'Unsubscribe',
    } as any);
    await syncAccount(account, source as any);
    expect(source.getMessage).not.toHaveBeenCalled();
    expect(ingestInboundMessage).not.toHaveBeenCalled();
  });
});

describe('Gmail sync — the cursor and errors', () => {
  const coded = (id: string) => ({
    threadId: `nt-${id}`, labelIds: ['INBOX'], fromEmail: 'r@company.com', inReplyTo: null, references: null, subject: `Unsubscribe cj-token${id}-12345678`,
  });

  it('holds the cursor before a message that failed for a reason that may pass (Gmail 503)', async () => {
    const source = sourceWith(4); // records 101..104
    source.getMessageMetadata.mockImplementation(async (id: string) => {
      if (id === 'm2') throw Object.assign(new Error('Backend Error'), { code: 503 });
      return coded(id) as any;
    });
    source.getMessage.mockImplementation(async (id: string) => ({ id, threadId: 'x', labelIds: ['INBOX'], payload: { headers: [] } }));
    const r = await syncAccount(account, source as any);
    expect(r.remaining).toBeGreaterThan(0);
    expect(r.newHistoryId).toBe('102'); // m1's record: m2 (record 103) is fetched again next run
  });

  it('holds the cursor when ingest asks to retry (bounce suppression failed)', async () => {
    const source = sourceWith(3);
    source.getMessageMetadata.mockImplementation(async (id: string) => coded(id) as any);
    source.getMessage.mockImplementation(async (id: string) => ({ id, threadId: 'x', labelIds: ['INBOX'], payload: { headers: [] } }));
    vi.mocked(ingestInboundMessage).mockImplementation(async (_a: any, msg: any) => {
      if (msg.gmailMessageId === 'm0') throw new RetryLaterError('db down');
      return { status: 'STORED' } as any;
    });
    const r = await syncAccount(account, source as any);
    // The first message failed: nothing before it in this window, so the stored cursor stays put.
    expect(r.newHistoryId).toBeNull();
    // Only the "stuck since" mark is written; the history cursor is untouched.
    expect(db.emailProviderAccount.update).toHaveBeenCalledTimes(1);
    expect(db.emailProviderAccount.update).toHaveBeenCalledWith({ where: { id: 'acc1' }, data: { syncStuckSince: expect.any(Date) } });
    vi.mocked(ingestInboundMessage).mockReset().mockResolvedValue({ status: 'STORED' } as any);
  });

  it('skips a message that has held the mailbox for more than 6 hours, and clears the mark', async () => {
    const source = sourceWith(3);
    source.getMessageMetadata.mockImplementation(async (id: string) => coded(id) as any);
    source.getMessage.mockImplementation(async (id: string) => ({ id, threadId: 'x', labelIds: ['INBOX'], payload: { headers: [] } }));
    vi.mocked(ingestInboundMessage).mockImplementation(async (_a: any, msg: any) => {
      if (msg.gmailMessageId === 'm0') throw new RetryLaterError('keeps failing');
      return { status: 'STORED' } as any;
    });
    const stuck = { ...account, syncStuckSince: new Date(Date.now() - 7 * 3_600_000) };
    const r = await syncAccount(stuck, source as any);
    expect(r.remaining).toBe(0);
    expect(r.newHistoryId).toBe('999');
    expect(r.errors.some((e) => e.includes('skipped after 6 h'))).toBe(true);
    expect(db.emailProviderAccount.update).toHaveBeenCalledWith({ where: { id: 'acc1' }, data: expect.objectContaining({ gmailHistoryId: '999', syncStuckSince: null }) });
    vi.mocked(ingestInboundMessage).mockReset().mockResolvedValue({ status: 'STORED' } as any);
  });

  it('moves past a message that failed for good, so one bad message never stalls the mailbox', async () => {
    const source = sourceWith(3);
    source.getMessageMetadata.mockImplementation(async (id: string) => {
      if (id === 'm1') throw Object.assign(new Error('Invalid id value'), { code: 400 });
      return coded(id) as any;
    });
    source.getMessage.mockImplementation(async (id: string) => ({ id, threadId: 'x', labelIds: ['INBOX'], payload: { headers: [] } }));
    const r = await syncAccount(account, source as any);
    expect(r.errors).toHaveLength(1);
    expect(r.remaining).toBe(0);
    expect(r.newHistoryId).toBe('999');
  });

  it('counts a copy already stored for another mailbox as a duplicate, with no error, and the cursor advances', async () => {
    const source = sourceWith(2);
    source.getMessageMetadata.mockImplementation(async (id: string) => coded(id) as any);
    source.getMessage.mockImplementation(async (id: string) => ({ id, threadId: 'x', labelIds: ['INBOX'], payload: { headers: [] } }));
    vi.mocked(ingestInboundMessage).mockResolvedValue({ status: 'DUPLICATE_OTHER_MAILBOX', messageId: 'm', conversationId: 'c' } as any);
    const r = await syncAccount(account, source as any);
    expect(r.duplicates).toBe(2);
    expect(r.ignored).toBe(0);
    expect(r.errors).toHaveLength(0);
    expect(r.newHistoryId).toBe('999');
    vi.mocked(ingestInboundMessage).mockReset().mockResolvedValue({ status: 'STORED' } as any);
  });

  it('classifies errors', () => {
    expect(isTransientSyncError(Object.assign(new Error('x'), { code: 429 }))).toBe(true);
    expect(isTransientSyncError(Object.assign(new Error('x'), { response: { status: 502 } }))).toBe(true);
    expect(isTransientSyncError(new Error('Transaction API error: P2028 timed out'))).toBe(true);
    expect(isTransientSyncError(new Error('socket hang up'))).toBe(true);
    expect(isTransientSyncError(Object.assign(new Error('Requested entity was not found.'), { code: 404 }))).toBe(false);
    expect(isTransientSyncError(Object.assign(new Error('Invalid id value'), { code: 400 }))).toBe(false);
  });
});

describe('Gmail sync — bounce / delivery reports', () => {
  const meta = (over: Record<string, unknown>) => ({ threadId: 'new-thread', labelIds: ['INBOX'], inReplyTo: null, references: null, ...over }) as any;

  it('fetches an Office 365 NDR from postmaster@ in a new thread with no In-Reply-To (2026-11-12 miss)', async () => {
    const source = sourceWith(1);
    source.getMessageMetadata.mockResolvedValue(meta({ fromEmail: 'postmaster@atfenix.com', subject: 'Undeliverable: Masai School | Hiring partners', contentType: 'multipart/report; report-type=delivery-status' }));
    source.getMessage.mockResolvedValue({ id: 'm0', threadId: 'new-thread', labelIds: ['INBOX'], payload: { headers: [] } });
    await syncAccount(account, source as any);
    expect(source.getMessage).toHaveBeenCalledWith('m0');
    expect(ingestInboundMessage).toHaveBeenCalledTimes(1);
  });

  it('fetches a Gmail DSN from mailer-daemon@, and one recognised only by "Mail Delivery System" + Auto-Submitted', async () => {
    const source = sourceWith(2);
    source.getMessageMetadata.mockImplementation(async (id: string) =>
      id === 'm0'
        ? meta({ fromEmail: 'mailer-daemon@googlemail.com', subject: 'Delivery Status Notification (Failure)' })
        : meta({ fromEmail: 'noc@isp.example', fromName: 'Mail Delivery System', subject: 'Returned mail: see transcript for details', autoSubmitted: 'auto-generated' }),
    );
    source.getMessage.mockImplementation(async (id: string) => ({ id, threadId: 'new-thread', labelIds: ['INBOX'], payload: { headers: [] } }));
    await syncAccount(account, source as any);
    expect(source.getMessage).toHaveBeenCalledTimes(2);
    expect(ingestInboundMessage).toHaveBeenCalledTimes(2);
  });

  it('still leaves ordinary mail from strangers alone', async () => {
    const source = sourceWith(1);
    source.getMessageMetadata.mockResolvedValue(meta({ fromEmail: 'stranger@x.com', subject: 'Lunch?' }));
    await syncAccount(account, source as any);
    expect(source.getMessage).not.toHaveBeenCalled();
  });
});

/**
 * 2026-12-01: 20+ mailboxes that Recruiter sends go out from never synced (no cursor, lastSyncAt empty), so replies sent
 * to them were never read. A first sync that stopped early left the cursor empty, so every run re-read the same newest
 * messages and never got further.
 */
describe('Gmail sync — a mailbox with no history cursor', () => {
  const noCursor = { ...account, gmailHistoryId: null };
  const scanSource = (count: number) => {
    const s = sourceWith(0);
    s.listRecentInbox.mockResolvedValue({ entries: Array.from({ length: count }, (_, i) => ({ messageId: `m${i}`, threadId: `t${i}`, labelIds: null })), historyId: '777' } as any);
    return s;
  };

  it('takes the profile history id as its cursor even when it stopped early, so the next run reads only what is new', async () => {
    const r = await syncAccount(noCursor, scanSource(100) as any, { maxMessages: 40 });
    expect(r.path).toBe('scan');
    expect(r.remaining).toBeGreaterThan(0);
    expect(r.newHistoryId).toBe('777');
    expect(db.emailProviderAccount.update).toHaveBeenCalledWith(expect.objectContaining({ data: expect.objectContaining({ gmailHistoryId: '777', lastSyncAt: expect.any(Date) }) }));
  });

  it('still holds back when a message has to be retried', async () => {
    const source = scanSource(3);
    source.getMessageMetadata.mockImplementation(async () => {
      throw Object.assign(new Error('Backend Error'), { code: 503 });
    });
    const r = await syncAccount(noCursor, source as any);
    expect(r.newHistoryId).toBeNull();
  });
});

describe('Gmail sync — a backfill window and a dry run', () => {
  const entries = [0, 1, 2].map((i) => ({ messageId: `m${i}`, threadId: `t${i}`, labelIds: null }));

  it('works on the messages it is given, asks Gmail for no history and moves no cursor', async () => {
    const source = sourceWith(0);
    const r = await syncAccount(account, source as any, { entries });
    expect(source.listHistory).not.toHaveBeenCalled();
    expect(source.listRecentInbox).not.toHaveBeenCalled();
    expect(db.emailProviderAccount.update).not.toHaveBeenCalled();
    expect(r.newHistoryId).toBeNull();
  });

  it('stores quietly when asked (no notification, no webhook, no AI)', async () => {
    db.conversation.findMany.mockResolvedValueOnce([{ gmailThreadId: 't0' }]);
    const source = sourceWith(0);
    source.getMessage.mockResolvedValue({ id: 'm0', threadId: 't0', labelIds: ['INBOX'], payload: { headers: [] } });
    await syncAccount(account, source as any, { entries, quiet: true });
    expect(ingestInboundMessage).toHaveBeenCalledWith(account, expect.anything(), { quiet: true });
  });

  it('a dry run reads and classifies what belongs to MailFlow but stores nothing', async () => {
    db.conversation.findMany.mockResolvedValueOnce([{ gmailThreadId: 't0' }]);
    const source = sourceWith(0);
    source.getMessage.mockResolvedValue({
      id: 'm0',
      threadId: 't0',
      labelIds: ['INBOX'],
      payload: { headers: [{ name: 'From', value: 'Recruiter <hr@acme.com>' }, { name: 'Subject', value: 'Re: Hiring' }] },
    });
    const r = await syncAccount(account, source as any, { entries, dryRun: true });
    expect(ingestInboundMessage).not.toHaveBeenCalled();
    expect(db.emailProviderAccount.update).not.toHaveBeenCalled();
    expect(r.preview).toHaveLength(1);
    expect(r.preview?.[0]).toMatchObject({ from: 'hr@acme.com', classification: 'HUMAN_REPLY' });
  });
});
