import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createHash } from 'node:crypto';

/**
 * The delivery-status receiver (docs/whatsapp-sender/DESIGN.md, 6.4). These tests pin the safety: a wrong token gets nothing, a huge or non-JSON
 * body is refused, a repeat is stored once, a body that cannot be read is kept untouched and changes nothing, and a status that can be read
 * only ever moves a matching message forward. The parser is also run on the shapes AiSensy and WhatsApp use (the real AiSensy payload has not
 * been seen yet, see the note in lib/whatsapp/webhook.ts).
 */
const db = {
  whatsAppEvent: { create: vi.fn(), count: vi.fn(), findFirst: vi.fn(), findUnique: vi.fn() },
  whatsAppProvider: { findFirst: vi.fn(), findUnique: vi.fn(), upsert: vi.fn() },
  whatsAppRecipient: { updateMany: vi.fn(), update: vi.fn(), findFirst: vi.fn(), findMany: vi.fn() },
  whatsAppSend: { updateMany: vi.fn(), update: vi.fn() },
  whatsAppOptOut: { create: vi.fn(), upsert: vi.fn() },
};
vi.mock('@/lib/db/client', () => ({ prisma: db }));

const { POST, GET } = await import('@/app/api/webhooks/whatsapp/route');
const { extractMessageId, parseStatusEvents, statusWordOf, canonicalPhone } = await import('@/lib/whatsapp/webhook');

const TOKEN = 'whk_madeUpTokenForTestsOnly1234567890abcdef';
const hash = createHash('sha256').update(TOKEN).digest('hex');
const post = (body: string, token: string | null = TOKEN, headers: Record<string, string> = {}) =>
  POST(new Request(`http://localhost/api/webhooks/whatsapp${token ? `?token=${token}` : ''}`, { method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body }));

const ACCEPTED_AT = new Date(Date.now() - 3600_000);
const rec = (over: Record<string, unknown> = {}) => ({ id: 'r1', sendId: 's1', status: 'ACCEPTED', acceptedAt: ACCEPTED_AT, deliveredAt: null, ...over });

function resetDb() {
  vi.resetAllMocks();
  db.whatsAppProvider.findFirst.mockImplementation(async (a: { where: { webhookTokenHash?: string } }) => (a.where.webhookTokenHash === hash ? { organizationId: 'o1', webhookTokenHash: hash } : null));
  db.whatsAppEvent.create.mockResolvedValue({});
  db.whatsAppEvent.findUnique.mockResolvedValue(null);
  db.whatsAppRecipient.findFirst.mockResolvedValue(null);
  db.whatsAppRecipient.findMany.mockResolvedValue([]);
  db.whatsAppRecipient.updateMany.mockResolvedValue({ count: 1 });
  db.whatsAppSend.updateMany.mockResolvedValue({ count: 1 });
}
beforeEach(resetDb);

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

describe('capturing a body that holds no readable status', () => {
  it('stores it untouched with a dedupe key, answers 200, and changes nothing else', async () => {
    const body = JSON.stringify({ topic: 'contact.created', data: { id: 'wamid.ABC', name: 'Asha' } });
    const res = await post(body);
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ ok: true, stored: true, matched: 0 });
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

describe('applying a status', () => {
  const delivered = (over: Record<string, unknown> = {}) =>
    JSON.stringify({ topic: 'message.status.updated', data: { id: 'sub-1', status: 'DELIVERED', phone_number: '919000099901', timestamp: Math.floor(ACCEPTED_AT.getTime() / 1000) + 30, ...over } });

  it('delivered: the message found by its AiSensy id moves from Handed to WhatsApp to Delivered, the send switches to tracked, the event is kept', async () => {
    db.whatsAppRecipient.findFirst.mockResolvedValue(rec());
    const res = await post(delivered());
    expect(await res.json()).toMatchObject({ ok: true, stored: true, matched: 1 });
    expect(db.whatsAppRecipient.findFirst.mock.calls[0]![0].where).toMatchObject({ organizationId: 'o1', providerMessageId: { in: ['sub-1'] } });
    const upd = db.whatsAppRecipient.updateMany.mock.calls[0]![0];
    expect(upd.where).toEqual({ id: 'r1', status: 'ACCEPTED' });
    expect(upd.data).toMatchObject({ status: 'DELIVERED' });
    expect(upd.data.deliveredAt).toBeInstanceOf(Date);
    expect(db.whatsAppSend.updateMany).toHaveBeenCalledWith({ where: { id: 's1', deliveryTracking: 'OFF' }, data: { deliveryTracking: 'ON' } });
    const ev = db.whatsAppEvent.create.mock.calls[0]![0].data;
    expect(ev).toMatchObject({ organizationId: 'o1', recipientId: 'r1', kind: 'STATUS', status: 'delivered', providerMessageId: 'sub-1' });
  });

  it('read: only from Handed to WhatsApp or Delivered, and fills the delivered time when it was never reported', async () => {
    db.whatsAppRecipient.findFirst.mockResolvedValue(rec());
    await post(delivered({ status: 'read' }));
    const upd = db.whatsAppRecipient.updateMany.mock.calls[0]![0];
    expect(upd.where).toEqual({ id: 'r1', status: { in: ['ACCEPTED', 'DELIVERED'] } });
    expect(upd.data).toMatchObject({ status: 'READ' });
    expect(upd.data.readAt).toBeInstanceOf(Date);
    expect(upd.data.deliveredAt).toBeInstanceOf(Date);
  });

  it("failed: only a message that was merely handed over fails, with WhatsApp's words, and it is not a retryable AiSensy fault", async () => {
    db.whatsAppRecipient.findFirst.mockResolvedValue(rec());
    await post(JSON.stringify({ entry: [{ changes: [{ value: { statuses: [{ id: 'sub-1', status: 'failed', recipient_id: '919000099901', timestamp: String(Math.floor(Date.now() / 1000)), errors: [{ code: 131026, title: 'Message undeliverable' }] }] } }] }] }));
    const upd = db.whatsAppRecipient.updateMany.mock.calls[0]![0];
    expect(upd.where).toEqual({ id: 'r1', status: 'ACCEPTED' });
    expect(upd.data).toMatchObject({ status: 'FAILED', reasonCode: 'DELIVERY', reason: 'WhatsApp could not deliver it: Message undeliverable' });
    expect(db.whatsAppEvent.create.mock.calls[0]![0].data).toMatchObject({ status: 'failed', errorCode: '131026', kind: 'STATUS' });
  });

  it('"sent" changes no row and does not switch the Delivered tiles on', async () => {
    db.whatsAppRecipient.findFirst.mockResolvedValue(rec());
    await post(delivered({ status: 'sent' }));
    expect(db.whatsAppRecipient.updateMany).not.toHaveBeenCalled();
    expect(db.whatsAppSend.updateMany).not.toHaveBeenCalled();
    expect(db.whatsAppEvent.create.mock.calls[0]![0].data).toMatchObject({ kind: 'STATUS', status: 'sent' });
  });

  it('an id we do not know and no number: stored as UNKNOWN, nothing changes', async () => {
    const res = await post(JSON.stringify({ data: { id: 'someone-elses', status: 'delivered' } }));
    expect(await res.json()).toMatchObject({ stored: true, matched: 0 });
    expect(db.whatsAppRecipient.updateMany).not.toHaveBeenCalled();
    expect(db.whatsAppSend.updateMany).not.toHaveBeenCalled();
    expect(db.whatsAppEvent.create.mock.calls[0]![0].data).toMatchObject({ kind: 'UNKNOWN', recipientId: null, status: 'delivered' });
  });

  it('falls back to the phone number only when exactly one recent message could be meant', async () => {
    db.whatsAppRecipient.findMany.mockResolvedValue([rec()]);
    expect(await (await post(delivered({ id: 'event-77' }))).json()).toMatchObject({ matched: 1 });
    expect(db.whatsAppRecipient.findMany.mock.calls[0]![0].where).toMatchObject({ organizationId: 'o1', phoneE164: '+919000099901', status: { in: ['ACCEPTED', 'DELIVERED', 'READ'] } });

    resetDb();
    db.whatsAppRecipient.findMany.mockResolvedValue([rec(), rec({ id: 'r2' })]); // two messages to the same number: ambiguous
    expect(await (await post(delivered({ id: 'event-78' }))).json()).toMatchObject({ matched: 0 });
    expect(db.whatsAppRecipient.updateMany).not.toHaveBeenCalled();
  });

  it('an ordinary chat message (is_hsm false) is never tied to a send by phone, but a template record is', async () => {
    db.whatsAppRecipient.findMany.mockResolvedValue([rec()]);
    expect(await (await post(delivered({ id: 'chat-1', is_hsm: false }))).json()).toMatchObject({ matched: 0 });
    expect(db.whatsAppRecipient.findMany).not.toHaveBeenCalled();
    expect(await (await post(delivered({ id: 'chat-2', is_hsm: true }))).json()).toMatchObject({ matched: 1 });
  });

  it('a status stamped before the message was even handed over is not tied to it by phone', async () => {
    db.whatsAppRecipient.findMany.mockResolvedValue([rec()]);
    const earlier = Math.floor(ACCEPTED_AT.getTime() / 1000) - 3600;
    expect(await (await post(delivered({ id: 'event-79', timestamp: earlier }))).json()).toMatchObject({ matched: 0 });
    expect(db.whatsAppRecipient.updateMany).not.toHaveBeenCalled();
  });

  it('a retried call (same body) is applied once', async () => {
    db.whatsAppRecipient.findFirst.mockResolvedValue(rec());
    db.whatsAppEvent.findUnique.mockResolvedValue({ id: 'already' });
    const res = await post(delivered());
    expect(await res.json()).toMatchObject({ ok: true, stored: false, matched: 0 });
    expect(db.whatsAppRecipient.updateMany).not.toHaveBeenCalled();
    expect(db.whatsAppEvent.create).not.toHaveBeenCalled();
  });

  it('never touches opt-outs and never writes outside the matched row', async () => {
    db.whatsAppRecipient.findFirst.mockResolvedValue(rec());
    await post(delivered());
    expect(db.whatsAppOptOut.create).not.toHaveBeenCalled();
    expect(db.whatsAppOptOut.upsert).not.toHaveBeenCalled();
    for (const c of db.whatsAppRecipient.updateMany.mock.calls) expect(c[0].where.id).toBe('r1');
  });
});

describe('parseStatusEvents', () => {
  it('reads a flat body', () => {
    const [s] = parseStatusEvents({ submitted_message_id: 'a1', status: 'DELIVERED', phone: '+91 90000 99901', timestamp: 1767000000 });
    expect(s).toMatchObject({ status: 'DELIVERED', messageIds: ['a1'], phone: '+919000099901' });
    expect(s!.at!.toISOString()).toBe(new Date(1767000000 * 1000).toISOString());
  });

  it('reads a body wrapped in data, message or payload', () => {
    expect(parseStatusEvents({ topic: 'message.status.updated', data: { message: { id: 'b1', status: 'read' } } })).toMatchObject([{ status: 'READ', messageIds: ['b1'] }]);
    expect(parseStatusEvents({ payload: { messageId: 'b2', messageStatus: 'Delivered', to: '9000099901' } })).toMatchObject([{ status: 'DELIVERED', messageIds: ['b2'], phone: '+919000099901' }]);
    expect(parseStatusEvents({ data: { id: 'b3', message_status: 'failed', failureReason: 'Not on WhatsApp' } })).toMatchObject([{ status: 'FAILED', errorText: 'Not on WhatsApp' }]);
  });

  it("reads Serri's own message record (the shape of its Get Message Details answer) and uses the time of the new status", () => {
    const record = {
      type: 'message', id: '666c242e672bf60eb436be13', project_id: 'p1', phone_number: '918116856153', contact_id: 'c1', campaign: { name: 'optin_1', campaign_id: 'k1' },
      sender: 'API', status: 'READ', is_hsm: true, sent_at: 1767000000000, delivered_at: 1767000003000, read_at: 1767000090000, failureResponse: null,
      submitted_message_id: '0b5e1c2a-7a55-4c0e-9d57-3f5d3d1c0a11', messageId: 'wamid.HBgM', message_price: 0,
    };
    const [s] = parseStatusEvents({ topic: 'message.status.updated', data: record });
    expect(s).toMatchObject({ status: 'READ', phone: '+918116856153', viaTemplate: true });
    expect(s!.messageIds).toEqual(['0b5e1c2a-7a55-4c0e-9d57-3f5d3d1c0a11', 'wamid.HBgM', '666c242e672bf60eb436be13']);
    expect(s!.at!.getTime()).toBe(1767000090000);
    expect(parseStatusEvents({ ...record, status: 'DELIVERED' })[0]!.at!.getTime()).toBe(1767000003000);
    expect(parseStatusEvents({ ...record, status: 'FAILED', failureResponse: { code: 131049, message: 'Healthy ecosystem engagement' } })[0]).toMatchObject({ status: 'FAILED', errorCode: '131049', errorText: 'Healthy ecosystem engagement' });
  });

  it('ignores a message the contact wrote to us (sender USER), even when it carries a status', () => {
    expect(parseStatusEvents({ topic: 'message.status.updated', data: { id: 'u1', sender: 'USER', status: 'READ', phone_number: '918116856153' } })).toEqual([]);
  });

  it('reads the WhatsApp Cloud API list of statuses (several in one call)', () => {
    const got = parseStatusEvents({
      object: 'whatsapp_business_account',
      entry: [{ changes: [{ value: { statuses: [{ id: 'wamid.1', status: 'sent', recipient_id: '919000099901' }, { id: 'wamid.2', status: 'delivered', recipient_id: '919000099902' }, { id: 'wamid.3', status: 'read', recipient_id: '919000099903' }] } }] }],
    });
    expect(got.map((g) => [g.status, g.messageIds[0]])).toEqual([['SENT', 'wamid.1'], ['DELIVERED', 'wamid.2'], ['READ', 'wamid.3']]);
  });

  it('takes the word from an event name when the object has none', () => {
    expect(parseStatusEvents({ event: 'message.delivered', data: { id: 'c1', phone: '9000099901' } })).toMatchObject([{ status: 'DELIVERED', messageIds: ['c1'] }]);
    expect(parseStatusEvents({ type: 'message_read', id: 'c2' })).toMatchObject([{ status: 'READ', messageIds: ['c2'] }]);
  });

  it('ignores what is not a status: incoming messages, other topics, objects with no id and no number', () => {
    expect(parseStatusEvents({ topic: 'message.created', data: { id: 'd1', direction: 'incoming', status: 'read', text: 'hello' } })).toEqual([]);
    expect(parseStatusEvents({ topic: 'contact.created', data: { id: 'd2', name: 'Read Smith' } })).toEqual([]);
    expect(parseStatusEvents({ status: 'delivered' })).toEqual([]);
    expect(parseStatusEvents({ topic: 'message.created', data: { id: 'd3', status: 'RECEIVED' } })).toEqual([]);
    expect(parseStatusEvents(null)).toEqual([]);
    expect(parseStatusEvents('text')).toEqual([]);
    expect(parseStatusEvents([])).toEqual([]);
  });

  it('is bounded: deep nesting and huge lists do not run away', () => {
    let deep: Record<string, unknown> = { id: 'x', status: 'delivered' };
    for (let i = 0; i < 40; i++) deep = { wrap: deep };
    expect(parseStatusEvents(deep)).toEqual([]);
    const many = Array.from({ length: 1000 }, (_, i) => ({ id: `m${i}`, status: 'delivered' }));
    expect(parseStatusEvents({ statuses: many }).length).toBeLessThanOrEqual(100);
  });

  it('drops times that cannot be right', () => {
    expect(parseStatusEvents({ id: 'e1', status: 'read', timestamp: 5 })[0]!.at).toBeNull();
    expect(parseStatusEvents({ id: 'e2', status: 'read', timestamp: '2099-01-01T00:00:00Z' })[0]!.at).toBeNull();
    expect(parseStatusEvents({ id: 'e3', status: 'read', timestamp: '2026-12-22T05:20:00Z' })[0]!.at!.toISOString()).toBe('2026-12-22T05:20:00.000Z');
  });
});

describe('statusWordOf and canonicalPhone', () => {
  it('maps words, never guesses', () => {
    expect(['DELIVERED', 'delivered', 'message.delivered', 'Message Delivered'].map(statusWordOf)).toEqual(['DELIVERED', 'DELIVERED', 'DELIVERED', 'DELIVERED']);
    expect(['read', 'READ', 'seen', 'message.read'].map(statusWordOf)).toEqual(['READ', 'READ', 'READ', 'READ']);
    expect(['failed', 'undelivered', 'not delivered', 'message.failed', 'expired'].map(statusWordOf)).toEqual(['FAILED', 'FAILED', 'FAILED', 'FAILED', 'FAILED']);
    expect(['sent', 'SUBMITTED'].map(statusWordOf)).toEqual(['SENT', 'SENT']);
    expect(['message.created', 'RECEIVED', 'accepted', '', 'ok'].map(statusWordOf)).toEqual([null, null, null, null, null]);
    expect(statusWordOf(5)).toBeNull();
  });

  it('turns printed numbers into +E.164 and rejects the rest', () => {
    expect(canonicalPhone('919000099901')).toBe('+919000099901');
    expect(canonicalPhone('+91 90000 99901')).toBe('+919000099901');
    expect(canonicalPhone('9000099901')).toBe('+919000099901');
    expect(canonicalPhone('12345')).toBeNull();
    expect(canonicalPhone('sub-1')).toBeNull();
    expect(canonicalPhone(null)).toBeNull();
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
