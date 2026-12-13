import type { Prisma } from '@prisma/client';

/**
 * "Active users" (dashboard audit ADM-09): ACTIVE people who made an authenticated request since `since`
 * (User.lastSeenAt), or signed in since then (User.lastLoginAt: still counted, so the number is right during the days
 * after lastSeenAt starts being written and for anyone who signed in but has not made a request yet).
 * One definition: the Organization page's tile and its drill-down both use this where-clause, and so does any report.
 */
export function activeUsersWhere(since: Date): Prisma.UserWhereInput {
  return { status: 'ACTIVE', OR: [{ lastSeenAt: { gte: since } }, { lastLoginAt: { gte: since } }] };
}

/** The same rule as SQL text for an independent check (tests and the audit's repro queries). */
export const ACTIVE_USERS_SQL = `u."status" = 'ACTIVE' AND (u."lastSeenAt" >= $SINCE OR u."lastLoginAt" >= $SINCE)`;
