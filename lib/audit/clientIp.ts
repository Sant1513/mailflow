/**
 * The caller's address for the audit trail (ADM-15). Pure so it can be tested without a request.
 * Behind Vercel and the laptop's tunnel the real address is the first hop of X-Forwarded-For; a
 * direct hit carries X-Real-IP. It is a lead for an investigator, not proof (a client can add
 * its own hops at the front when no proxy rewrites the header).
 */
const IP = /^[0-9a-fA-F:.]{3,45}$/;

export function clientIpFrom(get: (name: string) => string | null | undefined): string | null {
  const forwarded = get('x-forwarded-for')?.split(',')[0]?.trim();
  const candidate = forwarded || get('x-real-ip')?.trim() || '';
  // "1.2.3.4:5678" (some proxies add the port) → the address alone; IPv6 is left as it is.
  const bare = /^\d{1,3}(\.\d{1,3}){3}:\d+$/.test(candidate) ? candidate.slice(0, candidate.lastIndexOf(':')) : candidate;
  return IP.test(bare) ? bare : null;
}
