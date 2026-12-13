import { beforeEach, describe, expect, it, vi } from 'vitest';

// ADM-04: GET /api/sign/[token] used to flip any request whose expiry had passed to EXPIRED without
// asking whether it was already SIGNED (all 10 signed requests were past expiry; one was corrupted).
// A signed request stays signed; only SENT or VIEWED can expire, and the write re-checks that.
const db = { request: null as Record<string, unknown> | null, expireCount: 1 };
const sync = vi.fn(async () => undefined);

const prisma = {
  signingRequest: {
    findUnique: vi.fn(async () => db.request),
    findMany: vi.fn(async () => []),
    update: vi.fn(async () => ({})),
    updateMany: vi.fn(async () => ({ count: db.expireCount })),
  },
  signingGroup: { findUnique: vi.fn(async () => null) },
  workspace: { findUnique: vi.fn(async () => null) },
};
vi.mock('@/lib/db/client', () => ({ prisma }));
vi.mock('@/lib/documents/pdf', () => ({ generateSignedPdf: vi.fn() }));
vi.mock('@/lib/storage/files', () => ({ attachmentsForEmail: async () => [], pdfBase64: async () => 'cGRm', storePdf: async () => 'x' }));
vi.mock('@/lib/signing/writeback', () => ({ syncSigningStatusToRecord: sync }));
vi.mock('@/lib/audit/log', () => ({ audit: async () => undefined }));
vi.mock('@/lib/email/gmail', () => ({ GmailProvider: class {} }));

const { GET, POST } = await import('@/app/api/sign/[token]/route');

const DAY = 86_400_000;
const base = {
  id: 'r1', title: 'Offer', content: '<p>x</p>', recipientName: 'Asha', recipientEmail: 'a@x.com',
  fieldValues: {}, assignedFields: [], signerOrder: 0, signerRole: null, groupId: null, batchId: null,
  workspaceId: 'w1', sentAt: new Date(Date.now() - 20 * DAY), ccEmails: [], attachments: [], signedPdfData: 'x',
};
const past = new Date(Date.now() - 10 * DAY);
const get = () => GET(new Request('https://mailflow.test/api/sign/tok'), { params: { token: 'tok' } });
const expiryWrites = () => ([...prisma.signingRequest.update.mock.calls, ...prisma.signingRequest.updateMany.mock.calls] as unknown as [{ data?: unknown }][])
  .filter(([a]) => JSON.stringify(a.data).includes('EXPIRED'));

describe('opening a signing link after its expiry date', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    db.expireCount = 1;
  });

  it('keeps a SIGNED request SIGNED and shows it as signed (no write, no Data row rewrite)', async () => {
    db.request = { ...base, status: 'SIGNED', signedAt: new Date(Date.now() - 15 * DAY), expiresAt: past };
    const res = await get();
    expect(res.status).toBe(200);
    expect((await res.json()).status).toBe('SIGNED');
    expect(expiryWrites()).toHaveLength(0);
    expect(sync).not.toHaveBeenCalled();
  });

  it.each(['SENT', 'VIEWED'])('expires an unsigned %s request, only while it is still SENT or VIEWED', async (status) => {
    db.request = { ...base, status, expiresAt: past };
    const res = await get();
    expect(res.status).toBe(410);
    expect(prisma.signingRequest.updateMany).toHaveBeenCalledWith({ where: { id: 'r1', status: { in: ['SENT', 'VIEWED'] } }, data: { status: 'EXPIRED' } });
    expect(sync).toHaveBeenCalledOnce();
  });

  it('does not rewrite the Data row when a signature won the race (conditional write matched nothing)', async () => {
    db.request = { ...base, status: 'VIEWED', expiresAt: past };
    db.expireCount = 0;
    const res = await get();
    expect(res.status).toBe(410);
    expect(sync).not.toHaveBeenCalled();
  });

  it('leaves an already EXPIRED request alone', async () => {
    db.request = { ...base, status: 'EXPIRED', expiresAt: past };
    const res = await get();
    expect(res.status).toBe(410);
    expect(expiryWrites()).toHaveLength(0);
  });

  it('a signed link before expiry still returns the signed state', async () => {
    db.request = { ...base, status: 'SIGNED', signedAt: new Date(), expiresAt: new Date(Date.now() + 5 * DAY) };
    const res = await get();
    expect(res.status).toBe(200);
    expect((await res.json()).status).toBe('SIGNED');
  });

  it('submit after expiry only expires SENT or VIEWED requests', async () => {
    db.request = { ...base, status: 'SENT', expiresAt: past };
    const res = await POST(new Request('https://mailflow.test/api/sign/tok', { method: 'POST', body: '{}' }), { params: { token: 'tok' } });
    expect(res.status).toBe(410);
    expect(prisma.signingRequest.updateMany).toHaveBeenCalledWith({ where: { id: 'r1', status: { in: ['SENT', 'VIEWED'] } }, data: { status: 'EXPIRED' } });
  });
});
