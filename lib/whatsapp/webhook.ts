import { createHash } from 'node:crypto';
import { Prisma } from '@prisma/client';
import { prisma } from '@/lib/db/client';

/**
 * The delivery-status receiver, CAPTURE ONLY for now (docs/whatsapp-sender/DESIGN.md, 6.4). AiSensy's webhook payload could not be read from its
 * public docs, so this stores every event untouched and does nothing else: no status changes, no opt-outs. Once the owner has pasted the address
 * into AiSensy and one test message has produced a real payload, the parser is written against that real sample (one function, below).
 *
 * Safe on purpose: the address carries a long random token (checked by the route), the body is size-limited and must be JSON, inserts are
 * idempotent (a retried delivery is stored once), and nothing here can send a message or change a row of a send.
 */
export const MAX_WEBHOOK_BYTES = 256 * 1024;

/** Where a provider message id might be in a payload we have not seen yet; a match only helps later matching and never changes a row. */
const ID_PATHS = [['submitted_message_id'], ['messageId'], ['message_id'], ['id'], ['data', 'id'], ['data', 'messageId'], ['data', 'message_id'], ['data', 'submitted_message_id'], ['message', 'id'], ['payload', 'id']];

export function extractMessageId(body: unknown): string | null {
  for (const path of ID_PATHS) {
    let cur: unknown = body;
    for (const key of path) cur = cur && typeof cur === 'object' ? (cur as Record<string, unknown>)[key] : undefined;
    if (typeof cur === 'string' && cur.length > 0 && cur.length <= 200) return cur;
  }
  return null;
}

/** Stores one event. Returns false for a repeat of an event already stored. */
export async function captureWebhook(organizationId: string, rawText: string, parsed: unknown): Promise<{ stored: boolean }> {
  const dedupeKey = `${organizationId}:${createHash('sha256').update(rawText).digest('hex')}`;
  try {
    await prisma.whatsAppEvent.create({
      data: {
        organizationId,
        providerMessageId: extractMessageId(parsed),
        kind: 'UNKNOWN',
        dedupeKey,
        raw: parsed as Prisma.InputJsonValue,
      },
    });
    return { stored: true };
  } catch (err) {
    if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === 'P2002') return { stored: false };
    throw err;
  }
}

/** How many events have arrived (Setup shows it, so the owner can see that AiSensy is really calling). */
export async function webhookStats(organizationId: string): Promise<{ count: number; lastAt: string | null }> {
  const [count, last] = await Promise.all([
    prisma.whatsAppEvent.count({ where: { organizationId } }),
    prisma.whatsAppEvent.findFirst({ where: { organizationId }, orderBy: { receivedAt: 'desc' }, select: { receivedAt: true } }),
  ]);
  return { count, lastAt: last?.receivedAt.toISOString() ?? null };
}
