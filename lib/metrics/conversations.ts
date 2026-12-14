import { ConversationStatus, MessageClassification, Prisma } from '@prisma/client';
import { prisma } from '@/lib/db/client';
import type { MetricScope } from '@/lib/metrics/types';
import { isWorkspaceScope } from '@/lib/metrics/sql';

/**
 * Open conversations, said one way (ADM-03, DASH-04, INS-04, ADM-29).
 *
 *  - Needs reply    = status OPEN or IN_PROGRESS: someone wrote back and nobody has resolved it. This is the
 *                     Inbox's "Open" rail, so Dashboard, Performance, Admin and the Inbox show the same number.
 *  - Awaiting reply = status WAITING_FOR_STUDENT: we wrote, they have not answered yet (every campaign email
 *                     creates one of these). Shown apart, never called "open".
 *  - Resolved       = RESOLVED or CLOSED.
 *
 * A conversation that only holds delivery reports (a bounce stored as a thread) is not a conversation: it is
 * left out of all three, exactly as the Inbox hides it.
 */
export type ConversationBucket = 'needs-reply' | 'awaiting-reply' | 'resolved';

export const NEEDS_REPLY_STATUSES: ConversationStatus[] = [ConversationStatus.OPEN, ConversationStatus.IN_PROGRESS];
export const AWAITING_REPLY_STATUSES: ConversationStatus[] = [ConversationStatus.WAITING_FOR_STUDENT];
export const RESOLVED_STATUSES: ConversationStatus[] = [ConversationStatus.RESOLVED, ConversationStatus.CLOSED];

const REPORTS = [MessageClassification.BOUNCE, MessageClassification.DELIVERY_FAILURE];

/** Threads that hold only delivery reports (a bounce notice and nothing from a person or from us). */
export const ONLY_DELIVERY_REPORTS: Prisma.ConversationWhereInput = {
  AND: [
    { messages: { some: { classification: { in: REPORTS } } } },
    { messages: { none: { OR: [{ direction: 'OUTBOUND' }, { classification: { notIn: REPORTS } }] } } },
  ],
};

/** What the Inbox, the dashboard and every count leave out. */
export const VISIBLE_CONVERSATION: Prisma.ConversationWhereInput = { NOT: ONLY_DELIVERY_REPORTS };

const statusesOf = (b: ConversationBucket): ConversationStatus[] => (b === 'needs-reply' ? NEEDS_REPLY_STATUSES : b === 'awaiting-reply' ? AWAITING_REPLY_STATUSES : RESOLVED_STATUSES);

export const scopeWhere = (scope: MetricScope): Prisma.ConversationWhereInput => (isWorkspaceScope(scope) ? { workspaceId: scope.workspaceId } : { organizationId: scope.organizationId });

/** The Prisma filter of one bucket: the dashboard tile, the drill list and the Inbox rail all use it. */
export function conversationBucketWhere(scope: MetricScope, bucket: ConversationBucket, extra: Prisma.ConversationWhereInput = {}): Prisma.ConversationWhereInput {
  return { AND: [scopeWhere(scope), VISIBLE_CONVERSATION, { status: { in: statusesOf(bucket) } }, extra] };
}

export interface ConversationBuckets {
  needsReply: number;
  awaitingReply: number;
  resolved: number;
  /** Conversations (any status) with a message nobody has read. */
  unread: number;
  /** needs-reply + awaiting-reply + resolved. */
  total: number;
  /** Conversations in which a person (not a bounce, auto-reply or out-of-office) wrote back, and how many of those are resolved. */
  withHumanReply: number;
  resolvedWithHumanReply: number;
}

/** The three buckets for a scope (a snapshot of now; `extra` narrows e.g. to conversations created in a period). */
export async function conversationBuckets(scope: MetricScope, extra: Prisma.ConversationWhereInput = {}): Promise<ConversationBuckets> {
  const human: Prisma.ConversationWhereInput = { messages: { some: { direction: 'INBOUND', classification: MessageClassification.HUMAN_REPLY } } };
  const [needsReply, awaitingReply, resolved, unread, withHumanReply, resolvedWithHumanReply] = await Promise.all([
    prisma.conversation.count({ where: conversationBucketWhere(scope, 'needs-reply', extra) }),
    prisma.conversation.count({ where: conversationBucketWhere(scope, 'awaiting-reply', extra) }),
    prisma.conversation.count({ where: conversationBucketWhere(scope, 'resolved', extra) }),
    prisma.conversation.count({ where: { AND: [scopeWhere(scope), VISIBLE_CONVERSATION, { unread: true }, extra] } }),
    prisma.conversation.count({ where: { AND: [scopeWhere(scope), VISIBLE_CONVERSATION, human, extra] } }),
    prisma.conversation.count({ where: { AND: [conversationBucketWhere(scope, 'resolved', extra), human] } }),
  ]);
  return { needsReply, awaitingReply, resolved, unread, total: needsReply + awaitingReply + resolved, withHumanReply, resolvedWithHumanReply };
}

/**
 * Resolution rate = conversations a person wrote in that are resolved ÷ all conversations a person wrote in.
 * Campaign threads nobody replied to are not part of it (they made the old rate "2%").
 */
export function resolutionRate(b: Pick<ConversationBuckets, 'withHumanReply' | 'resolvedWithHumanReply'>): number | null {
  return b.withHumanReply > 0 ? b.resolvedWithHumanReply / b.withHumanReply : null;
}
