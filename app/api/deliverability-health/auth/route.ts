import { NextResponse } from 'next/server';
import { requireSession } from '@/lib/auth/session';
import { withErrorHandling } from '@/lib/api/respond';
import { getDomainAuth } from '@/lib/home/dnsCache';
import { sendingDomains } from '@/lib/home/authDomains';
import { homeScopeOf, isReviewerRole } from '@/lib/home/scope';

/**
 * "Check again" on the Deliverability & Health page: a fresh SPF / DKIM / DMARC lookup for one of the sending domains in scope.
 * Only domains of mailboxes the person's role can see are accepted (this is not a general DNS tool), only admins may ask, and the
 * cache allows one forced lookup a minute per domain, so the button cannot be used to hammer a resolver.
 */
export const dynamic = 'force-dynamic';

export const POST = withErrorHandling(async (req) => {
  const session = await requireSession();
  if (!isReviewerRole(session.role)) return NextResponse.json({ error: 'Only admins can re-check sender authentication.' }, { status: 403 });
  const body = (await req.json().catch(() => null)) as { domain?: unknown } | null;
  const domain = typeof body?.domain === 'string' ? body.domain.trim().toLowerCase() : '';
  if (!domain) return NextResponse.json({ error: 'Which domain?' }, { status: 400 });
  // A Super Admin may check any domain of the organisation; an admin only those of their workspace.
  const scope = homeScopeOf(session, session.role === 'SUPER_ADMIN' && !session.viewingAs);
  const known = await sendingDomains(scope);
  if (!known.some((d) => d.domain === domain)) return NextResponse.json({ error: 'That is not one of your sending domains.' }, { status: 404 });
  const auth = await getDomainAuth(domain, { force: true });
  return NextResponse.json({ auth }, { headers: { 'Cache-Control': 'no-store' } });
});
