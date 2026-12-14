/**
 * What the nightly clean-up really does to the audit log (ADM-19). The Data retention panel said "No policy
 * set — everything is kept forever" while housekeeping hard-deletes audit rows after 365 days (longer only
 * if a policy asks for it). The first purge is the day the oldest row turns one keep-period old.
 */
export interface AuditPurgeInfo {
  /** Days an audit row is kept: 365, or the policy's number when it is longer. */
  keepDays: number;
  /** The oldest audit row in the organisation (ISO), or null when there are none. */
  oldestAt: string | null;
  /** The day (ISO) the nightly clean-up first deletes an audit row, or null when there is nothing to delete yet. */
  firstPurgeOn: string | null;
  /** True when rows older than keepDays already exist (the next nightly run deletes them). */
  purgeDue: boolean;
}

export function auditPurgeInfo(oldest: Date | null, keepDays: number, now = new Date()): AuditPurgeInfo {
  if (!oldest) return { keepDays, oldestAt: null, firstPurgeOn: null, purgeDue: false };
  const on = new Date(oldest.getTime() + keepDays * 86_400_000);
  return { keepDays, oldestAt: oldest.toISOString(), firstPurgeOn: on.toISOString(), purgeDue: on.getTime() <= now.getTime() };
}
