/** "Re: Hiring drive": one Re:, whatever the original already had (client-safe; used by follow-ups). */
export function stripRe(subject: string): string {
  return subject.replace(/^\s*((re|fwd?)\s*:\s*)+/i, '').trim();
}

/**
 * What a send's round number means to people: round 1 is the first email, round 2 the first follow-up, and so on. ("Round 2" next
 * to a name that said "Follow-up 1" read as two different counts, and "round" means nothing to someone who just wants to remind
 * recruiters.)
 */
export function roundLabel(round: number): string {
  return round <= 1 ? 'First email' : `Follow-up ${round - 1}`;
}

/**
 * A send's name as people read it in lists: without the stacked "Copy of Copy of Copy of" that copying a copy builds up, and without
 * the "Follow-up 1 · " that a follow-up's name starts with (the badge beside it says that already). The stored name is not changed.
 */
export function plainSendName(name: string): string {
  const plain = name.replace(/^(\s*(follow-up\s+\d+\s*·|copy of)\s*)+/i, '').trim();
  return plain || name;
}

const NO_REPLY_KEYS = ['NO_REPLY_OPENED', 'NO_REPLY_UNOPENED', 'NO_REPLY_UNKNOWN'];
const LEGACY_AUDIENCE: Record<string, string[]> = {
  NOT_REPLIED: NO_REPLY_KEYS,
  NOT_REPLIED_OPENED: ['NO_REPLY_OPENED'],
  NOT_REPLIED_UNOPENED: ['NO_REPLY_UNOPENED'],
  EVERYONE: [...NO_REPLY_KEYS, 'REPLIED'],
};

/**
 * Who a follow-up goes to, in words. The saved value is a comma list of groups (NO_REPLY_OPENED,NO_REPLY_UNOPENED,…) or one of the
 * first version's single names; the list page printed it raw, in capitals.
 */
export function audienceLabel(saved: string | null | undefined): string {
  const keys = new Set<string>();
  for (const part of (saved ?? '').split(',').map((s) => s.trim()).filter(Boolean)) (LEGACY_AUDIENCE[part] ?? [part]).forEach((k) => keys.add(k));
  const has = (k: string) => keys.has(k);
  const noReply = NO_REPLY_KEYS.every(has);
  if (keys.size === 0) return '';
  if (noReply && has('REPLIED') && keys.size === 4) return 'Everyone';
  if (noReply && keys.size === 3) return 'Everyone who has not replied';
  if (keys.size === 1) {
    if (has('NO_REPLY_OPENED')) return 'Opened it, no reply';
    if (has('NO_REPLY_UNOPENED')) return 'Did not open it, no reply';
    if (has('NO_REPLY_UNKNOWN')) return 'No reply (opens not tracked)';
    if (has('REPLIED')) return 'Recruiters who replied';
  }
  return `${keys.size} groups of recruiters`;
}

/** Status badge colours for Recruiter Bulk Send pages. */
export const STATUS_STYLE: Record<string, string> = {
  DRAFT: 'bg-muted text-muted-foreground',
  SCHEDULED: 'bg-blue-100 text-blue-800 dark:bg-blue-950 dark:text-blue-200',
  SENDING: 'bg-amber-100 text-amber-900 dark:bg-amber-950 dark:text-amber-100',
  PAUSED: 'bg-orange-100 text-orange-900 dark:bg-orange-950 dark:text-orange-100',
  COMPLETED: 'bg-green-100 text-green-800 dark:bg-green-950 dark:text-green-200',
  CANCELLED: 'bg-muted text-muted-foreground line-through',
};
