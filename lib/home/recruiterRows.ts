import { Prisma } from '@prisma/client';
import { prisma } from '@/lib/db/client';
import { utcTimestamp } from '@/lib/db/utcTimestamp';
import { recipientOpens } from '@/lib/recruiterSend/openStats';
import type { TimeWindow } from '@/lib/home/filters';
import { blastScopeSql, metricScopeOf, type HomeScope } from '@/lib/home/scope';
import { recruiterRepliedSql, recruiterSentFilter, type RecruiterAliases } from '@/lib/metrics/recruiter';

/**
 * The Recruiter KPI row's rows (REC-06): the recruiters of the sends in the window who opened, replied, or are due a follow-up.
 * The count on a tile and the list behind it come from the same query fragment, so they cannot differ
 * (drill kind `home-recruiter`, lib/home/drill.ts). The window is the send time of the Gmail message.
 *
 *   replied    the metric dictionary's one Recruiter "Replied" (lib/metrics/recruiter.ts `recruiterRepliedSql`): a delivered recruiter
 *              whose own address wrote back (RecruiterBlastRecipient.repliedAt). One row per recruiter per message, like the Recruiter
 *              pages and /reports/outreach; a reply from a colleague's address is not counted (it is in the Inbox)
 *   followup   first-round recruiters, delivered (not bounced), no reply, the message is at least `FOLLOW_UP_AFTER_DAYS` old and
 *              nobody has started a follow-up round of that send
 *   opened     individual copies with at least one counted reading (lib/recruiterSend/opens.ts decides what counts)
 */

export const FOLLOW_UP_AFTER_DAYS = 3;

const FROM = Prisma.sql`FROM "RecruiterBlastRecipient" r JOIN "RecruiterBlastGroup" g ON g."id" = r."groupId" JOIN "RecruiterBlast" b ON b."id" = g."blastId"`;
const inWindow = (win: TimeWindow) => Prisma.sql`g."status" = 'SENT' AND g."sentAt" >= ${utcTimestamp(win.from)} AND g."sentAt" < ${utcTimestamp(win.to)}`;

const ALIAS: RecruiterAliases = { blast: 'b', group: 'g', recipient: 'r' };

/** `FROM … WHERE …` of the replied recruiters: the dictionary's Recruiter cohort (messages sent in the window) and its one "Replied". */
export function repliedFrom(scope: HomeScope, win: TimeWindow): Prisma.Sql {
  return Prisma.sql`${FROM} WHERE ${recruiterSentFilter(metricScopeOf(scope), win, ALIAS)} AND ${recruiterRepliedSql(ALIAS)}`;
}

/** `FROM … WHERE …` of the recruiters due a follow-up. */
export function followUpFrom(scope: HomeScope, win: TimeWindow, now: Date): Prisma.Sql {
  const cut = utcTimestamp(new Date(now.getTime() - FOLLOW_UP_AFTER_DAYS * 86_400_000));
  return Prisma.sql`${FROM} WHERE ${blastScopeSql(scope, 'b')} AND ${inWindow(win)} AND b."parentBlastId" IS NULL AND r."status" = 'SENT' AND r."repliedAt" IS NULL
    AND g."sentAt" <= ${cut} AND NOT EXISTS (SELECT 1 FROM "RecruiterBlast" f WHERE f."parentBlastId" = b."id")`;
}

export interface OpenedRecipient {
  id: string;
  email: string;
  name: string | null;
  blastId: string;
  blastName: string;
  sentAt: Date | null;
  openCount: number;
  countedOpens: number;
  openedAt: Date | null;
  fromEmail: string | null;
  /** The subject of the send (what the recruiter saw). */
  subject: string | null;
  /** A follow-up round (it has a parent send), not the first email. */
  followUp: boolean;
}

/** Individual copies sent in the window with at least one counted reading, newest first. */
export async function openedRecipients(scope: HomeScope, win: TimeWindow): Promise<OpenedRecipient[]> {
  const rows = await prisma.$queryRaw<
    { id: string; email: string; name: string | null; blast_id: string; blast_name: string; blast_subject: string | null; follow_up: boolean; status: string; sent_at: Date | null; open_count: number; opened_at: Date | null; group_sent_at: Date | null; last_opened_at: Date | null; from_email: string | null }[]
  >`
    SELECT r."id", r."email", r."name", b."id" AS blast_id, b."name" AS blast_name, b."subject" AS blast_subject, (b."parentBlastId" IS NOT NULL) AS follow_up, r."status", r."sentAt" AS sent_at, r."openCount" AS open_count, r."openedAt" AS opened_at,
           g."sentAt" AS group_sent_at, g."lastOpenedAt" AS last_opened_at, g."fromEmail" AS from_email
    ${FROM}
    WHERE ${blastScopeSql(scope, 'b')} AND ${inWindow(win)} AND b."mode" = 'INDIVIDUAL' AND r."openCount" > 0
    ORDER BY g."sentAt" DESC, r."id"`;
  const out: OpenedRecipient[] = [];
  for (const r of rows) {
    const counted = recipientOpens({ status: r.status, sentAt: r.sent_at, openCount: r.open_count, openedAt: r.opened_at, group: { sentAt: r.group_sent_at, lastOpenedAt: r.last_opened_at } }).count;
    if (counted > 0) out.push({ id: r.id, email: r.email, name: r.name, blastId: r.blast_id, blastName: r.blast_name, sentAt: r.group_sent_at, openCount: r.open_count, countedOpens: counted, openedAt: r.opened_at, fromEmail: r.from_email, subject: r.blast_subject, followUp: r.follow_up });
  }
  return out;
}

/** The delivered individual copies the opened count is measured against. */
export async function individualDelivered(scope: HomeScope, win: TimeWindow): Promise<number> {
  const rows = await prisma.$queryRaw<{ n: bigint | number }[]>`
    SELECT COUNT(*) AS n ${FROM} WHERE ${blastScopeSql(scope, 'b')} AND ${inWindow(win)} AND b."mode" = 'INDIVIDUAL' AND r."status" = 'SENT'`;
  return Number(rows[0]?.n ?? 0);
}

/** Recruiters who replied: one per recruiter row of a message sent in the window (the same count as the Recruiter pages and Outreach). */
export async function repliedCount(scope: HomeScope, win: TimeWindow): Promise<number> {
  const rows = await prisma.$queryRaw<{ n: bigint | number }[]>`SELECT COUNT(*) AS n ${repliedFrom(scope, win)}`;
  return Number(rows[0]?.n ?? 0);
}

export async function followUpCount(scope: HomeScope, win: TimeWindow, now: Date): Promise<number> {
  const rows = await prisma.$queryRaw<{ n: bigint | number }[]>`SELECT COUNT(DISTINCT lower(r."email")) AS n ${followUpFrom(scope, win, now)}`;
  return Number(rows[0]?.n ?? 0);
}
