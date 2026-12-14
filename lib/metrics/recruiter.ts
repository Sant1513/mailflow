import { Prisma } from '@prisma/client';
import { prisma } from '@/lib/db/client';
import { blastsOpenTotals } from '@/lib/recruiterSend/openStats';
import { blastScopeSql, n, windowSql } from '@/lib/metrics/sql';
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
 * ONE definition of "Replied" for every page (owner decision, 14 Dec 2026: "per recruiter"). A recruiter replied when the address that
 * was emailed wrote back (RecruiterBlastRecipient.repliedAt, stamped by the reply scan) and the email was delivered (status SENT).
 * It is counted once per recruiter per send, and the rate is replied divided by delivered recruiters. A reply from a colleague's or an
 * alias address is NOT counted here; it lands in the Inbox and in "Replies received". The Recruiter pages, /reports/outreach and Home's
 * Recruiter row all count it with `recruiterRepliedSql` over `recruiterSentFilter` (the Gmail messages SENT in the window, by the
 * message's own sentAt), so the same send gives the same number on all of them.
 */
export const RECRUITER_VOCABULARY = {
  accepted: { label: 'Accepted', help: 'Gmail took the email for sending. Includes recruiters whose address bounced afterwards.' },
  delivered: { label: 'Delivered so far', help: 'Accepted and not bounced (yet): a bounce can still arrive for a few days.' },
  bounced: { label: 'Bounced', help: 'Accepted, then the address turned out not to exist or to refuse mail.' },
  skipped: { label: 'Skipped', help: 'Not emailed: repeat guard, blocked address or no valid address.' },
  failed: { label: 'Failed', help: 'Not emailed because of an error.' },
  waiting: { label: 'Waiting', help: 'Still to be sent.' },
  replied: { label: 'Replied', help: 'Recruiters who wrote back from the address that was emailed, out of those delivered so far. A reply from a colleague or an alias is not counted here (it is in the Inbox).' },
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
  /** Recruiters (delivered) who replied from the address that was emailed: one per recruiter per send (`recruiterRepliedSql`). */
  replied: number;
  openRate: Rated | null;
  replyRate: Rated;
  bounceRate: Rated;
}

/** The table aliases of the SQL fragments below, so a query that joins them under other names can still use them. */
export interface RecruiterAliases {
  blast: string;
  group: string;
  recipient: string;
}
const DEFAULT_ALIASES: RecruiterAliases = { blast: 'bx', group: 'g', recipient: 'r' };
const col = (alias: string, column: string) => Prisma.raw(`"${alias}"."${column}"`);

/**
 * THE Recruiter Bulk Send cohort, one row per recruiter: the Gmail messages SENT in the window (by the message's own sentAt, the
 * send ledger's rule), recruiters Gmail accepted (SENT or BOUNCED later). Needs
 * `FROM "RecruiterBlastRecipient" r JOIN "RecruiterBlastGroup" g ON g.id = r."groupId" JOIN "RecruiterBlast" bx ON bx.id = g."blastId"`.
 */
export function recruiterSentFilter(scope: MetricScope, win: MetricWindow = {}, a: RecruiterAliases = DEFAULT_ALIASES): Prisma.Sql {
  return Prisma.join(
    [
      blastScopeSql(scope, a.blast),
      Prisma.sql`${col(a.group, 'status')} = 'SENT'`,
      Prisma.sql`${col(a.group, 'recipientCount')} > 0`,
      windowSql(col(a.group, 'sentAt'), win),
      Prisma.sql`${col(a.recipient, 'status')} IN ('SENT', 'BOUNCED')`,
    ],
    ' AND ',
  );
}

/**
 * THE "Replied" of a recruiter row: delivered (status SENT) and the address that was emailed has a reply on record. Everything that
 * shows a Recruiter "Replied" (the Recruiter pages' tile and drill, the Outreach funnel and its lists, Home's Recruiter row) uses
 * this one condition.
 */
export function recruiterRepliedSql(a: RecruiterAliases = DEFAULT_ALIASES): Prisma.Sql {
  return Prisma.sql`${col(a.recipient, 'status')} = 'SENT' AND ${col(a.recipient, 'repliedAt')} IS NOT NULL`;
}

/** The same condition for Prisma's query builder (the Recruiter send page's list of recruiters who replied). A test keeps the two equal. */
export const recruiterRepliedWhere: Prisma.RecruiterBlastRecipientWhereInput = { status: 'SENT', repliedAt: { not: null } };

/** The recruiter vocabulary from recipient counts by status (pure). */
export function recruiterCountsFrom(by: Record<string, number>, opened: number | null, replied: number): RecruiterCounts {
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
  const statusRows = await prisma.$queryRaw<{ blastId: string; status: string; n: number; replied: number }[]>`
    SELECT r."blastId", r."status", count(*)::int AS n, count(*) FILTER (WHERE ${recruiterRepliedSql()})::int AS replied
    FROM "RecruiterBlastRecipient" r WHERE r."blastId" = ANY(${blastIds}::text[]) GROUP BY 1, 2`;
  const opens = await blastsOpenTotals(blasts);
  for (const b of blasts) {
    const mine = statusRows.filter((r) => r.blastId === b.id);
    out.set(b.id, recruiterCountsFrom(byStatus(mine), b.mode === 'INDIVIDUAL' ? opens.get(b.id)?.openedRecruiters ?? 0 : null, mine.reduce((t, r) => t + n(r.replied), 0)));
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

/** What the Recruiter cohort of a window holds: recruiters accepted by Gmail, how many were delivered, bounced and replied. */
export interface RecruiterWindowCounts {
  accepted: number;
  delivered: number;
  bounced: number;
  /** Recruiters (delivered) who replied from the address that was emailed (`recruiterRepliedSql`). */
  replied: number;
  replyRate: Rated;
  bounceRate: Rated;
}

/**
 * Recruiter Bulk Send over the Gmail messages SENT in the window (`recruiterSentFilter`; admin-only data: the caller decides who may
 * ask). Numerator and denominator come from the same recruiter rows, so the reply rate cannot mix two periods. A send that straddles
 * the window's edge is counted by when each of its messages went out, the way Deliverability, Outreach and Home count it.
 */
export async function recruiterEngagement(scope: MetricScope, win: MetricWindow = {}, view: RecruiterView = 'all'): Promise<RecruiterWindowCounts> {
  const conds: Prisma.Sql[] = [recruiterSentFilter(scope, win)];
  if (view === 'first') conds.push(Prisma.sql`bx."parentBlastId" IS NULL`);
  if (view === 'follow-up') conds.push(Prisma.sql`bx."parentBlastId" IS NOT NULL`);
  const [row] = await prisma.$queryRaw<{ accepted: number; delivered: number; bounced: number; replied: number }[]>`
    SELECT count(*)::int AS accepted,
           count(*) FILTER (WHERE r."status" = 'SENT')::int AS delivered,
           count(*) FILTER (WHERE r."status" = 'BOUNCED')::int AS bounced,
           count(*) FILTER (WHERE ${recruiterRepliedSql()})::int AS replied
    FROM "RecruiterBlastRecipient" r
    JOIN "RecruiterBlastGroup" g ON g."id" = r."groupId"
    JOIN "RecruiterBlast" bx ON bx."id" = g."blastId"
    WHERE ${Prisma.join(conds, ' AND ')}`;
  const accepted = n(row?.accepted), delivered = n(row?.delivered), bounced = n(row?.bounced), replied = n(row?.replied);
  return { accepted, delivered, bounced, replied, replyRate: rated(replied, delivered), bounceRate: rated(bounced, accepted) };
}

/** The Recruiter side of the reply rate: recruiters delivered by the messages sent in the window and how many replied (per recruiter). */
export async function recruiterReplyCohort(scope: MetricScope, win: MetricWindow = {}): Promise<{ sent: number; delivered: number; replied: number; replyRate: Rated }> {
  const c = await recruiterEngagement(scope, win, 'all');
  return { sent: c.accepted, delivered: c.delivered, replied: c.replied, replyRate: c.replyRate };
}
