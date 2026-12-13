import type { MetricScope, MetricWindow, Rated } from '@/lib/metrics/types';

/**
 * Recruiter Bulk Send numbers in one vocabulary (REC-02, REC-03, REC-05, REC-07, REC-08).
 *
 *   Accepted         the recruiter was in a Gmail message that Gmail accepted (status SENT or BOUNCED): the old "sent" of the dashboard
 *   Delivered so far accepted and not bounced (status SENT)
 *   Bounced          accepted, then the address bounced (status BOUNCED)
 *   Skipped          not emailed on purpose or by error (status SKIPPED or FAILED)
 *   Waiting          PENDING or QUEUED
 * SKELETON: signatures are stable; bodies arrive in the next commits.
 */
export const RECRUITER_VOCABULARY = {
  accepted: { label: 'Accepted', help: 'Gmail took the email for sending. Includes recruiters whose address bounced afterwards.' },
  delivered: { label: 'Delivered so far', help: 'Accepted and not bounced (yet): a bounce can still arrive for a few days.' },
  bounced: { label: 'Bounced', help: 'Accepted, then the address turned out not to exist or to refuse mail.' },
  skipped: { label: 'Skipped', help: 'Not emailed: repeat guard, blocked address, no valid address or an error.' },
  waiting: { label: 'Waiting', help: 'Still to be sent.' },
} as const;

export interface RecruiterCounts {
  recipients: number;
  accepted: number;
  delivered: number;
  bounced: number;
  skipped: number;
  failed: number;
  waiting: number;
  /** Recruiters (individual copies only) with a counted open: lib/recruiterSend/opens.ts. */
  opened: number;
  /** Conversations where a person replied, found by Gmail thread, not by the exact address emailed. */
  replied: number;
  /** Of `replied`: the replier's address is not one of the recipients (an alias or a colleague). */
  repliedFromOtherAddress: number;
  openRate: Rated;
  replyRate: Rated;
  bounceRate: Rated;
}

export function recruiterCountsByBlast(_blastIds: string[]): Promise<Map<string, RecruiterCounts>> {
  throw new Error('metrics.recruiterCountsByBlast: not implemented yet');
}

export type RecruiterView = 'all' | 'first' | 'follow-up';
export function recruiterEngagement(_scope: MetricScope, _win: MetricWindow, _view?: RecruiterView): Promise<RecruiterCounts> {
  throw new Error('metrics.recruiterEngagement: not implemented yet');
}

/** The Recruiter side of the reply rate: recruiters accepted in the window, and how many of them replied (thread-based). */
export function recruiterReplyCohort(_scope: MetricScope, _win: MetricWindow): Promise<{ sent: number; delivered: number; replied: number; replyRate: Rated }> {
  throw new Error('metrics.recruiterReplyCohort: not implemented yet');
}
