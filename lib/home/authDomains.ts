import { prisma } from '@/lib/db/client';
import { mailboxWhere, type HomeScope } from '@/lib/home/scope';

/** The most domains one page checks (a page view never starts a long list of DNS lookups). */
export const MAX_AUTH_DOMAINS = 10;

/** The distinct domains of the mailboxes in scope, most mailboxes first: the domains whose SPF, DKIM and DMARC matter. */
export async function sendingDomains(scope: HomeScope): Promise<{ domain: string; mailboxes: number }[]> {
  const rows = await prisma.emailProviderAccount.findMany({ where: mailboxWhere(scope), select: { emailAddress: true } });
  const by = new Map<string, number>();
  for (const r of rows) {
    const at = r.emailAddress.lastIndexOf('@');
    const domain = at > 0 ? r.emailAddress.slice(at + 1).trim().toLowerCase() : '';
    if (domain && /^[a-z0-9.-]+\.[a-z]{2,}$/.test(domain)) by.set(domain, (by.get(domain) ?? 0) + 1);
  }
  return Array.from(by, ([domain, mailboxes]) => ({ domain, mailboxes })).sort((a, b) => b.mailboxes - a.mailboxes || a.domain.localeCompare(b.domain));
}
