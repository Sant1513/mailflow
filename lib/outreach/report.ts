import {
  CHANNEL_LABEL, EMPTY_FUNNEL, OUTREACH_CHANNELS, ledgerByChannel, outreachFunnel,
  type FunnelCounts, type OutreachChannel, type OutreachScope,
} from '@/lib/outreach/definitions';
import { outreachBreakdown, type Breakdown } from '@/lib/outreach/levels';

/**
 * The Outreach report (dashboard audit 2.4; INS-06, INS-12, ADM-02): one page that puts Campaigns, Quick Send and Recruiter Bulk Send
 * side by side on ONE set of definitions (lib/outreach/definitions.ts) and the send ledger, with every number opening its rows
 * (kind "outreach" in /api/drill, levels in lib/outreach/levels.ts).
 *
 * Reconciliation (shown on the page): emails of the three channels + inbox replies = everything the send ledger says left.
 */

export interface ChannelReport {
  channel: OutreachChannel;
  label: string;
  /** Messages that left (the ledger). */
  emails: number;
  /** Addresses on them. */
  people: number;
  /** Messages that failed to leave. */
  failed: number;
  funnel: FunnelCounts;
}

export interface OutreachReport {
  from: string;
  to: string;
  scope: 'workspace' | 'organisation';
  channels: ChannelReport[];
  totals: { emails: number; people: number; failed: number; funnel: FunnelCounts };
  /** Replies sent from the inbox: in the ledger, not outreach, so not in the totals above. */
  inboxReplies: number;
  /** Everything the ledger counts as sent in the window = totals.emails + inboxReplies. */
  ledgerEmails: number;
  byMailbox: Breakdown;
  byUser: Breakdown;
  generatedAt: string;
}

const add = (a: FunnelCounts, b: FunnelCounts): FunnelCounts => ({
  sent: a.sent + b.sent, delivered: a.delivered + b.delivered, bounced: a.bounced + b.bounced, opened: a.opened + b.opened, replied: a.replied + b.replied, unsubscribed: a.unsubscribed + b.unsubscribed,
});

export async function outreachReport(scope: OutreachScope, win: { from: Date; to: Date }, now: Date = new Date()): Promise<OutreachReport> {
  const [funnel, ledger, byMailbox, byUser] = await Promise.all([
    outreachFunnel(scope, win),
    ledgerByChannel(scope, win),
    outreachBreakdown(scope, win, {}, 'mailbox', 8),
    outreachBreakdown(scope, win, {}, 'user', 8),
  ]);
  const channels: ChannelReport[] = OUTREACH_CHANNELS.map((channel) => ({ channel, label: CHANNEL_LABEL[channel], ...ledger[channel], funnel: funnel[channel] }));
  const totals = channels.reduce(
    (t, c) => ({ emails: t.emails + c.emails, people: t.people + c.people, failed: t.failed + c.failed, funnel: add(t.funnel, c.funnel) }),
    { emails: 0, people: 0, failed: 0, funnel: { ...EMPTY_FUNNEL } },
  );
  return {
    from: win.from.toISOString(),
    to: win.to.toISOString(),
    scope: scope.workspaceId ? 'workspace' : 'organisation',
    channels,
    totals,
    inboxReplies: ledger.INBOX_REPLY.emails,
    ledgerEmails: totals.emails + ledger.INBOX_REPLY.emails,
    byMailbox,
    byUser,
    generatedAt: now.toISOString(),
  };
}
