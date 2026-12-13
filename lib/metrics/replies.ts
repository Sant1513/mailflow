import { MessageClassification, MessageDirection, type Prisma } from '@prisma/client';
import { prisma } from '@/lib/db/client';
import { campaignEngagement } from '@/lib/metrics/engagement';
import { recruiterReplyCohort } from '@/lib/metrics/recruiter';
import { scopeWhere } from '@/lib/metrics/conversations';
import { windowWhere } from '@/lib/metrics/sql';
import type { MetricScope, MetricWindow, Rated } from '@/lib/metrics/types';

/**
 * Replies, per channel, with numerator and denominator from the same cohort (DASH-02, CAMP-01, CAMP-09, REC-03).
 *
 * Two different things were both called "replies":
 *   - reply MESSAGES received (one person can write three times): the "Replies received" tile, by receive time;
 *   - emails that got a reply (one per email): the numerator of the reply RATE, over the emails SENT in the same window.
 * The old tile divided the first (campaigns AND Recruiter Bulk, any thread) by the second's denominator (campaigns only),
 * which gave "1%" where the real answer was 0.12%. Now every rate is replied ÷ delivered of ONE channel's cohort.
 */
export interface ChannelReplies {
  /** Emails sent in the window by this channel (for Recruiter Bulk Send: addresses accepted by Gmail). */
  sent: number;
  delivered: number;
  /** Delivered emails whose thread holds a person's reply (campaigns) / delivered recruiters who replied in the thread (Recruiter). */
  replied: number;
  replyRate: Rated;
}

export interface RepliesByChannel {
  campaign: ChannelReplies;
  /** Recruiter Bulk Send is admin-only; null when the caller cannot see it. */
  recruiter: ChannelReplies | null;
  /** Human reply MESSAGES received in the window, split by channel (what the "Replies received" tile counts). */
  received: { campaign: number; recruiter: number; total: number };
}

export type ReplyChannelFilter = 'campaign' | 'recruiter' | 'all';

/**
 * The Prisma filter behind "Replies received": inbound HUMAN_REPLY messages received in the window, by channel.
 * Tile and drill both use it. Recruiter Bulk Send conversations carry a recruiterBlastId; everything else is
 * the campaign / Quick Send side (including a reply that arrived in a mailbox with no matching send).
 */
export function replyMessageWhere(scope: MetricScope, win: MetricWindow = {}, channel: ReplyChannelFilter = 'campaign'): Prisma.ConversationMessageWhereInput {
  const range = windowWhere(win);
  return {
    conversation: { ...scopeWhere(scope), ...(channel === 'recruiter' ? { recruiterBlastId: { not: null } } : channel === 'campaign' ? { recruiterBlastId: null } : {}) },
    direction: MessageDirection.INBOUND,
    classification: MessageClassification.HUMAN_REPLY,
    ...(range ? { receivedAt: range } : {}),
  };
}

export async function repliesByChannel(scope: MetricScope, win: MetricWindow = {}, opts: { includeRecruiter?: boolean } = {}): Promise<RepliesByChannel> {
  const [e, campaignMessages, recruiterMessages, recruiter] = await Promise.all([
    campaignEngagement(scope, win),
    prisma.conversationMessage.count({ where: replyMessageWhere(scope, win, 'campaign') }),
    opts.includeRecruiter ? prisma.conversationMessage.count({ where: replyMessageWhere(scope, win, 'recruiter') }) : Promise.resolve(0),
    opts.includeRecruiter ? recruiterReplyCohort(scope, win) : Promise.resolve(null),
  ]);
  return {
    campaign: { sent: e.sent, delivered: e.delivered, replied: e.replied, replyRate: e.replyRate },
    recruiter,
    received: { campaign: campaignMessages, recruiter: recruiterMessages, total: campaignMessages + recruiterMessages },
  };
}
