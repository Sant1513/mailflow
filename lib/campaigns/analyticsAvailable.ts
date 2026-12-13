/**
 * When a campaign has an Analytics view (CAMP-10). The toggle was tied to a list of statuses that
 * included two that do not exist (FAILED, SENDING) and left out RUNNING, PAUSED and CANCELLED, so a
 * campaign with 39 emails out and opens coming in had no analytics while Export was offered.
 * Rule: any campaign that has sent at least one email.
 */
export function hasSentMail(batches: { sentCount?: number | null }[] | null | undefined): boolean {
  return (batches ?? []).some((b) => (b.sentCount ?? 0) > 0);
}

/** Statuses a campaign can be in once it has started sending; the Export menu is offered for these. */
export const STARTED_STATUSES = ['RUNNING', 'PAUSED', 'COMPLETED', 'PARTIALLY_FAILED', 'CANCELLED'] as const;
