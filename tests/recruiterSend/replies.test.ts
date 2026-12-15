import { describe, expect, it, vi, beforeEach } from 'vitest';

/**
 * Replies to a Recruiter Bulk Send belong to the admin who sent it — their workspace, assigned to
 * them — not to the owner of the (possibly backup) mailbox that carried it. With BCC every
 * recruiter answers in the SAME Gmail thread, so each recruiter gets their own conversation.
 */
const created: any[] = [];
const notifications: any[] = [];
const tx = {
  conversation: {
    create: vi.fn(async ({ data }: any) => {
      const c = { id: `c${created.length + 1}`, assigneeId: null, recruiterBlastId: null, ...data };
      created.push(c);
      return c;
    }),
    update: vi.fn(),
    deleteMany: vi.fn(),
  },
  conversationMessage: { create: vi.fn(async () => ({ id: 'msg1' })), delete: vi.fn(), findFirst: vi.fn(async () => null) },
  attachment: { deleteMany: vi.fn() },
  record: { updateMany: vi.fn() },
  recipientHistory: { create: vi.fn(), deleteMany: vi.fn() },
  notification: { create: vi.fn(async ({ data }: any) => notifications.push(data)) },
};
const db = {
  conversationMessage: { findUnique: vi.fn(async () => null) },
  conversation: { findUnique: vi.fn(async (_q: any): Promise<any> => null) },
  emailJob: { findFirst: vi.fn(async () => null) },
  recruiterBlastGroup: { findFirst: vi.fn(), findMany: vi.fn() },
  recruiterBlast: { findUnique: vi.fn(async () => ({ rootBlastId: null })) },
  recruiterBlastRecipient: { updateMany: vi.fn(async () => ({ count: 1 })) },
  contact: { upsert: vi.fn(async () => ({ id: 'contact-r' })), updateMany: vi.fn(async () => ({ count: 0 })) },
  user: { findMany: vi.fn(async (_q: any): Promise<any[]> => []) },
  $transaction: vi.fn(async (fn: (t: typeof tx) => unknown) => fn(tx)),
};
vi.mock('@/lib/db/client', () => ({ prisma: db }));
vi.mock('@/lib/ai/context', () => ({ classifyStoredMessage: vi.fn(async () => null) }));
vi.mock('@/lib/ai/triage', () => ({ triageReply: vi.fn() }));
vi.mock('@/lib/webhooks/dispatch', () => ({ dispatchWebhook: vi.fn(async () => undefined) }));
vi.mock('@/lib/email/bounces', () => ({
  parseBounce: vi.fn(() => ({ recipients: ['gone@corp.com'], permanent: true, detail: '550 5.1.1 address not found' })),
  recordHardBounce: vi.fn(async () => undefined),
}));
vi.mock('@/lib/replyRules/apply', () => ({ applyReplyRules: vi.fn() }));
// Matching and suppression of delivery reports are tested in tests/email/ndr.test.ts.
vi.mock('@/lib/email/ndr', () => ({
  applyDeliveryReport: vi.fn(async (): Promise<any[]> => [{ email: 'gone@corp.com', category: 'USER_UNKNOWN', decision: 'SUPPRESS' }]),
  willSuppress: (d: string) => d === 'SUPPRESS' || d === 'SUPPRESS_REPEAT',
}));

const { ingestInboundMessage, RetryLaterError } = await import('@/lib/gmail/ingest');
const { gmailThreadOf, recruiterThreadKey, replyToAddresses } = await import('@/lib/recruiterSend/replies');
const { applyDeliveryReport } = await import('@/lib/email/ndr');

// A teammate's backup mailbox carried the send; the admin (u-admin, workspace w-admin) made it.
const mailbox = { id: 'acc-backup', emailAddress: 'backup@masaischool.com', workspaceId: 'w-teammate', organizationId: 'org1', userId: 'u-teammate' };
const blast = { id: 'b1', organizationId: 'org1', workspaceId: 'w-admin', createdById: 'u-admin' };

function reply(from: string, over: Record<string, unknown> = {}) {
  return {
    gmailMessageId: `g-${from}`,
    gmailThreadId: 'thread-1',
    labelIds: ['INBOX'],
    snippet: 'Interested, please share profiles',
    receivedAt: new Date('2026-11-04T10:00:00Z'),
    sentAt: new Date('2026-11-04T10:00:00Z'),
    from: { email: from, name: 'Priya' },
    to: [{ email: 'placements@masaischool.com', name: null }],
    cc: [],
    subject: 'Re: Hiring partners',
    messageIdHeader: `<${from}>`,
    inReplyTo: '<sent-1@masaischool.com>',
    references: '<sent-1@masaischool.com>',
    htmlBody: null,
    plainTextBody: 'Interested, please share profiles',
    attachments: [],
    headers: {},
    ...over,
  } as any;
}

beforeEach(() => {
  vi.clearAllMocks();
  created.length = 0;
  notifications.length = 0;
  db.recruiterBlastGroup.findFirst.mockResolvedValue({ blast });
  db.user.findMany.mockReset().mockResolvedValue([]);
});

describe('recruiter replies', () => {
  it("open a conversation in the admin's workspace, assigned to the admin, not the mailbox owner", async () => {
    const out = await ingestInboundMessage(mailbox, reply('priya@corp.com'));
    expect(out.status).toBe('STORED');
    expect(created[0]).toMatchObject({
      workspaceId: 'w-admin',
      ownerId: 'u-admin',
      assigneeId: 'u-admin',
      recruiterBlastId: 'b1',
      emailProviderAccountId: 'acc-backup',
      recipientEmail: 'priya@corp.com',
      gmailThreadId: 'thread-1#priya@corp.com',
    });
    expect(db.contact.upsert).toHaveBeenCalledWith(expect.objectContaining({ where: { workspaceId_primaryEmail: { workspaceId: 'w-admin', primaryEmail: 'priya@corp.com' } } }));
    expect(notifications[0]).toMatchObject({ workspaceId: 'w-admin', userId: 'u-admin' });
    expect(db.recruiterBlastRecipient.updateMany).toHaveBeenCalledWith(expect.objectContaining({ where: expect.objectContaining({ blast: { OR: [{ id: 'b1' }, { rootBlastId: 'b1' }] }, email: 'priya@corp.com' }) }));
  });

  it('recognises replies that arrive at the Reply-To mailbox, not only the sending one', async () => {
    const replyToMailbox = { ...mailbox, id: 'acc-admin', emailAddress: 'admin@masaischool.com', workspaceId: 'w-admin', userId: 'u-admin' };
    await ingestInboundMessage(replyToMailbox, reply('priya@corp.com', { gmailThreadId: 'admin-thread-9' }));
    const where = db.recruiterBlastGroup.findFirst.mock.calls[0]?.[0]?.where;
    // Message-ID match across the organization; thread match only within the receiving mailbox.
    expect(where.OR).toEqual([
      { messageIdHeader: { in: ['<sent-1@masaischool.com>', '<sent-1@masaischool.com>'] }, blast: { organizationId: 'org1' } },
      { gmailThreadId: 'admin-thread-9', accountId: 'acc-admin' },
    ]);
    expect(created[0]).toMatchObject({ workspaceId: 'w-admin', assigneeId: 'u-admin', emailProviderAccountId: 'acc-admin', gmailThreadId: 'admin-thread-9#priya@corp.com' });
  });

  it('gives each recruiter in the same BCC thread their own conversation', async () => {
    await ingestInboundMessage(mailbox, reply('priya@corp.com'));
    await ingestInboundMessage(mailbox, reply('rahul@agency.in'));
    expect(created.map((c) => c.gmailThreadId)).toEqual(['thread-1#priya@corp.com', 'thread-1#rahul@agency.in']);
    expect(created.map((c) => c.recipientEmail)).toEqual(['priya@corp.com', 'rahul@agency.in']);
  });

  it("adds a recruiter's later message to their existing conversation", async () => {
    db.conversation.findUnique.mockImplementation(async ({ where }: any) =>
      where.emailProviderAccountId_gmailThreadId.gmailThreadId === 'thread-1#priya@corp.com'
        ? { id: 'c-existing', contactId: 'contact-r', workspaceId: 'w-admin', ownerId: 'u-admin', assigneeId: 'u-admin', recruiterBlastId: 'b1', recipientEmail: 'priya@corp.com' }
        : null,
    );
    const out = await ingestInboundMessage(mailbox, reply('priya@corp.com', { gmailMessageId: 'g2', inReplyTo: null, references: null }));
    expect(out).toMatchObject({ status: 'STORED', conversationId: 'c-existing', created: false });
    expect(created).toHaveLength(0);
    expect(notifications[0]).toMatchObject({ workspaceId: 'w-admin', userId: 'u-admin' });
    db.conversation.findUnique.mockReset().mockResolvedValue(null);
  });

  it("doesn't open conversations for out-of-office answers", async () => {
    const out = await ingestInboundMessage(mailbox, reply('ooo@corp.com', { headers: { 'auto-submitted': 'auto-replied' }, subject: 'Out of office' }));
    expect(out.status).toBe('IGNORED');
    expect(created).toHaveLength(0);
  });

  it("acts on a recruiter bounce (suppress + mark bounced, lib/email/ndr.ts) instead of opening a conversation", async () => {
    const out = await ingestInboundMessage(
      mailbox,
      reply('mailer-daemon@googlemail.com', {
        subject: 'Delivery Status Notification (Failure)',
        headers: { 'x-failed-recipients': 'gone@corp.com' },
        plainTextBody: "Address not found\nYour message wasn't delivered to gone@corp.com because the address couldn't be found.\n550 5.1.1 The email account that you tried to reach does not exist.",
      }),
    );
    expect(out).toMatchObject({ status: 'IGNORED', reason: expect.stringContaining('gone@corp.com USER_UNKNOWN (suppressed)') });
    expect(created).toHaveLength(0);
    const ctx = vi.mocked(applyDeliveryReport).mock.calls[0]![0] as any;
    expect(ctx).toMatchObject({ gmailMessageId: 'g-mailer-daemon@googlemail.com', gmailThreadId: 'thread-1', conversation: null });
    expect(ctx.report.kind).toBe('BOUNCE');
    expect(ctx.report.failures[0]).toMatchObject({ email: 'gone@corp.com', category: 'USER_UNKNOWN', statusCode: '5.1.1' });
    expect(ctx.report.referencedIds).toContain('<sent-1@masaischool.com>');
  });

  it('a recruiter bounce whose handling fails is handed back to the sync to retry, not dropped', async () => {
    vi.mocked(applyDeliveryReport).mockRejectedValueOnce(new Error('P1001 can’t reach database'));
    const errSpy = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    await expect(
      ingestInboundMessage(mailbox, reply('mailer-daemon@googlemail.com', { subject: 'Delivery Status Notification (Failure)' }))
    ).rejects.toBeInstanceOf(RetryLaterError);
    errSpy.mockRestore();
    expect(created).toHaveLength(0);
  });

  it('an unsubscribe email whose suppression fails is handed back to the sync to retry', async () => {
    const errSpy = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    // db has no emailSuppression in this suite, so writing the suppression throws.
    await expect(
      ingestInboundMessage(mailbox, reply('priya@corp.com', { subject: 'Unsubscribe cj-0123456789abcdef', inReplyTo: null, references: null }))
    ).rejects.toBeInstanceOf(RetryLaterError);
    errSpy.mockRestore();
    expect(created).toHaveLength(0);
  });

  it('a bounce in a known conversation is acted on before it is stored: a failure stores nothing, so the next sync retries it', async () => {
    db.conversation.findUnique.mockResolvedValue({ id: 'c-known', contactId: 'contact-1', workspaceId: 'w-teammate', ownerId: 'u-teammate', assigneeId: null, recruiterBlastId: null, recipientEmail: 'gone@corp.com' });
    vi.mocked(applyDeliveryReport).mockRejectedValueOnce(new Error('connection reset'));
    const errSpy = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    await expect(
      ingestInboundMessage(mailbox, reply('mailer-daemon@googlemail.com', { subject: 'Delivery Status Notification (Failure)' }))
    ).rejects.toBeInstanceOf(RetryLaterError);
    errSpy.mockRestore();
    expect(tx.conversationMessage.create).not.toHaveBeenCalled();
    // With the write working, the notice is acted on with the conversation as context, then stored there.
    const out = await ingestInboundMessage(mailbox, reply('mailer-daemon@googlemail.com', { subject: 'Delivery Status Notification (Failure)' }));
    expect(out.status).toBe('STORED');
    expect(vi.mocked(applyDeliveryReport).mock.calls[1]![0]).toMatchObject({ conversation: { workspaceId: 'w-teammate', recipientEmail: 'gone@corp.com' } });
    db.conversation.findUnique.mockReset().mockResolvedValue(null);
  });

  it('an automatic reply saying the recruiter has left the company suppresses them (LEFT_COMPANY), without a conversation', async () => {
    const out = await ingestInboundMessage(
      mailbox,
      reply('ravi@corp.com', {
        headers: { 'auto-submitted': 'auto-replied' },
        subject: 'Automatic reply: Hiring partners',
        plainTextBody: 'Thank you for your email. Ravi is no longer with Corp. Please write to hr@corp.com instead.',
      }),
    );
    expect(out.status).toBe('IGNORED');
    expect(created).toHaveLength(0);
    const ctx = vi.mocked(applyDeliveryReport).mock.calls[0]![0] as any;
    expect(ctx.report.kind).toBe('LEFT_COMPANY');
    expect(ctx.report.failures[0]).toMatchObject({ email: 'ravi@corp.com', category: 'LEFT_COMPANY' });
  });

  it('an ordinary out-of-office is not a left-the-company signal', async () => {
    await ingestInboundMessage(mailbox, reply('ooo2@corp.com', { headers: { 'auto-submitted': 'auto-replied' }, subject: 'Out of office', plainTextBody: 'I am on leave until Monday with limited access to email.' }));
    expect(applyDeliveryReport).not.toHaveBeenCalled();
  });

  it('leaves unrelated mail alone', async () => {
    db.recruiterBlastGroup.findFirst.mockResolvedValue(null);
    const out = await ingestInboundMessage(mailbox, reply('friend@gmail.com', { inReplyTo: null, references: null }));
    expect(out.status).toBe('IGNORED');
  });

  it('replies go back into the real Gmail thread', () => {
    expect(gmailThreadOf(recruiterThreadKey('18c2f0a', 'Priya@Corp.com'))).toBe('18c2f0a');
    expect(gmailThreadOf('18c2f0a')).toBe('18c2f0a');
    expect(gmailThreadOf(null)).toBeNull();
  });
});

/** The Reply-To person is who the replies are for: it is their Inbox and their bell they must show up in. */
describe('recruiter replies assigned to the Reply-To person', () => {
  const manas = { id: 'u-manas', email: 'manas@masaischool.com' };
  const withReplyTo = (replyTo: string | null) => db.recruiterBlastGroup.findFirst.mockResolvedValue({ blast: { ...blast, replyTo } });

  it('parses the addresses out of a Reply-To value', () => {
    expect(replyToAddresses(null)).toEqual([]);
    expect(replyToAddresses('')).toEqual([]);
    expect(replyToAddresses('Manas@MasaiSchool.com')).toEqual(['manas@masaischool.com']);
    expect(replyToAddresses('Manas T <manas@masaischool.com>, "Ops" <ops@masaischool.com>; manas@masaischool.com')).toEqual(['manas@masaischool.com', 'ops@masaischool.com']);
  });

  it("assigns a new conversation to the member named in the Reply-To; workspace and owner stay the admin's", async () => {
    withReplyTo('Manas <Manas@masaischool.com>');
    db.user.findMany.mockResolvedValue([manas]);
    await ingestInboundMessage(mailbox, reply('priya@corp.com'));
    expect(created[0]).toMatchObject({ workspaceId: 'w-admin', ownerId: 'u-admin', assigneeId: 'u-manas', recruiterBlastId: 'b1' });
    // Only active members of the send's organisation count.
    expect(db.user.findMany.mock.calls[0]![0].where).toEqual({ organizationId: 'org1', status: 'ACTIVE', email: { in: ['manas@masaischool.com'], mode: 'insensitive' } });
    // The Reply-To person is told, and so is the admin who made the send.
    expect(notifications.map((n) => n.userId)).toEqual(['u-manas', 'u-admin']);
    expect(notifications.every((n) => n.workspaceId === 'w-admin' && n.type === 'NEW_REPLY')).toBe(true);
  });

  it('keeps it with the admin when the Reply-To is not a member of the organisation', async () => {
    withReplyTo('placementops@partner.example');
    await ingestInboundMessage(mailbox, reply('priya@corp.com'));
    expect(created[0]).toMatchObject({ assigneeId: 'u-admin' });
    expect(notifications.map((n) => n.userId)).toEqual(['u-admin']);
  });

  it("keeps it with the admin when the admin's own address is in the Reply-To", async () => {
    withReplyTo('manas@masaischool.com, admin@masaischool.com');
    db.user.findMany.mockResolvedValue([manas, { id: 'u-admin', email: 'admin@masaischool.com' }]);
    await ingestInboundMessage(mailbox, reply('priya@corp.com'));
    expect(created[0]).toMatchObject({ assigneeId: 'u-admin' });
    expect(notifications.map((n) => n.userId)).toEqual(['u-admin']);
  });

  it('takes the first listed member when several are named', async () => {
    withReplyTo('second@masaischool.com, manas@masaischool.com');
    db.user.findMany.mockResolvedValue([manas, { id: 'u-second', email: 'second@masaischool.com' }]);
    await ingestInboundMessage(mailbox, reply('priya@corp.com'));
    expect(created[0]).toMatchObject({ assigneeId: 'u-second' });
  });

  it('a failed lookup never drops the reply: it goes to the admin', async () => {
    withReplyTo('manas@masaischool.com');
    db.user.findMany.mockRejectedValue(new Error('connection reset'));
    const out = await ingestInboundMessage(mailbox, reply('priya@corp.com'));
    expect(out.status).toBe('STORED');
    expect(created[0]).toMatchObject({ assigneeId: 'u-admin' });
  });

  it('does not look anyone up for a send without a Reply-To', async () => {
    await ingestInboundMessage(mailbox, reply('priya@corp.com'));
    expect(db.user.findMany).not.toHaveBeenCalled();
    expect(created[0]).toMatchObject({ assigneeId: 'u-admin' });
  });

  it("a recruiter's later message stays with whoever the conversation was given to", async () => {
    withReplyTo('manas@masaischool.com');
    db.conversation.findUnique.mockImplementation(async ({ where }: any) =>
      where.emailProviderAccountId_gmailThreadId.gmailThreadId === 'thread-1#priya@corp.com'
        ? { id: 'c-existing', contactId: 'contact-r', workspaceId: 'w-admin', ownerId: 'u-admin', assigneeId: 'u-someone-else', recruiterBlastId: 'b1', recipientEmail: 'priya@corp.com' }
        : null,
    );
    await ingestInboundMessage(mailbox, reply('priya@corp.com', { gmailMessageId: 'g3', inReplyTo: null, references: null }));
    expect(db.user.findMany).not.toHaveBeenCalled();
    expect(created).toHaveLength(0);
    expect(notifications.map((n) => n.userId)).toEqual(['u-someone-else', 'u-admin']);
    db.conversation.findUnique.mockReset().mockResolvedValue(null);
  });
});
