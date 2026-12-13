import { Prisma } from '@prisma/client';
import { prisma } from '@/lib/db/client';
import { blastsOpenTotals } from '@/lib/recruiterSend/openStats';
import { isWorkspaceScope, n, windowSql } from '@/lib/metrics/sql';
import { rated, type MetricScope, type MetricWindow, type Rated } from '@/lib/metrics/types';

/**
 * Recruiter Bulk Send numbers in one vocabulary (REC-02, REC-03, REC-05, REC-07, REC-08).
 *
 *   Accepted         the recruiter was in a Gmail message that Gmail accepted (status SENT or BOUNCED): the old "sent" of the dashboard
 *   Delivered so far accepted and not bounced (status SENT). "So far": a bounce can still arrive for a few days.
 *   Bounced          accepted, then the address bounced (status BOUNCED)
 *   Skipped          not emailed on purpose (status SKIPPED). FAILED (an error) is shown apart so it is never hidden in "skipped".
 *   Waiting          PENDING or QUEUED
 *
 * Replies are found by Gmail thread, not by the address that was emailed: a recruiter who answers from a colleague's or
 * an alias address starts a conversation in the thread too (78 of 146 such conversations were lost before). Each reply
 * conversation is counted ONCE and credited to the round (first send or follow-up) that was the latest started before
 * the first reply, so the replies of the rounds of a chain add up to the chain's replies.
 */
export const RECRUITER_VOCABULARY = {
  accepted: { label: 'Accepted', help: 'Gmail took the email for sending. Includes recruiters whose address bounced afterwards.' },
  delivered: { label: 'Delivered so far', help: 'Accepted and not bounced (yet): a bounce can still arrive for a few days.' },
  bounced: { label: 'Bounced', help: 'Accepted, then the address turned out not to exist or to refuse mail.' },
  skipped: { label: 'Skipped', help: 'Not emailed: repeat guard, blocked address or no valid address.' },
  failed: { label: 'Failed', help: 'Not emailed because of an error.' },
  waiting: { label: 'Waiting', help: 'Still to be sent.' },
} as const;

export interface RecruiterCounts {
  /** Every recruiter row of the send(s). */
  recipients: number;
  accepted: number;
  delivered: number;
  bounced: number;
  skipped: number;
  failed: number;
  waiting: number;
  /** Recruiters (individual copies only) with a counted open: lib/recruiterSend/opens.ts. Null for a BCC send, which cannot say who opened, and where it was not measured. */
  opened: number | null;
  /** Reply conversations (a person wrote back), counted once and credited to the round before the reply. */
  replied: number;
  /** Of `replied`: the replier's address is not one of the recruiters emailed (a colleague or an alias). */
  repliedFromOtherAddress: number;
  openRate: Rated | null;
  replyRate: Rated;
  bounceRate: Rated;
}

/**
 * The SQL behind every Recruiter reply number: `reply_conv` / `rr` CTEs, one row per reply conversation (a person wrote in a
 * thread of a Recruiter send), with the round it is credited to (`round_id`), the chain (`root_id`) and whether it came from
 * an address that was not emailed (`other_address`). `sendFilter` narrows the conversation's own send (alias `bx`).
 */
export function recruiterReplyCte(sendFilter: Prisma.Sql = Prisma.sql`TRUE`): Prisma.Sql {
  return Prisma.sql`
    reply_conv AS (
      SELECT cv."id", cv."recruiterBlastId" AS blast_id, lower(split_part(cv."gmailThreadId", '#', 2)) AS who,
             min(COALESCE(m."receivedAt", m."sentAt")) AS first_reply
      FROM "Conversation" cv
      JOIN "ConversationMessage" m ON m."conversationId" = cv."id" AND m."direction" = 'INBOUND' AND m."classification" = 'HUMAN_REPLY'
      WHERE cv."recruiterBlastId" IS NOT NULL
      GROUP BY cv."id", cv."recruiterBlastId", cv."gmailThreadId"
    ),
    rr AS (
      SELECT rc.id, rc.who, rc.first_reply, COALESCE(bx."rootBlastId", bx.id) AS root_id, COALESCE(att.id, bx.id) AS round_id,
             NOT EXISTS (
               SELECT 1 FROM "RecruiterBlastRecipient" r JOIN "RecruiterBlast" b3 ON b3.id = r."blastId"
               WHERE (b3.id = COALESCE(bx."rootBlastId", bx.id) OR b3."rootBlastId" = COALESCE(bx."rootBlastId", bx.id)) AND r."email" = rc.who
             ) AS other_address
      FROM reply_conv rc
      JOIN "RecruiterBlast" bx ON bx.id = rc.blast_id AND ${sendFilter}
      LEFT JOIN LATERAL (
        SELECT b2.id FROM "RecruiterBlast" b2
        WHERE (b2.id = COALESCE(bx."rootBlastId", bx.id) OR b2."rootBlastId" = COALESCE(bx."rootBlastId", bx.id))
          AND COALESCE(b2."startedAt", b2."createdAt") <= rc.first_reply
        ORDER BY COALESCE(b2."startedAt", b2."createdAt") DESC, b2."round" DESC LIMIT 1
      ) att ON TRUE
    )`;
}

/** The recruiter vocabulary from recipient counts by status (pure). */
export function recruiterCountsFrom(by: Record<string, number>, opened: number | null, replied: number, repliedFromOtherAddress: number): RecruiterCounts {
  const sent = by.SENT ?? 0;
  const bounced = by.BOUNCED ?? 0;
  const accepted = sent + bounced;
  return {
    recipients: Object.values(by).reduce((a, v) => a + v, 0),
    accepted,
    delivered: sent,
    bounced,
    skipped: by.SKIPPED ?? 0,
    failed: by.FAILED ?? 0,
    waiting: (by.PENDING ?? 0) + (by.QUEUED ?? 0),
    opened,
    replied,
    repliedFromOtherAddress,
    openRate: opened === null ? null : rated(opened, sent),
    replyRate: rated(replied, sent),
    bounceRate: rated(bounced, accepted),
  };
}

const byStatus = (rows: { status: string; n: number }[]) => {
  const by: Record<string, number> = {};
  for (const r of rows) by[r.status] = (by[r.status] ?? 0) + n(r.n);
  return by;
};

/** The vocabulary counts of each send (a list page: one query per kind of number, however many sends). */
export async function recruiterCountsByBlast(blastIds: string[]): Promise<Map<string, RecruiterCounts>> {
  const out = new Map<string, RecruiterCounts>();
  if (!blastIds.length) return out;
  const blasts = await prisma.recruiterBlast.findMany({ where: { id: { in: blastIds } }, select: { id: true, mode: true, rootBlastId: true } });
  // Only the chains of these sends are read (a reply to any round of a chain can be credited to any other round of it).
  const roots = [...new Set(blasts.map((b) => b.rootBlastId ?? b.id))];
  const [statusRows, replyRows] = await Promise.all([
    prisma.$queryRaw<{ blastId: string; status: string; n: number }[]>`
      SELECT r."blastId", r."status", count(*)::int AS n FROM "RecruiterBlastRecipient" r WHERE r."blastId" = ANY(${blastIds}::text[]) GROUP BY 1, 2`,
    prisma.$queryRaw<{ round_id: string; replied: number; other: number }[]>`
      WITH ${recruiterReplyCte(Prisma.sql`COALESCE(bx."rootBlastId", bx.id) = ANY(${roots}::text[])`)}
      SELECT rr.round_id, count(*)::int AS replied, count(*) FILTER (WHERE rr.other_address)::int AS other
      FROM rr WHERE rr.round_id = ANY(${blastIds}::text[]) GROUP BY 1`,
  ]);
  const opens = await blastsOpenTotals(blasts);
  for (const b of blasts) {
    const rep = replyRows.find((r) => r.round_id === b.id);
    out.set(b.id, recruiterCountsFrom(byStatus(statusRows.filter((r) => r.blastId === b.id)), b.mode === 'INDIVIDUAL' ? opens.get(b.id)?.openedRecruiters ?? 0 : null, n(rep?.replied), n(rep?.other)));
  }
  return out;
}

/** The Gmail messages of a send as the progress bar counts them: empty groups (no recruiter left in them) are not messages (REC-07). */
export async function recruiterMessageCounts(blastId: string): Promise<{ sent: number; total: number; empty: number }> {
  const rows = await prisma.$queryRaw<{ status: string; empty: boolean; n: number }[]>`
    SELECT g."status", (g."recipientCount" = 0) AS empty, count(*)::int AS n FROM "RecruiterBlastGroup" g WHERE g."blastId" = ${blastId} GROUP BY 1, 2`;
  let sent = 0, total = 0, empty = 0;
  for (const r of rows) {
    if (r.empty) { empty += n(r.n); continue; }
    total += n(r.n);
    if (r.status === 'SENT') sent += n(r.n);
  }
  return { sent, total, empty };
}

export type RecruiterView = 'all' | 'first' | 'follow-up';

/** The sends a scope and window cover: STARTED in the window (a draft that never started is not a send). */
export function recruiterCohortFilter(scope: MetricScope, win: MetricWindow = {}, view: RecruiterView = 'all'): Prisma.Sql {
  const conds: Prisma.Sql[] = [isWorkspaceScope(scope) ? Prisma.sql`bx."workspaceId" = ${scope.workspaceId}` : Prisma.sql`bx."organizationId" = ${scope.organizationId}`, Prisma.sql`bx."startedAt" IS NOT NULL`, windowSql(Prisma.sql`bx."startedAt"`, win)];
  if (view === 'first') conds.push(Prisma.sql`bx."parentBlastId" IS NULL`);
  if (view === 'follow-up') conds.push(Prisma.sql`bx."parentBlastId" IS NOT NULL`);
  return Prisma.join(conds, ' AND ');
}

/**
 * Recruiter Bulk Send over the sends STARTED in the window (admin-only data: the caller decides who may ask).
 * Numerator and denominator come from the same sends, so the reply rate cannot mix two periods.
 */
export async function recruiterEngagement(scope: MetricScope, win: MetricWindow = {}, view: RecruiterView = 'all'): Promise<RecruiterCounts> {
  const filter = recruiterCohortFilter(scope, win, view);
  const [statusRows, replyRows] = await Promise.all([
    prisma.$queryRaw<{ status: string; n: number }[]>`
      SELECT r."status", count(*)::int AS n
      FROM "RecruiterBlastRecipient" r JOIN "RecruiterBlast" bx ON bx.id = r."blastId" WHERE ${filter} GROUP BY 1`,
    prisma.$queryRaw<{ replied: number; other: number }[]>`
      WITH ${recruiterReplyCte()}
      SELECT count(*)::int AS replied, count(*) FILTER (WHERE rr.other_address)::int AS other
      FROM rr JOIN "RecruiterBlast" bx ON bx.id = rr.round_id WHERE ${filter}`,
  ]);
  return recruiterCountsFrom(byStatus(statusRows), null, n(replyRows[0]?.replied), n(replyRows[0]?.other));
}

/** The Recruiter side of the reply rate: recruiters delivered by the sends started in the window and how many replied (thread-based). */
export async function recruiterReplyCohort(scope: MetricScope, win: MetricWindow = {}): Promise<{ sent: number; delivered: number; replied: number; replyRate: Rated }> {
  const c = await recruiterEngagement(scope, win, 'all');
  return { sent: c.accepted, delivered: c.delivered, replied: c.replied, replyRate: c.replyRate };
}
