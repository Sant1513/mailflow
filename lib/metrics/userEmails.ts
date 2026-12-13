import type { MetricWindow } from '@/lib/metrics/types';

/**
 * Emails sent per person, from the send ledger (ADM-02): campaigns + Quick Send + Recruiter Bulk Send + inbox replies.
 * SKELETON: signatures are stable; bodies arrive in the next commits.
 */
export interface UserEmails {
  userId: string;
  /** Emails that left the person's launch: campaign emails, Recruiter messages (a Bcc message is one) and inbox replies. */
  emails: number;
  /** Addresses on those emails (To + Cc + Bcc). */
  people: number;
  bySource: { campaign: number; quickSend: number; recruiter: number; inboxReply: number };
}

export interface EmailsByUser {
  byUser: Map<string, UserEmails>;
  /** The ledger total for the same window: the footer of the table. */
  total: { emails: number; people: number };
}

export function emailsSentByUser(_organizationId: string, _win: Required<MetricWindow>): Promise<EmailsByUser> {
  throw new Error('metrics.emailsSentByUser: not implemented yet');
}
