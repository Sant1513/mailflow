import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createHash } from 'node:crypto';

/**
 * The delivery-status receiver is capture only (docs/whatsapp-sender/DESIGN.md, 6.4): it stores what AiSensy sends and does nothing else. These tests
 * pin the safety: a wrong token gets nothing, a huge or non-JSON body is refused, a repeat is stored once, and no send row is ever touched.
 */
const db = {
  whatsAppEvent: { create: vi.fn(), count: vi.fn(), findFirst: vi.fn() },
  whatsAppProvider: { findFirst: vi.fn(), findUnique: vi.fn(), upsert: vi.fn() },
  whatsAppRecipient: { updateMany: vi.fn(), update: vi.fn() },
  whatsAppSend: { updateMany: vi.fn(), update: vi.fn() },
  whatsAppOptOut: { create: vi.fn(), upsert: vi.fn() },
};
vi.mock('@/lib/db/client', () => ({ prisma: db }));

const { POST, GET } = await import('@/app/api/webhooks/whatsapp/route');
const { extractMessageId } = await import('@/lib/whatsapp/webhook');

const TOKEN = 'whk_madeUpTokenForTestsOnly1234567890abcdef';
const hash = createHash('sha256').update(TOKEN).digest('hex');
const post = (body: string, token: string | null = TOKEN, headers: Record<string, string> = {}) =>
  POST(new Request(`http://localhost/api/webhooks/whatsapp${token ? `?token=${token}` : ''}`, { method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body }));

beforeEach(() => {
  vi.clearAllMocks();
  db.whatsAppProvider.findFirst.mockImplementation(async (a: { where: { webhookTokenHash?: string } }) => (a.where.webhookTokenHash === hash ? { organizationId: 'o1', webhookTokenHash: hash } : null));
  db.whatsAppEvent.create.mockResolvedValue({});
});

describe('the webhook address', () => {
  it('a missing or wrong token is 401 and stores nothing', async () => {
    expect((await post('{}', null)).status).toBe(401);
    expect((await post('{}', 'whk_wrong')).status).toBe(401);
    expect((await GET(new Request('http://localhost/api/webhooks/whatsapp?token=whk_wrong'))).status).toBe(401);
    expect(db.whatsAppEvent.create).not.toHaveBeenCalled();
  });

  it('only the hash of the token is looked up, never the token itself', async () => {
    await post('{"id":"m1"}');
    const where = db.whatsAppProvider.findFirst.mock.calls[0]![0].where;
    expect(JSON.stringify(where)).toContain(hash);
    expect(JSON.stringify(where)).not.toContain(TOKEN);
  });

  it('a valid GET (address check) answers 200 and does nothing', async () => {
    expect((await GET(new Request(`http://localhost/api/webhooks/whatsapp?token=${TOKEN}`))).status).toBe(200);
    expect(db.whatsAppEvent.create).not.toHaveBeenCalled();
  });
});

describe('capturing', () => {
  it('stores the body untouched with a dedupe key, answers 200, and changes nothing else', async () => {
    const body = JSON.stringify({ topic: 'message.status.updated', data: { id: 'wamid.ABC', status: 'delivered' } });
    const res = await post(body);
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ ok: true, stored: true });
    const row = db.whatsAppEvent.create.mock.calls[0]![0].data;
    expect(row).toMatchObject({ organizationId: 'o1', providerMessageId: 'wamid.ABC', kind: 'UNKNOWN', raw: JSON.parse(body) });
    expect(row.dedupeKey).toBe(`o1:${createHash('sha256').update(body).digest('hex')}`);
    for (const t of [db.whatsAppRecipient.updateMany, db.whatsAppRecipient.update, db.whatsAppSend.updateMany, db.whatsAppSend.update, db.whatsAppOptOut.create, db.whatsAppOptOut.upsert]) {
      expect(t).not.toHaveBeenCalled();
    }
  });

  it('a repeated delivery is stored once and still answers 200', async () => {
    const { Prisma } = await import('@prisma/client');
    db.whatsAppEvent.create.mockRejectedValueOnce(new Prisma.PrismaClientKnownRequestError('dup', { code: 'P2002', clientVersion: 'x' }));
    const res = await post('{"a":1}');
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ ok: true, stored: false });
  });

  it('refuses a body that is not JSON (400) or too big (413)', async () => {
    expect((await post('not json')).status).toBe(400);
    expect((await post('x'.repeat(300 * 1024))).status).toBe(413);
    expect((await post('{}', TOKEN, { 'content-length': String(10 * 1024 * 1024) })).status).toBe(413);
    expect(db.whatsAppEvent.create).not.toHaveBeenCalled();
  });
});

describe('extractMessageId', () => {
  it('finds an id in the usual places and ignores nonsense', () => {
    expect(extractMessageId({ submitted_message_id: 'a' })).toBe('a');
    expect(extractMessageId({ data: { messageId: 'b' } })).toBe('b');
    expect(extractMessageId({ message: { id: 'c' } })).toBe('c');
    expect(extractMessageId({ id: 12 })).toBeNull();
    expect(extractMessageId({ id: 'x'.repeat(500) })).toBeNull();
    expect(extractMessageId(null)).toBeNull();
    expect(extractMessageId('text')).toBeNull();
  });
});
