import { promises as dns } from 'node:dns';
import { Prisma } from '@prisma/client';
import { prisma } from '@/lib/db/client';
import { createTtlCache } from '@/lib/cache/ttl';
import { campaignEngagement } from '@/lib/metrics/engagement';
import { deliverabilityByChannel } from '@/lib/metrics/deliverability';
import type { MetricScope } from '@/lib/metrics/types';
import { dailyLimit, usageLast24h, backoffUntil, DAILY_UNIQUE_RECIPIENT_LIMIT } from '@/lib/queue/drain';

/**
 * Deliverability panel (Mail → Deliverability). Google judges every sending mailbox on bounce
 * and spam rates and on domain authentication; this puts those numbers in one place, with
 * the thresholds Google and Yahoo publish for senders:
 *   - authentication: SPF and DKIM, plus a DMARC record (required for bulk senders);
 *   - spam rate under 0.1%, never reaching 0.3% (only Google Postmaster Tools can show it);
 *   - bounce rate: keep it low — a few percent means the lists need cleaning.
 */

export type Check = { status: 'ok' | 'warn' | 'bad'; label: string; detail: string };

async function txt(name: string): Promise<string[] | null> {
  try {
    const records = await Promise.race([
      dns.resolveTxt(name),
      new Promise<never>((_, reject) => setTimeout(() => reject(new Error('timeout')), 5000)),
    ]);
    return records.map((parts) => parts.join(''));
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code;
    return code === 'ENOTFOUND' || code === 'ENODATA' ? [] : null; // null = couldn't check
  }
}

// DNS records change a few times a year, yet every view of the page waited for three lookups per domain
// (up to 5 s each when a resolver is slow, audit VIS-21). A good answer is kept 10 minutes; if any lookup
// could not be made the answer is not kept, so the next view tries again.
const authCache = createTtlCache<Check[]>({ ttlMs: (checks) => (checks.some((c) => /Could not look up/.test(c.detail)) ? 0 : 10 * 60_000), max: 50 });

/** SPF, DKIM (Google Workspace selector) and DMARC for a sending domain (cached for 10 minutes). */
export function domainAuthentication(domain: string): Promise<Check[]> {
  return authCache.get(domain.toLowerCase(), () => lookupDomainAuthentication(domain));
}

async function lookupDomainAuthentication(domain: string): Promise<Check[]> {
  const [root, dkim, dmarc] = await Promise.all([txt(domain), txt(`google._domainkey.${domain}`), txt(`_dmarc.${domain}`)]);
  const checks: Check[] = [];

  const spf = root?.find((r) => /^v=spf1\b/i.test(r));
  if (root === null) checks.push({ status: 'warn', label: 'SPF', detail: 'Could not look up the domain right now.' });
  else if (!spf) checks.push({ status: 'bad', label: 'SPF', detail: `No SPF record on ${domain}. Add "v=spf1 include:_spf.google.com ~all" in your DNS.` });
  else if (!/include:_spf\.google\.com/i.test(spf)) checks.push({ status: 'warn', label: 'SPF', detail: `SPF exists but doesn't include Google (_spf.google.com): ${spf}` });
  else checks.push({ status: 'ok', label: 'SPF', detail: `Google is allowed to send for ${domain}.` });

  const dkimRecord = dkim?.find((r) => /v=DKIM1|k=rsa|p=/i.test(r));
  if (dkim === null) checks.push({ status: 'warn', label: 'DKIM', detail: 'Could not look up the DKIM key right now.' });
  else if (!dkimRecord) checks.push({ status: 'warn', label: 'DKIM', detail: `No Google DKIM key at google._domainkey.${domain}. Turn on "Authenticate email" in the Google Admin console (Apps → Gmail), unless your domain uses a different DKIM selector.` });
  else checks.push({ status: 'ok', label: 'DKIM', detail: 'Google signs outgoing mail for this domain.' });

  const dmarcRecord = dmarc?.find((r) => /^v=DMARC1\b/i.test(r));
  if (dmarc === null) checks.push({ status: 'warn', label: 'DMARC', detail: 'Could not look up DMARC right now.' });
  else if (!dmarcRecord) checks.push({ status: 'bad', label: 'DMARC', detail: `No DMARC record (_dmarc.${domain}). Google and Yahoo require one for bulk senders; start with "v=DMARC1; p=none; rua=mailto:dmarc@${domain}".` });
  else {
    const policy = dmarcRecord.match(/\bp=(\w+)/i)?.[1]?.toLowerCase() ?? 'none';
    checks.push({ status: 'ok', label: 'DMARC', detail: `DMARC is set (policy: ${policy}).` });
  }
  return checks;
}

function rateCheck(label: string, count: number, sent: number, warnAt: number, badAt: number, advice: string): Check & { rate: number } {
  const rate = sent > 0 ? count / sent : 0;
  const pct = `${(rate * 100).toFixed(rate < 0.01 ? 2 : 1)}%`;
  const status = sent === 0 ? 'ok' : rate >= badAt ? 'bad' : rate >= warnAt ? 'warn' : 'ok';
  return { status, label, rate, detail: sent === 0 ? 'Nothing sent in this period.' : `${count} of ${sent} (${pct}).${status !== 'ok' ? ` ${advice}` : ''}` };
}

/** The newest bounce of each of the last `take` different bounced addresses (the org-wide copies would repeat an address per workspace). */
async function recentBouncedAddresses(workspaceIds: string[], take: number) {
  const rows = await prisma.$queryRaw<{ email: string; detail: string | null; createdAt: Date; campaignId: string | null }[]>(Prisma.sql`
    SELECT * FROM (
      SELECT DISTINCT ON (s."email") s."email", s."detail", s."createdAt", s."campaignId"
      FROM "EmailSuppression" s WHERE s."workspaceId" = ANY(${workspaceIds}::text[]) AND s."reason" = 'BOUNCED'
      ORDER BY s."email", s."createdAt" DESC
    ) t ORDER BY t."createdAt" DESC, t."email" LIMIT ${take}`);
  const ids = [...new Set(rows.map((r) => r.campaignId).filter((x): x is string => !!x))];
  const names = ids.length ? await prisma.campaign.findMany({ where: { id: { in: ids } }, select: { id: true, name: true } }) : [];
  return rows.map((r) => ({ email: r.email, detail: r.detail, createdAt: r.createdAt, campaign: names.find((c) => c.id === r.campaignId) ?? null }));
}

/**
 * The report for a set of workspaces over the last `days` days.
 * The send, bounce, unsubscribe and open numbers come from the metric dictionary (lib/metrics/deliverability.ts): one cohort per channel
 * (Campaign, Quick Send and, for admins, Recruiter Bulk Send), the rate of each channel and of all of them together. `scope` is the workspace
 * or, for a Super Admin, the organisation; `workspaceIds` are the workspaces the mailboxes and the recent bounces are read from.
 */
export async function deliverabilityReport(workspaceIds: string[], days: number, opts: { scope?: MetricScope; includeRecruiter?: boolean } = {}) {
  const since = new Date(Date.now() - days * 86_400_000);
  const campaignScope = { campaign: { workspaceId: { in: workspaceIds } } };
  const scope: MetricScope = opts.scope ?? { workspaceId: workspaceIds[0]! };

  const [byChannel, engagement, automated, recentBounces, accounts] = await Promise.all([
    deliverabilityByChannel(scope, { from: since }, { includeRecruiter: opts.includeRecruiter }),
    campaignEngagement(scope, { from: since }),
    prisma.emailTrackingEvent.count({ where: { ...campaignScope, automated: true, createdAt: { gte: since } } }),
    // Each bounced address once (the org-wide copies would repeat it per workspace).
    recentBouncedAddresses(workspaceIds, 20),
    prisma.emailProviderAccount.findMany({
      where: { workspaceId: { in: workspaceIds } },
      select: { id: true, emailAddress: true, displayName: true, status: true },
      orderBy: { emailAddress: 'asc' },
    }),
  ]);

  const limit = dailyLimit();
  const mailboxes = await Promise.all(
    accounts.map(async (a) => {
      const [usage, holdUntil] = await Promise.all([usageLast24h(a.id), backoffUntil(a.id)]);
      return {
        ...a,
        sentLast24h: usage.messages,
        uniqueRecipientsLast24h: usage.unique.size,
        dailyLimit: limit,
        uniqueLimit: DAILY_UNIQUE_RECIPIENT_LIMIT,
        pausedUntil: holdUntil > 0 ? new Date(holdUntil).toISOString() : null,
      };
    }),
  );

  const domains = [...new Set(accounts.map((a) => a.emailAddress.split('@')[1]?.toLowerCase()).filter((d): d is string => !!d))].slice(0, 5);
  const authentication = await Promise.all(domains.map(async (domain) => ({ domain, checks: await domainAuthentication(domain) })));

  const { total } = byChannel;
  const bounceAdvice = 'Clean the list: remove or fix addresses before sending again.';
  const unsubscribeAdvice = 'Check who is on the list and how often they are emailed.';
  return {
    days,
    /** Gmail messages sent in the period (the send ledger's count) and the people or addresses they reached. */
    messages: total.messages,
    sent: total.sent,
    rates: {
      bounce: rateCheck('Bounce rate', total.bounced, total.sent, 0.02, 0.05, bounceAdvice),
      unsubscribe: rateCheck('Unsubscribe rate', total.unsubscribed, total.delivered, 0.005, 0.02, unsubscribeAdvice),
    },
    /** The same two rates per channel, each on its own cohort (INS-01, INS-02). */
    channels: byChannel.channels.map((c) => ({
      ...c,
      bounce: rateCheck('Bounce rate', c.bounced, c.sent, 0.02, 0.05, bounceAdvice),
      unsubscribe: rateCheck('Unsubscribe rate', c.unsubscribed, c.delivered, 0.005, 0.02, unsubscribeAdvice),
    })),
    engagement: { opened: engagement.opened, clicked: engagement.clicked, delivered: engagement.delivered, automatedHitsFiltered: automated },
    mailboxes,
    authentication,
    recentBounces,
  };
}
