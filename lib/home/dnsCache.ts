import { promises as dns } from 'node:dns';

/**
 * SPF / DKIM / DMARC for a sending domain, looked up at most every few hours and shown with "checked at" (VIS-21).
 *
 * Before: every page view did three live DNS lookups with a 5 s timeout, and a DNS blip showed as "Could not look up" or as a
 * configuration failure on the next load. Now:
 *   - a result is kept for TTL (6 h) and shared by every viewer of this server;
 *   - "no such record" (NXDOMAIN / no data) is a real answer; a timeout or a server failure is "could not check" (state
 *     'unknown'), which is never shown as a failure;
 *   - when a re-check could not be completed, the last good answer for that record is kept (up to 7 days) and marked as
 *     older, with the time it was last verified;
 *   - concurrent views share one lookup; a manual re-check is rate-limited to one a minute per domain.
 * In memory (per server process): a restart simply looks again on the next view.
 */

export type AuthState = 'ok' | 'warn' | 'bad' | 'unknown';
export interface AuthCheck {
  label: 'SPF' | 'DKIM' | 'DMARC';
  state: AuthState;
  detail: string;
  /** Set when `state` comes from an earlier check because the latest one could not complete. */
  verifiedAt?: string;
}

export interface DomainAuth {
  domain: string;
  checks: AuthCheck[];
  /** When the lookups ran (ISO). */
  checkedAt: string;
  /** Some records could not be re-checked and show an older answer or "could not check". */
  incomplete: boolean;
}

export const AUTH_TTL_MS = 6 * 3_600_000;
export const AUTH_KEEP_GOOD_MS = 7 * 86_400_000;
export const AUTH_FORCE_GAP_MS = 60_000;

type Txt = string[] | null; // null = the lookup itself failed (could not check)
export type TxtResolver = (name: string) => Promise<string[][]>;

const realResolver: TxtResolver = (name) =>
  Promise.race([dns.resolveTxt(name), new Promise<never>((_, reject) => setTimeout(() => reject(Object.assign(new Error('timeout'), { code: 'ETIMEOUT' })), 5000))]);

async function txt(resolve: TxtResolver, name: string): Promise<Txt> {
  try {
    return (await resolve(name)).map((parts) => parts.join(''));
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code;
    return code === 'ENOTFOUND' || code === 'ENODATA' ? [] : null;
  }
}

/** Pure: what three TXT answers mean. */
export function interpretAuth(domain: string, root: Txt, dkim: Txt, dmarc: Txt): AuthCheck[] {
  const out: AuthCheck[] = [];

  const spf = root?.find((r) => /^v=spf1\b/i.test(r));
  if (root === null) out.push({ label: 'SPF', state: 'unknown', detail: 'Could not check right now (the DNS lookup did not complete).' });
  else if (!spf) out.push({ label: 'SPF', state: 'bad', detail: `No SPF record on ${domain}. Add "v=spf1 include:_spf.google.com ~all" in your DNS.` });
  else if (!/include:_spf\.google\.com/i.test(spf)) out.push({ label: 'SPF', state: 'warn', detail: `SPF exists but does not include Google (_spf.google.com): ${spf}` });
  else out.push({ label: 'SPF', state: 'ok', detail: `Google is allowed to send for ${domain}.` });

  const dkimRecord = dkim?.find((r) => /v=DKIM1|k=rsa|p=/i.test(r));
  if (dkim === null) out.push({ label: 'DKIM', state: 'unknown', detail: 'Could not check right now (the DNS lookup did not complete).' });
  else if (!dkimRecord) out.push({ label: 'DKIM', state: 'warn', detail: `No Google DKIM key at google._domainkey.${domain}. Turn on "Authenticate email" in the Google Admin console (Apps → Gmail), unless the domain uses a different DKIM selector.` });
  else out.push({ label: 'DKIM', state: 'ok', detail: 'Google signs outgoing mail for this domain.' });

  const dmarcRecord = dmarc?.find((r) => /^v=DMARC1\b/i.test(r));
  if (dmarc === null) out.push({ label: 'DMARC', state: 'unknown', detail: 'Could not check right now (the DNS lookup did not complete).' });
  else if (!dmarcRecord) out.push({ label: 'DMARC', state: 'bad', detail: `No DMARC record (_dmarc.${domain}). Google and Yahoo require one for bulk senders; start with "v=DMARC1; p=none; rua=mailto:dmarc@${domain}".` });
  else out.push({ label: 'DMARC', state: 'ok', detail: `DMARC is set (policy: ${dmarcRecord.match(/\bp=(\w+)/i)?.[1]?.toLowerCase() ?? 'none'}).` });
  return out;
}

/**
 * Pure: the answer to show after a new lookup. A check that could not be completed keeps the previous known answer (marked
 * with when it was verified) while it is under a week old; otherwise it stays "could not check".
 */
export function mergeWithPrevious(fresh: AuthCheck[], previous: DomainAuth | null, now: number): AuthCheck[] {
  return fresh.map((c) => {
    if (c.state !== 'unknown' || !previous) return c;
    const prev = previous.checks.find((p) => p.label === c.label);
    if (!prev || prev.state === 'unknown') return c;
    const verifiedAt = prev.verifiedAt ?? previous.checkedAt;
    if (now - Date.parse(verifiedAt) > AUTH_KEEP_GOOD_MS) return c;
    return { ...prev, verifiedAt };
  });
}

interface Entry {
  value: DomainAuth;
  forcedAt: number;
}
const g = globalThis as unknown as { __mfDnsCache?: Map<string, Entry>; __mfDnsInflight?: Map<string, Promise<DomainAuth>> };
const cache = (g.__mfDnsCache ??= new Map<string, Entry>());
const inflight = (g.__mfDnsInflight ??= new Map<string, Promise<DomainAuth>>());

export interface AuthOptions {
  force?: boolean;
  now?: number;
  resolver?: TxtResolver;
  ttlMs?: number;
}

/** The authentication result for a domain: from the cache while it is fresh, else looked up once and cached. */
export async function getDomainAuth(domain: string, opts: AuthOptions = {}): Promise<DomainAuth> {
  const key = domain.toLowerCase();
  const now = opts.now ?? Date.now();
  const ttl = opts.ttlMs ?? AUTH_TTL_MS;
  const hit = cache.get(key);
  const fresh = hit && now - Date.parse(hit.value.checkedAt) < ttl;
  // A manual re-check is honoured at most once a minute per domain.
  const forced = !!opts.force && (!hit || now - hit.forcedAt >= AUTH_FORCE_GAP_MS);
  if (hit && fresh && !forced) return hit.value;
  const running = inflight.get(key);
  if (running) return running;

  const run = (async () => {
    const resolve = opts.resolver ?? realResolver;
    const [root, dkim, dmarc] = await Promise.all([txt(resolve, key), txt(resolve, `google._domainkey.${key}`), txt(resolve, `_dmarc.${key}`)]);
    const checks = mergeWithPrevious(interpretAuth(key, root, dkim, dmarc), hit?.value ?? null, now);
    const value: DomainAuth = { domain: key, checks, checkedAt: new Date(now).toISOString(), incomplete: checks.some((c) => c.state === 'unknown' || !!c.verifiedAt) };
    cache.set(key, { value, forcedAt: forced ? now : hit?.forcedAt ?? 0 });
    return value;
  })().finally(() => inflight.delete(key));
  inflight.set(key, run);
  return run;
}

/** Test hook. */
export function clearDnsCache(): void {
  cache.clear();
  inflight.clear();
}
