/**
 * Talking to the WhatsApp provider (AiSensy's Campaign API v2, docs/whatsapp-sender/DESIGN.md, section 6) and deciding what each answer means.
 *
 * Rules that matter most:
 *  - The API key travels only inside the request body to the provider. It is never logged, never put in an error text, never stored in a
 *    result: everything that leaves this file passes through redact().
 *  - AiSensy has no idempotency key, so a request that may or may not have been queued (timeout, reset, 502/503/504) is UNCERTAIN and is
 *    never sent again by itself.
 *  - Tests use MockProvider (lib/whatsapp/mockProvider.ts); the real provider is never called from a test.
 */

/** The address from the owner's script (a project-specific path, not a secret). It is a Setup value, so a host change needs no deploy. */
export const DEFAULT_ENDPOINT = 'https://backend.api-wa.co/campaign/serri-india/api/v2';
export const DEFAULT_USER_NAME = 'Hire From Us';

export interface SendRequest {
  endpoint: string;
  apiKey: string;
  /** The AiSensy API campaign (must be Live; capitals count). */
  campaignName: string;
  /** Full international form, "+919000000001". */
  destination: string;
  /** Sender label AiSensy shows for the contact. */
  userName: string;
  templateParams: string[];
  source?: string | null;
  tags?: string[];
}

export type Outcome =
  /** AiSensy answered 200: queued, not delivered. */
  | { kind: 'OK'; messageId: string | null }
  /** This person's data is wrong (invalid number, invalid name): fail the row, never retry. */
  | { kind: 'BAD_ROW'; message: string; status?: number }
  /** AiSensy says the contact opted out: skip the row and add the number to the opt-out list. */
  | { kind: 'OPTED_OUT'; message: string; status?: number }
  /** The campaign or template is wrong: pause the whole send, not every row. */
  | { kind: 'PAUSE_CAMPAIGN'; message: string; status?: number }
  /** The key was refused. */
  | { kind: 'PAUSE_KEY'; message: string; status?: number }
  /** The AiSensy wallet is empty. */
  | { kind: 'PAUSE_WALLET'; message: string; status?: number }
  /** Account-level problem (plan, WABA, marketing disabled, suspended). */
  | { kind: 'PAUSE_ACCOUNT'; message: string; status?: number }
  /** AiSensy's own error, documented as safe to try again later. */
  | { kind: 'RETRY'; message: string; status?: number }
  /** We cannot know whether it was queued: the row becomes "Check needed" and is never re-sent automatically. */
  | { kind: 'UNCERTAIN'; message: string; status?: number }
  /** Anything else: the row fails, with AiSensy's words. */
  | { kind: 'FAILED'; message: string; status?: number };

export interface ProviderAdapter {
  readonly name: string;
  /** False only for the mock, which needs no key because it sends nothing. */
  readonly requiresKey: boolean;
  send(req: SendRequest): Promise<Outcome>;
}

/** The JSON AiSensy receives. `maskKey` is for showing the owner the request: the real key is replaced by dots. */
export function requestBody(req: SendRequest, opts: { maskKey?: boolean } = {}): Record<string, unknown> {
  const body: Record<string, unknown> = {
    apiKey: opts.maskKey ? '••••••••' : req.apiKey,
    campaignName: req.campaignName,
    destination: req.destination,
    userName: req.userName,
    templateParams: req.templateParams,
  };
  if (req.source) body.source = req.source;
  if (req.tags && req.tags.length) body.tags = req.tags;
  return body;
}

/** Removes the key, and anything that looks like a token, from a text before it is stored or shown. */
export function redact(text: string, ...secrets: Array<string | null | undefined>): string {
  let out = text;
  for (const s of secrets) if (s && s.length >= 6) out = out.split(s).join('[key]');
  // A JWT-shaped token (three dot-separated base64url parts starting eyJ) in an error text.
  out = out.replace(/eyJ[\w-]{8,}\.[\w-]{8,}\.[\w-]{4,}/g, '[key]');
  return out;
}

const text = (v: unknown): string => (typeof v === 'string' ? v : '');

/** Pulls AiSensy's words out of whatever shape the body has. */
function wordsOf(body: unknown, raw: string): string {
  if (body && typeof body === 'object') {
    const o = body as Record<string, unknown>;
    const m = text(o.message) || text(o.error) || text(o.errorMessage) || text(o.msg) || text(o.detail);
    if (m) return m;
  }
  return raw.slice(0, 300);
}

/**
 * Decides what an answer means (the table in DESIGN 6.3). Pure, so it is tested with every documented answer.
 * `status` 0 means no answer at all (connection reset, timeout).
 */
export function classifyResponse(status: number, rawBody: string): Outcome {
  let json: unknown = null;
  try {
    json = rawBody ? JSON.parse(rawBody) : null;
  } catch {
    /* not JSON */
  }
  const words = wordsOf(json, rawBody);
  const lower = words.toLowerCase();

  if (status === 200) {
    const o = (json && typeof json === 'object' ? json : {}) as Record<string, unknown>;
    const success = o.success === true || o.success === 'true';
    if (success) return { kind: 'OK', messageId: text(o.submitted_message_id) || text(o.messageId) || null };
    // A 200 that does not say success: AiSensy may or may not have queued it.
    return { kind: 'UNCERTAIN', message: `Unclear answer from AiSensy: ${words || 'empty'}`, status };
  }

  if (status === 0 || status === 502 || status === 503 || status === 504 || status === 408) {
    return { kind: 'UNCERTAIN', message: status === 0 ? `No answer from AiSensy (${words || 'connection problem'})` : `AiSensy did not answer cleanly (${status})`, status };
  }
  if (status === 401) return { kind: 'PAUSE_KEY', message: 'The AiSensy key was refused. Update it in Setup.', status };
  if (status === 402) return { kind: 'PAUSE_WALLET', message: 'The AiSensy wallet has no balance. Top it up, then resume.', status };
  if (status === 403) return { kind: 'PAUSE_ACCOUNT', message: `AiSensy says: ${words || 'forbidden'}`, status };
  if (status === 406) return { kind: 'PAUSE_CAMPAIGN', message: `AiSensy says: ${words || "the campaign doesn't exist or is not live"}`, status };
  if (status === 429) return { kind: 'RETRY', message: 'AiSensy asked us to slow down', status };
  if (status >= 500) return { kind: 'RETRY', message: `AiSensy error (${status}): ${words || 'some error occurred'}`, status };

  if (status === 400) {
    if (/opted[- ]?out/.test(lower)) return { kind: 'OPTED_OUT', message: 'AiSensy says this contact has opted out', status };
    if (/invalid\s*(number|phone|destination)|not a valid (number|phone)/.test(lower)) return { kind: 'BAD_ROW', message: `The number was refused: ${words}`, status };
    if (/invalid\s*user\s*name|invalid\s*username/.test(lower)) return { kind: 'BAD_ROW', message: `The name was refused: ${words}`, status };
    if (/template params|template status|params? (does not|do not) match|campaign.*(not live|doesn't exist|does not exist)|template.*(pending|rejected|paused|flagged|disabled)/.test(lower))
      return { kind: 'PAUSE_CAMPAIGN', message: `AiSensy says: ${words}`, status };
    if (/no plan|plan.*(expired|inactive)|waba|suspended|marketing messaging|not verified|account/.test(lower)) return { kind: 'PAUSE_ACCOUNT', message: `AiSensy says: ${words}`, status };
    return { kind: 'FAILED', message: words || 'AiSensy refused this message', status };
  }
  return { kind: 'FAILED', message: words || `Unexpected answer (${status})`, status };
}

/** How long the provider gets to answer one message. */
export const SEND_TIMEOUT_MS = 20_000;

/** The real AiSensy adapter. */
export class AiSensyProvider implements ProviderAdapter {
  readonly name = 'AISENSY';
  readonly requiresKey = true;
  constructor(private readonly fetchImpl: typeof fetch = fetch) {}

  async send(req: SendRequest): Promise<Outcome> {
    let status = 0;
    let raw = '';
    try {
      const res = await this.fetchImpl(req.endpoint, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(requestBody(req)),
        signal: AbortSignal.timeout(SEND_TIMEOUT_MS),
      });
      status = res.status;
      raw = await res.text().catch(() => '');
    } catch (err) {
      return redactOutcome({ kind: 'UNCERTAIN', message: `No answer from AiSensy (${err instanceof Error ? err.message : 'connection problem'})`, status: 0 }, req.apiKey);
    }
    return redactOutcome(classifyResponse(status, raw), req.apiKey);
  }
}

/** The key must not survive inside any outcome that is stored or shown. */
export function redactOutcome(o: Outcome, key: string): Outcome {
  return 'message' in o ? { ...o, message: redact(o.message, key) } : o;
}

/** 'mock' only when WHATSAPP_PROVIDER=mock is set (local previews and tests): nothing is ever sent to anyone. */
export function providerMode(env: Record<string, string | undefined> = process.env): 'live' | 'mock' {
  return env.WHATSAPP_PROVIDER === 'mock' ? 'mock' : 'live';
}
