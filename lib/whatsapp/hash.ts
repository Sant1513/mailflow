import { createHash } from 'node:crypto';

/**
 * "This exact message already went to this number": the same person and the same final text. Server side only (it uses Node's crypto, which the
 * browser bundle cannot load), so it lives apart from lib/whatsapp/render.ts, which the pages import.
 */
export function textHash(phoneE164: string, renderedText: string): string {
  return createHash('sha256').update(`${phoneE164}\n${renderedText}`).digest('hex').slice(0, 40);
}
