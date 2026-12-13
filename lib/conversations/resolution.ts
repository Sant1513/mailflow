import { ConversationStatus } from '@prisma/client';

/**
 * Conversation.resolvedAt (dashboard audit INS-16): when a conversation last turned RESOLVED or CLOSED.
 *
 * Every write that changes a conversation's `status` spreads `resolvedAtFor(...)` into its `data`, so the
 * column is right from the day it exists: set the moment the conversation is resolved, kept while it moves
 * between RESOLVED and CLOSED, cleared when it is reopened. A conversation resolved before the column existed
 * stays NULL (unknown, not "never"), until the opt-in scripts/backfill-resolved-at.ts is run.
 * tests/conversations/resolution.test.ts walks the app's sources and fails when a status write forgets it.
 */
export const RESOLVED_STATUSES: ConversationStatus[] = [ConversationStatus.RESOLVED, ConversationStatus.CLOSED];

export const isResolvedStatus = (status: ConversationStatus | string | null | undefined): boolean => status === ConversationStatus.RESOLVED || status === ConversationStatus.CLOSED;

/**
 * The `resolvedAt` part of an update that sets `next`. `previous` is the status the conversation has now
 * (pass it whenever it is known): RESOLVED to CLOSED keeps the original time, anything to RESOLVED/CLOSED
 * stamps `now`, and a move to any open status clears it.
 */
export function resolvedAtFor(next: ConversationStatus | string, previous?: ConversationStatus | string | null, now: Date = new Date()): { resolvedAt?: Date | null } {
  if (isResolvedStatus(next)) return isResolvedStatus(previous) ? {} : { resolvedAt: now };
  return { resolvedAt: null };
}
