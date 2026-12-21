/**
 * Small helpers for the WhatsApp Sender pages (client side). Nothing here touches the database or a key; the types come from the server modules
 * with `import type`, which are erased at build time.
 */

/** Calls one of the /api/whatsapp routes. Throws an Error whose message is the words the server sent (or a plain fallback). */
export async function waFetch<T = unknown>(url: string, init?: Omit<RequestInit, 'body'> & { json?: unknown }): Promise<T> {
  const { json, headers, ...rest } = init ?? {};
  let res: Response;
  try {
    res = await fetch(url, { ...rest, headers: { ...(json !== undefined ? { 'Content-Type': 'application/json' } : {}), ...headers }, ...(json !== undefined ? { body: JSON.stringify(json) } : {}) });
  } catch {
    throw new Error('Could not reach the server. Check your connection and try again.');
  }
  const body = await res.json().catch(() => null);
  if (!res.ok) {
    // A refused action can answer with plain words in `message` (a test message that did not go) or a list of field problems in `issues`.
    const issue = body?.issues?.[0]?.message;
    const specific = body?.error === 'Validation failed' ? issue : undefined;
    throw new WaFetchError(specific ?? body?.error ?? body?.message ?? issue ?? `Something went wrong (${res.status}).`, res.status, body);
  }
  return body as T;
}

export class WaFetchError extends Error {
  constructor(message: string, public status: number, public body: unknown) {
    super(message);
  }
}

/** Rupees with the sign, no more decimals than needed: 0.145 stays 0.145, 1.09 stays 1.09, 1200 becomes 1,200. */
export function inr(n: number | null | undefined, max = 3): string {
  if (n === null || n === undefined || Number.isNaN(n)) return '—';
  return '₹' + n.toLocaleString('en-IN', { maximumFractionDigits: n >= 100 ? 0 : max, minimumFractionDigits: n >= 100 ? 0 : Math.min(2, max) });
}

const IST = 'Asia/Kolkata';
/** "21 Dec, 6:45 pm" in Indian time, whatever the browser's zone. */
export function istShort(iso: string | null | undefined): string {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '—';
  return new Intl.DateTimeFormat('en-IN', { day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit', hour12: true, timeZone: IST }).format(d).replace(/\bam\b/, 'am').replace(/\bpm\b/, 'pm');
}

/** "3 min ago", "2 h ago", or the date for anything older than a day. */
export function ago(iso: string | null | undefined, now = Date.now()): string {
  if (!iso) return '—';
  const s = Math.round((now - new Date(iso).getTime()) / 1000);
  if (s < 45) return 'just now';
  if (s < 90 * 60) return `${Math.max(1, Math.round(s / 60))} min ago`;
  if (s < 24 * 3600) return `${Math.round(s / 3600)} h ago`;
  return istShort(iso);
}

export const plural = (n: number, one: string, many = one + 's') => `${n.toLocaleString('en-IN')} ${n === 1 ? one : many}`;
