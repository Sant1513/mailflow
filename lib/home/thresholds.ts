/**
 * Thresholds and the plain-language advice for delivery health (INS-13, INS-14). Pure: no database, so it is unit-tested.
 * Hard-coded for now and printed next to every status; making them editable by a Super Admin is a Wave 3 item.
 */

/** Below this many sends a rate is noise: show "too few sends" instead of a percentage (DASH-15: baseline under 30). */
export const MIN_SAMPLE = 30;

/** Bounce rate bands, in percent of the people emailed in the same cohort. */
export const BOUNCE_BANDS = { watch: 2, high: 5, rest: 10 } as const;
export type BounceLevel = 'none' | 'ok' | 'watch' | 'high' | 'rest';

export const LEVEL_LABEL: Record<BounceLevel, string> = {
  none: 'Too few sends',
  ok: 'Healthy',
  watch: 'Watch',
  high: 'High',
  rest: 'Rest this mailbox',
};

/** Share of a mailbox's (or the company's) bounces that are policy / spam blocks above which the cause is reputation, not addresses. */
export const REPUTATION_SHARE_PCT = 10;

export function bounceLevel(bounced: number, sent: number): BounceLevel {
  if (sent < MIN_SAMPLE) return 'none';
  const pct = (bounced / sent) * 100;
  if (pct >= BOUNCE_BANDS.rest) return 'rest';
  if (pct >= BOUNCE_BANDS.high) return 'high';
  if (pct >= BOUNCE_BANDS.watch) return 'watch';
  return 'ok';
}

/** A rate in percent with one decimal, or null when the sample is too small to mean anything. */
export function ratePct(part: number, whole: number): number | null {
  if (whole < MIN_SAMPLE) return null;
  return Math.round((part / whole) * 1000) / 10;
}

/** The bounce categories (lib/email/dsn.ts) in plain words, and which ones say "the sender is being rejected". */
export const CATEGORY_LABEL: Record<string, string> = {
  USER_UNKNOWN: 'Address does not exist',
  DOMAIN_NOT_FOUND: 'Domain not found',
  MAILBOX_DISABLED: 'Mailbox disabled',
  MAILBOX_FULL: 'Mailbox full',
  TEMPORARY: 'Temporary failure',
  MESSAGE_TOO_LARGE: 'Message too large',
  POLICY_BLOCK: 'Blocked by policy',
  SPAM_BLOCK: 'Blocked as spam',
  OTHER_HARD: 'Other permanent failure',
  LEFT_COMPANY: 'Person left the company',
  COMPLAINT: 'Complaint',
  UNCATEGORISED: 'Reason not recorded',
};
export const REPUTATION_CATEGORIES = ['POLICY_BLOCK', 'SPAM_BLOCK'] as const;
/** Bounces that a cleaner list removes: the address is wrong. */
export const ADDRESS_CATEGORIES = ['USER_UNKNOWN', 'DOMAIN_NOT_FOUND', 'MAILBOX_DISABLED', 'LEFT_COMPANY', 'OTHER_HARD'] as const;

export const categoryLabel = (c: string | null | undefined): string => CATEGORY_LABEL[c ?? 'UNCATEGORISED'] ?? c ?? CATEGORY_LABEL.UNCATEGORISED!;

export type CategoryCounts = Record<string, number>;

export interface Share {
  total: number;
  reputation: number;
  address: number;
  /** Percent of all bounces that are policy / spam blocks; null with no bounces. */
  reputationPct: number | null;
  addressPct: number | null;
}

export function categoryShare(counts: CategoryCounts): Share {
  const total = Object.values(counts).reduce((a, b) => a + b, 0);
  const sum = (keys: readonly string[]) => keys.reduce((a, k) => a + (counts[k] ?? 0), 0);
  const reputation = sum(REPUTATION_CATEGORIES);
  const address = sum(ADDRESS_CATEGORIES);
  const pct = (n: number) => (total > 0 ? Math.round((n / total) * 1000) / 10 : null);
  return { total, reputation, address, reputationPct: pct(reputation), addressPct: pct(address) };
}

export type AdviceTone = 'good' | 'warn' | 'bad' | 'info';
export interface Advice {
  tone: AdviceTone;
  headline: string;
  body: string;
}

/**
 * What to do about a bounce rate, depending on WHY mail bounces: wrong addresses are fixed by cleaning the list; policy and spam
 * blocks mean the receiving side distrusts the sender, and cleaning the list does not fix that (INS-13: 38% of bounces today).
 */
export function adviceFor(input: { bounced: number; sent: number; counts: CategoryCounts }): Advice {
  const level = bounceLevel(input.bounced, input.sent);
  const share = categoryShare(input.counts);
  if (level === 'none') return { tone: 'info', headline: 'Too few sends to judge', body: `Fewer than ${MIN_SAMPLE} people were emailed in this period, so a percentage would be noise.` };
  const reputation = share.reputationPct !== null && share.reputationPct > REPUTATION_SHARE_PCT;
  if (level === 'ok') {
    return reputation
      ? { tone: 'warn', headline: 'Rate is healthy, but blocks are showing up', body: `${share.reputationPct}% of the bounces are policy or spam blocks. Watch this: it is the early sign of a reputation problem.` }
      : { tone: 'good', headline: 'Healthy', body: 'Bounces are within the normal range. Keep removing addresses that bounce.' };
  }
  if (reputation) {
    return {
      tone: level === 'watch' ? 'warn' : 'bad',
      headline: level === 'rest' ? 'Rest the mailbox and slow down' : 'Mail is being rejected, not just mistyped',
      body: `${share.reputationPct}% of the bounces are policy or spam blocks: the receiving servers distrust this sender. Cleaning the list will not fix that. Send less from this mailbox, spread volume over more mailboxes, check SPF, DKIM and DMARC, and vary the message.`,
    };
  }
  return {
    tone: level === 'watch' ? 'warn' : 'bad',
    headline: level === 'rest' ? 'Too many bad addresses: clean the list first' : 'Clean the list',
    body:
      share.total === 0
        ? 'The bounces carry no recorded reason yet. Remove the bounced addresses before the next send.'
        : `${share.addressPct ?? 0}% of the bounces are addresses that do not exist or are switched off. Remove them and verify the list before sending again.`,
  };
}

/** A short chip for a mailbox row. */
export function mailboxVerdict(level: BounceLevel, status: string): { tone: AdviceTone; text: string } {
  if (status !== 'CONNECTED') return { tone: 'bad', text: status === 'EXPIRED' ? 'Login expired' : 'Disconnected' };
  if (level === 'rest') return { tone: 'bad', text: 'Rest' };
  if (level === 'high') return { tone: 'bad', text: 'High' };
  if (level === 'watch') return { tone: 'warn', text: 'Watch' };
  if (level === 'ok') return { tone: 'good', text: 'Healthy' };
  return { tone: 'info', text: 'Few sends' };
}
