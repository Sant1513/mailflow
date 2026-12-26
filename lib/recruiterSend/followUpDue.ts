import { Prisma } from '@prisma/client';
import { prisma } from '@/lib/db/client';
import { utcTimestamp } from '@/lib/db/utcTimestamp';
import { replySyncHealth } from '@/lib/gmail/health';

/**
 * "Follow-up due": a Recruiter Bulk Send that finished a few days ago, that nobody has followed up, and that most of its
 * recruiters have not answered. It only points at the send; it sends nothing (a follow-up is always started by a person).
 *
 * Shown on Home ("What needs you") and as a badge with a "Start follow-up" button on the Recruiter Follow-up list, from the
 * same rule, so the two cannot disagree.
 *
 * A send is left out while the mailboxes that carried it are not being read for replies (lib/gmail/health.ts): its "not
 * replied" count would be too high, and a nudge built on a wrong count is worse than none. (On 2026-12-21 the reply scan had
 * stood still for 6-16 days on 23 mailboxes without anything saying so.)
 */

/** Days after a send finished before it is due for a follow-up. */
export const FOLLOW_UP_DUE_AFTER_DAYS = 4;
/** After this many days the moment has passed: older sends are not nudged (they can still be followed up from the list). */
export const FOLLOW_UP_DUE_UNTIL_DAYS = 30;

const DAY_MS = 86_400_000;

export interface DueInput {
  /** 1 = the first email. Only a first email is nudged: a follow-up that already went out is somebody's decision. */
  round: number;
  completedAt: Date | string | null;
  /** Follow-ups started or sent from this send (any state, a draft included: someone is on it). */
  followUps: number;
  sent: number;
  replied: number;
}

export interface DueResult {
  due: boolean;
  /** Whole days since the send finished; null when it has no finish time. */
  daysSince: number | null;
  /** Recruiters who were sent the email and have not replied. */
  notReplied: number;
}

export function followUpDue(input: DueInput, now: Date): DueResult {
  const done = input.completedAt ? new Date(input.completedAt) : null;
  const daysSince = done && !Number.isNaN(done.getTime()) ? Math.floor((now.getTime() - done.getTime()) / DAY_MS) : null;
  const notReplied = Math.max(0, input.sent - input.replied);
  const due =
    input.round <= 1 && input.followUps === 0 && daysSince !== null && daysSince >= FOLLOW_UP_DUE_AFTER_DAYS && daysSince <= FOLLOW_UP_DUE_UNTIL_DAYS && notReplied > 0;
  return { due, daysSince, notReplied };
}

/** The mailboxes (lower-case addresses) whose replies are not being read properly right now. */
export async function replyReadingBehind(scope: Prisma.EmailProviderAccountWhereInput, now: Date): Promise<Set<string>> {
  const health = await replySyncHealth(scope, now.getTime());
  return new Set([...health.lagging, ...health.scanBehind, ...health.unreadable].map((m) => m.email.toLowerCase()));
}

/** Which of these sends went out (even partly) from a mailbox in `behind`: their reply counts cannot be trusted yet. */
export async function sendsOnBehindMailboxes(blastIds: string[], behind: Set<string>): Promise<Set<string>> {
  if (!blastIds.length || !behind.size) return new Set();
  const rows = await prisma.recruiterBlastGroup.findMany({
    where: { blastId: { in: blastIds }, status: 'SENT', fromEmail: { not: null } },
    distinct: ['blastId', 'fromEmail'],
    select: { blastId: true, fromEmail: true },
  });
  return new Set(rows.filter((r) => behind.has(r.fromEmail!.toLowerCase())).map((r) => r.blastId));
}

export interface DueSend {
  id: string;
  name: string;
  completedAt: Date;
  sent: number;
  replied: number;
  notReplied: number;
  daysSince: number;
}

/**
 * The sends of a Home scope that are due (oldest first), with the mailbox check applied. `scopeSql` is the RecruiterBlast alias
 * `b` scope (blastScopeSql); `mailboxScope` the matching mailbox filter.
 */
export async function dueFollowUpSends(scopeSql: Prisma.Sql, mailboxScope: Prisma.EmailProviderAccountWhereInput, now: Date, limit = 50): Promise<DueSend[]> {
  const dueBefore = utcTimestamp(new Date(now.getTime() - FOLLOW_UP_DUE_AFTER_DAYS * DAY_MS));
  const notBefore = utcTimestamp(new Date(now.getTime() - FOLLOW_UP_DUE_UNTIL_DAYS * DAY_MS));
  const rows = await prisma.$queryRaw<{ id: string; name: string; completed_at: Date; sent: bigint | number; replied: bigint | number }[]>`
    SELECT b."id", b."name", b."completedAt" AS completed_at,
           COUNT(*) FILTER (WHERE r."status" = 'SENT') AS sent,
           COUNT(*) FILTER (WHERE r."status" = 'SENT' AND r."repliedAt" IS NOT NULL) AS replied
    FROM "RecruiterBlast" b JOIN "RecruiterBlastRecipient" r ON r."blastId" = b."id"
    WHERE ${scopeSql} AND b."status" = 'COMPLETED' AND b."parentBlastId" IS NULL
      AND b."completedAt" <= ${dueBefore} AND b."completedAt" >= ${notBefore}
      AND NOT EXISTS (SELECT 1 FROM "RecruiterBlast" c WHERE c."parentBlastId" = b."id")
    GROUP BY b."id", b."name", b."completedAt"
    HAVING COUNT(*) FILTER (WHERE r."status" = 'SENT') > 0
    ORDER BY b."completedAt" ASC
    LIMIT ${limit}`;
  if (!rows.length) return [];
  const behind = await replyReadingBehind(mailboxScope, now);
  const unsure = await sendsOnBehindMailboxes(rows.map((r) => r.id), behind);
  const out: DueSend[] = [];
  for (const r of rows) {
    if (unsure.has(r.id)) continue;
    const sent = Number(r.sent);
    const replied = Number(r.replied);
    const d = followUpDue({ round: 1, completedAt: r.completed_at, followUps: 0, sent, replied }, now);
    if (d.due) out.push({ id: r.id, name: r.name, completedAt: r.completed_at, sent, replied, notReplied: d.notReplied, daysSince: d.daysSince ?? 0 });
  }
  return out;
}
