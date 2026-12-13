import { getDomainAuth, type DomainAuth } from '@/lib/home/dnsCache';
import { MAX_AUTH_DOMAINS, sendingDomains } from '@/lib/home/authDomains';
import type { HomeScope } from '@/lib/home/scope';
import { isReviewerRole } from '@/lib/home/scope';
import { DnsAuthCard } from '@/components/home/DnsAuthCard';

/**
 * Sender authentication for the sending domains in view (VIS-21). An async server component so the page does not wait for DNS: it
 * is rendered inside <Suspense>. Answers come from the six-hour cache; a lookup that cannot complete shows "could not check".
 */
export async function DnsSection({ scope }: { scope: HomeScope }) {
  let items: DomainAuth[] = [];
  let total = 0;
  try {
    const domains = await sendingDomains(scope);
    total = domains.length;
    items = await Promise.all(domains.slice(0, MAX_AUTH_DOMAINS).map((d) => getDomainAuth(d.domain)));
  } catch (err) {
    console.error('[health] sender authentication failed', err);
    return <p className="mt-2 text-sm text-muted-foreground">Sender authentication could not be checked just now. This is not a pass: reload in a minute.</p>;
  }
  return (
    <>
      <DnsAuthCard initial={items} canRecheck={isReviewerRole(scope.role)} />
      {total > items.length && <p className="mt-2 text-xs text-faint">Showing {items.length} of {total} domains (the ones with the most mailboxes).</p>}
    </>
  );
}
