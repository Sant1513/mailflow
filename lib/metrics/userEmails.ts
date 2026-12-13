import { prisma } from '@/lib/db/client';
import { ledgerSql } from '@/lib/analytics/sendLedger';
import { n } from '@/lib/metrics/sql';
import type { MetricWindow } from '@/lib/metrics/types';

/**
 * Emails sent per person, from the send ledger (ADM-02): campaigns + Quick Send + Recruiter Bulk Send + inbox replies.
 *
 * The Organization page counted only campaign emails, attributed to the campaign's creator: one admin who sent 144,362 Recruiter emails
 * showed 0, and the column held about 3% of what was sent. The ledger (lib/analytics/sendLedger.ts) is the one place every sent
 * message is listed, so the per-person figure and its footer come from it and equal the "Everything sent" section and its drill.
 *
 *   person   whoever launched the send (the campaign's or Recruiter send's creator; for an inbox reply, the mailbox owner)
 *   emails   Gmail messages that left it: a Recruiter Bcc message is ONE email; a campaign email is one
 *   people   the addresses on those emails (To + Cc + Bcc), a Bcc message to 40 recruiters reaches 40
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
  /** In the total but not attributed to a person (for example an inbox reply from a mailbox nobody owns). */
  unattributed: { emails: number; people: number };
}

const KEY = { CAMPAIGN: 'campaign', QUICK_SEND: 'quickSend', RECRUITER: 'recruiter', INBOX_REPLY: 'inboxReply' } as const;

export async function emailsSentByUser(organizationId: string, win: Required<MetricWindow>): Promise<EmailsByUser> {
  const L = ledgerSql({ organizationId, from: win.from, to: win.to });
  const rows = await prisma.$queryRaw<{ launched_by: string | null; source: keyof typeof KEY; emails: unknown; people: unknown }[]>`
    ${L} SELECT launched_by, source, SUM(sent) AS emails, SUM(CASE WHEN sent = 1 THEN people ELSE 0 END) AS people FROM f WHERE sent = 1 GROUP BY 1, 2`;
  const byUser = new Map<string, UserEmails>();
  const total = { emails: 0, people: 0 };
  const unattributed = { emails: 0, people: 0 };
  for (const r of rows) {
    const emails = n(r.emails), people = n(r.people);
    total.emails += emails; total.people += people;
    if (!r.launched_by) { unattributed.emails += emails; unattributed.people += people; continue; }
    const u = byUser.get(r.launched_by) ?? { userId: r.launched_by, emails: 0, people: 0, bySource: { campaign: 0, quickSend: 0, recruiter: 0, inboxReply: 0 } };
    u.emails += emails; u.people += people; u.bySource[KEY[r.source]] += emails;
    byUser.set(r.launched_by, u);
  }
  return { byUser, total, unattributed };
}
