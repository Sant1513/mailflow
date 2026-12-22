import { createHash } from 'node:crypto';
import { Prisma } from '@prisma/client';
import { prisma } from '@/lib/db/client';

/**
 * The delivery-status receiver (docs/whatsapp-sender/DESIGN.md, 6.4). AiSensy documents no way to ASK for a message's status; it only calls a
 * webhook, and its public pages show no payload, so the reader below is deliberately tolerant: it finds "a status word + a message id or a
 * phone number" anywhere in the body (flat, wrapped in data/message/payload, or Meta's entry/changes/statuses list) and acts only when the
 * match is certain.
 *
 * What it will and will not do:
 *  - every body is stored untouched (WhatsAppEvent.raw), read or not, so a shape this file cannot read yet is never lost;
 *  - a message is matched by its AiSensy id (providerMessageId); only when the body carries no usable id the phone number is used, and only
 *    when exactly ONE message handed over in the last 3 days to that number could be meant;
 *  - a row only moves forward: Handed to WhatsApp -> Delivered -> Read, or Handed to WhatsApp -> Failed; a repeat or a late "delivered"
 *    after "read" changes nothing, so retries and out-of-order calls are harmless;
 *  - a send's Delivered / Read tiles and "Delivered so far" cost switch on (deliveryTracking ON) only when a delivered, read or failed
 *    event has really matched one of its messages, never before;
 *  - it never sends a message, never opts anyone out and never touches a row that is not Handed to WhatsApp / Delivered.
 */
export const MAX_WEBHOOK_BYTES = 256 * 1024;

export type StatusWord = 'SENT' | 'DELIVERED' | 'READ' | 'FAILED';

export interface ParsedStatus {
  status: StatusWord;
  /** Every id in the object that might be the message's AiSensy id, best first. */
  messageIds: string[];
  /** Canonical +E.164 of the person, when the object names one. */
  phone: string | null;
  at: Date | null;
  errorCode: string | null;
  errorText: string | null;
  /** false when the record says it is an ordinary chat message and not a template (is_hsm), null when it does not say. */
  viaTemplate: boolean | null;
}

const ID_KEYS = ['submitted_message_id', 'submittedMessageId', 'messageId', 'message_id', 'whatsappMessageId', 'whatsapp_message_id', 'wamid', 'id'];
const PHONE_KEYS = ['recipient_id', 'recipientId', 'phone_number', 'phoneNumber', 'phone', 'to', 'recipient', 'destination', 'wa_id', 'waId', 'customer_phone', 'mobile'];
const STATUS_KEYS = ['status', 'messageStatus', 'message_status', 'deliveryStatus', 'delivery_status'];
const TOPIC_KEYS = ['topic', 'event', 'eventType', 'event_type', 'type'];
const TIME_KEYS = ['timestamp', 'occurredAt', 'occurred_at', 'time', 'updatedAt', 'updated_at', 'createdAt', 'created_at', 'statusTimestamp'];
/** Serri's message record carries all of its times; the one that matches the new status is the moment it happened (milliseconds). */
const TIME_BY_STATUS: Record<StatusWord, string[]> = {
  DELIVERED: ['delivered_at', 'deliveredAt'],
  READ: ['read_at', 'readAt'],
  FAILED: ['failed_at', 'failedAt'],
  SENT: ['sent_at', 'sentAt'],
};
const INCOMING = new Set(['in', 'incoming', 'inbound', 'received']);

/** "DELIVERED", "message.read", "Not delivered" -> a status word; anything else (a topic like "message.created") -> null. */
export function statusWordOf(value: unknown): StatusWord | null {
  if (typeof value !== 'string') return null;
  const tokens = value.toLowerCase().split(/[^a-z]+/).filter(Boolean);
  if (!tokens.length) return null;
  const has = (...w: string[]) => w.some((x) => tokens.includes(x));
  if (has('failed', 'failure', 'undelivered', 'rejected', 'expired', 'error') || (has('not') && has('delivered'))) return 'FAILED';
  if (has('read', 'seen')) return 'READ';
  if (has('delivered', 'delivery')) return 'DELIVERED';
  if (has('sent', 'submitted')) return 'SENT';
  return null;
}

/** A +E.164 number from whatever a payload prints ("919000099901", "+91 90000 99901", "9000099901"); null for anything that is not a plausible number. */
export function canonicalPhone(value: unknown): string | null {
  if (typeof value !== 'string' && typeof value !== 'number') return null;
  const digits = String(value).replace(/\D/g, '');
  if (digits.length === 10 && /^[6-9]/.test(digits)) return `+91${digits}`;
  if (digits.length >= 8 && digits.length <= 15) return `+${digits}`;
  return null;
}

function parseTime(value: unknown): Date | null {
  let ms: number | null = null;
  if (typeof value === 'number' && Number.isFinite(value)) ms = value;
  else if (typeof value === 'string' && value.trim()) {
    const t = value.trim();
    if (/^\d+(\.\d+)?$/.test(t)) ms = Number(t);
    else {
      const d = Date.parse(t);
      if (!Number.isNaN(d)) ms = d;
    }
  }
  if (ms === null) return null;
  if (ms < 1e11) ms *= 1000; // seconds -> milliseconds
  const lo = Date.UTC(2020, 0, 1);
  const hi = Date.now() + 24 * 3600_000;
  return ms >= lo && ms <= hi ? new Date(ms) : null;
}

const str = (v: unknown, max: number): string | null => {
  if (typeof v === 'number' && Number.isFinite(v)) return String(v).slice(0, max);
  if (typeof v !== 'string') return null;
  const t = v.trim();
  return t ? t.slice(0, max) : null;
};

function errorOf(o: Record<string, unknown>): { code: string | null; text: string | null } {
  let code = str(o.errorCode, 40) ?? str(o.error_code, 40);
  let text = str(o.failureReason, 300) ?? str(o.failure_reason, 300) ?? str(o.errorMessage, 300) ?? str(o.error_message, 300) ?? str(o.reason, 300);
  const list = Array.isArray(o.errors) ? o.errors : o.error && typeof o.error === 'object' ? [o.error] : [];
  const first = list.find((e): e is Record<string, unknown> => !!e && typeof e === 'object');
  if (first) {
    code = code ?? str(first.code, 40);
    text = text ?? str(first.message, 300) ?? str(first.title, 300) ?? str((first.error_data as Record<string, unknown> | undefined)?.details, 300);
  } else if (typeof o.error === 'string') text = text ?? str(o.error, 300);
  else if (o.failureResponse && typeof o.failureResponse === 'object') {
    const f = o.failureResponse as Record<string, unknown>;
    code = code ?? str(f.code, 40);
    text = text ?? str(f.message, 300) ?? str(f.title, 300);
  } else if (typeof o.failureResponse === 'string') text = text ?? str(o.failureResponse, 300);
  return { code, text };
}

/** An id is a text of a sane length; a longer one is nonsense, and cutting it short could match the wrong message. */
const idStr = (v: unknown): string | null => (typeof v === 'string' && v.trim() && v.trim().length <= 200 ? v.trim() : null);

function idsOf(o: Record<string, unknown>): string[] {
  const out: string[] = [];
  for (const k of ID_KEYS) {
    const v = idStr(o[k]);
    if (v && !out.includes(v)) out.push(v);
  }
  // { message: { id } } one level down, the usual place of a nested message id.
  const nested = o.message && typeof o.message === 'object' && !Array.isArray(o.message) ? (o.message as Record<string, unknown>) : null;
  if (nested) {
    for (const k of ID_KEYS) {
      const v = idStr(nested[k]);
      if (v && !out.includes(v)) out.push(v);
    }
  }
  return out;
}

function phoneOf(o: Record<string, unknown>): string | null {
  for (const k of PHONE_KEYS) {
    const p = canonicalPhone(o[k]);
    if (p) return p;
  }
  for (const k of ['contact', 'customer', 'user', 'recipient']) {
    const sub = o[k];
    if (sub && typeof sub === 'object' && !Array.isArray(sub)) {
      for (const pk of PHONE_KEYS) {
        const p = canonicalPhone((sub as Record<string, unknown>)[pk]);
        if (p) return p;
      }
    }
  }
  return null;
}

/**
 * Every "message X is now delivered/read/failed" statement in a body. Pure. An object counts when it carries a status word and at least a
 * message id or a phone number; a topic such as "message.delivered" on the wrapper supplies the word when the object itself has none.
 */
export function parseStatusEvents(body: unknown): ParsedStatus[] {
  const out: ParsedStatus[] = [];
  const rootTopic = (() => {
    if (!body || typeof body !== 'object' || Array.isArray(body)) return null;
    for (const k of TOPIC_KEYS) {
      const w = statusWordOf((body as Record<string, unknown>)[k]);
      if (w) return w;
    }
    return null;
  })();

  const visit = (node: unknown, depth: number): void => {
    if (out.length >= 100 || depth > 7 || !node || typeof node !== 'object') return;
    if (Array.isArray(node)) {
      for (const item of node.slice(0, 100)) visit(item, depth + 1);
      return;
    }
    const o = node as Record<string, unknown>;
    const direction = typeof o.direction === 'string' ? o.direction.toLowerCase() : '';
    // Serri's `sender` says who wrote the message: USER = the contact wrote to us, which is never one of our sends.
    const fromContact = typeof o.sender === 'string' && o.sender.trim().toUpperCase() === 'USER';
    if (!INCOMING.has(direction) && !fromContact) {
      let word: StatusWord | null = null;
      for (const k of STATUS_KEYS) {
        word = statusWordOf(o[k]);
        if (word) break;
      }
      const ids = idsOf(o);
      const phone = phoneOf(o);
      // The wrapper's own word is used only by the shallowest object that names a message or a person itself.
      if (!word && (ids.length || phone) && rootTopic && !STATUS_KEYS.some((k) => typeof o[k] === 'string')) word = rootTopic;
      if (word && (ids.length || phone)) {
        let at: Date | null = null;
        for (const k of [...TIME_BY_STATUS[word], ...TIME_KEYS]) {
          at = parseTime(o[k]);
          if (at) break;
        }
        const err = word === 'FAILED' ? errorOf(o) : { code: null, text: null };
        const hsm = [o.is_hsm, o.isHsm, o.is_HSM].find((v) => typeof v === 'boolean');
        out.push({ status: word, messageIds: ids, phone, at, errorCode: err.code, errorText: err.text, viaTemplate: typeof hsm === 'boolean' ? hsm : null });
        return;
      }
    }
    for (const v of Object.values(o)) if (v && typeof v === 'object') visit(v, depth + 1);
  };
  visit(body, 0);
  return out;
}

const PHONE_WINDOW_MS = 72 * 3600_000;

type Matched = { id: string; sendId: string; status: string; acceptedAt: Date | null; deliveredAt: Date | null };
const MATCH_SELECT = { id: true, sendId: true, status: true, acceptedAt: true, deliveredAt: true } as const;

/** The message a status is about: by id when the body has one that we know, otherwise by phone when only one message could be meant. */
async function findRecipient(organizationId: string, st: ParsedStatus): Promise<Matched | null> {
  if (st.messageIds.length) {
    const byId = await prisma.whatsAppRecipient.findFirst({ where: { organizationId, providerMessageId: { in: st.messageIds } }, select: MATCH_SELECT, orderBy: { acceptedAt: 'desc' } });
    if (byId) return byId;
  }
  // An ordinary chat message (not a template) to the same number is somebody typing in the inbox, never one of our sends.
  if (!st.phone || st.viaTemplate === false) return null;
  const since = new Date(Date.now() - PHONE_WINDOW_MS);
  const candidates = await prisma.whatsAppRecipient.findMany({
    where: { organizationId, phoneE164: st.phone, status: { in: ['ACCEPTED', 'DELIVERED', 'READ'] }, acceptedAt: { gte: since } },
    select: MATCH_SELECT,
    take: 2,
  });
  const only = candidates.length === 1 ? candidates[0] : undefined;
  if (!only) return null;
  // A status cannot come before the message was handed over (a minute of clock difference allowed).
  if (st.at && only.acceptedAt && st.at.getTime() < only.acceptedAt.getTime() - 60_000) return null;
  return only;
}

/** Moves one message forward (never back) and switches the send's delivery tiles on. */
async function applyStatus(rec: Matched, st: ParsedStatus): Promise<void> {
  const at = st.at ?? new Date();
  if (st.status === 'DELIVERED') {
    await prisma.whatsAppRecipient.updateMany({ where: { id: rec.id, status: 'ACCEPTED' }, data: { status: 'DELIVERED', deliveredAt: at } });
  } else if (st.status === 'READ') {
    await prisma.whatsAppRecipient.updateMany({
      where: { id: rec.id, status: { in: ['ACCEPTED', 'DELIVERED'] } },
      data: { status: 'READ', readAt: at, deliveredAt: rec.deliveredAt ?? at },
    });
  } else if (st.status === 'FAILED') {
    const reason = st.errorText ? `WhatsApp could not deliver it: ${st.errorText}` : 'WhatsApp could not deliver it';
    await prisma.whatsAppRecipient.updateMany({ where: { id: rec.id, status: 'ACCEPTED' }, data: { status: 'FAILED', failedAt: at, reasonCode: 'DELIVERY', reason } });
  }
  // "sent" confirms nothing new (AiSensy already accepted it), so it must not switch the Delivered tiles on.
  if (st.status !== 'SENT') await prisma.whatsAppSend.updateMany({ where: { id: rec.sendId, deliveryTracking: 'OFF' }, data: { deliveryTracking: 'ON' } });
}

/**
 * Stores what AiSensy sent and applies every status in it. `stored` is false for a repeat of a body already stored. A body that holds no
 * readable status is stored once as UNKNOWN. Never throws for a shape it cannot read.
 */
export async function captureWebhook(organizationId: string, rawText: string, parsed: unknown): Promise<{ stored: boolean; matched: number }> {
  const hash = createHash('sha256').update(rawText).digest('hex');
  const statuses = parseStatusEvents(parsed);
  const raw = parsed as Prisma.InputJsonValue;
  let stored = false;
  let matched = 0;

  const insert = async (data: Prisma.WhatsAppEventUncheckedCreateInput): Promise<boolean> => {
    try {
      await prisma.whatsAppEvent.create({ data });
      return true;
    } catch (err) {
      if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === 'P2002') return false;
      throw err;
    }
  };

  if (!statuses.length) {
    const ok = await insert({ organizationId, providerMessageId: extractMessageId(parsed), kind: 'UNKNOWN', dedupeKey: `${organizationId}:${hash}`, raw });
    return { stored: ok, matched: 0 };
  }

  for (const [i, st] of statuses.entries()) {
    const dedupeKey = `${organizationId}:${hash}:${i}`;
    if (await prisma.whatsAppEvent.findUnique({ where: { dedupeKey }, select: { id: true } })) continue; // a retried delivery
    const rec = await findRecipient(organizationId, st);
    if (rec) {
      await applyStatus(rec, st);
      matched++;
    }
    const ok = await insert({
      organizationId,
      recipientId: rec?.id ?? null,
      providerMessageId: st.messageIds[0] ?? null,
      kind: rec ? 'STATUS' : 'UNKNOWN',
      status: st.status.toLowerCase(),
      errorCode: st.errorCode,
      occurredAt: st.at,
      dedupeKey,
      raw,
    });
    stored = stored || ok;
  }
  return { stored, matched };
}

/** First id-looking string of a body we could not read (kept so a later reader can match it). */
export function extractMessageId(body: unknown): string | null {
  if (!body || typeof body !== 'object' || Array.isArray(body)) return null;
  const top = idsOf(body as Record<string, unknown>)[0];
  if (top) return top;
  const data = (body as Record<string, unknown>).data;
  return data && typeof data === 'object' && !Array.isArray(data) ? (idsOf(data as Record<string, unknown>)[0] ?? null) : null;
}

/** How many events have arrived and how many of them could be tied to one of our messages (Setup shows it, so the owner can see it works). */
export async function webhookStats(organizationId: string): Promise<{ count: number; lastAt: string | null; matched: number }> {
  const [count, matched, last] = await Promise.all([
    prisma.whatsAppEvent.count({ where: { organizationId } }),
    prisma.whatsAppEvent.count({ where: { organizationId, recipientId: { not: null } } }),
    prisma.whatsAppEvent.findFirst({ where: { organizationId }, orderBy: { receivedAt: 'desc' }, select: { receivedAt: true } }),
  ]);
  return { count, lastAt: last?.receivedAt.toISOString() ?? null, matched };
}
