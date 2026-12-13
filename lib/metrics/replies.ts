import type { Prisma } from '@prisma/client';
import type { MetricScope, MetricWindow, Rated } from '@/lib/metrics/types';

/**
 * Replies, per channel, with numerator and denominator from the same cohort (DASH-02, CAMP-01, CAMP-09, REC-03).
 * SKELETON: signatures are stable; bodies arrive in the next commits.
 */
export interface ChannelReplies {
  /** Emails sent in the window by this channel (people emailed, for Recruiter Bulk Send). */
  sent: number;
  delivered: number;
  /** Delivered emails whose thread holds a person's reply (campaigns) / reply conversations (Recruiter, thread-based). */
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

export function repliesByChannel(_scope: MetricScope, _win: MetricWindow, _opts?: { includeRecruiter?: boolean }): Promise<RepliesByChannel> {
  throw new Error('metrics.repliesByChannel: not implemented yet');
}

export type ReplyChannelFilter = 'campaign' | 'recruiter' | 'all';

/** The Prisma filter behind "Replies received": inbound HUMAN_REPLY messages received in the window, by channel. Tile and drill both use it. */
export function replyMessageWhere(_scope: MetricScope, _win: MetricWindow, _channel?: ReplyChannelFilter): Prisma.ConversationMessageWhereInput {
  throw new Error('metrics.replyMessageWhere: not implemented yet');
}
