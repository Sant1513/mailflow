import { Prisma } from '@prisma/client';
import { prisma } from '@/lib/db/client';
import { countedOpens, type CountedOpens } from '@/lib/recruiterSend/opens';

/**
 * Reading the opens of Recruiter sends from the database, always through countedOpens()
 * (lib/recruiterSend/opens.ts). Everything that shows or counts opens calls one of these, so
 * the Opened column, the tiles, the list, the follow-up audiences and the export agree.
 *
 * Only emails with a stored hit are read (a raw counter above 0), which is a third of an
 * individual send at most; the counts of the others are zero by definition.
 */

/** The send's own row plus the one Gmail message (group) that carried it. */
export interface RecipientOpenRow {
  status: string;
  sentAt: Date | null;
  openCount: number;
  openedAt: Date | null;
  group: { sentAt: Date | null; lastOpenedAt: Date | null } | null;
}

export function recipientOpens(r: RecipientOpenRow): CountedOpens {
  return countedOpens({
    status: r.status,
    sentAt: r.sentAt ?? r.group?.sentAt ?? null,
    openCount: r.openCount,
    firstOpenedAt: r.openedAt,
    lastOpenedAt: r.group?.lastOpenedAt ?? r.openedAt,
  });
}

export interface OpenTotals {
  /** Readings that count, all recruiters together. */
  opens: number;
  /** Recruiters (individual copies) with at least one reading. */
  openedRecruiters: number;
}

/**
 * Totals for sends: `opens` and `openedRecruiters`. Individual copies are counted per recruiter; a
 * BCC message is one email for up to 250 people, so only its readings are counted (no recruiters).
 */
export async function blastsOpenTotals(blasts: { id: string; mode: string }[]): Promise<Map<string, OpenTotals>> {
  const totals = new Map<string, OpenTotals>(blasts.map((b) => [b.id, { opens: 0, openedRecruiters: 0 }]));
  const individual = blasts.filter((b) => b.mode === 'INDIVIDUAL').map((b) => b.id);
  const bcc = blasts.filter((b) => b.mode !== 'INDIVIDUAL').map((b) => b.id);

  if (individual.length) {
    // One join, so a list of 25 sends is a single query rather than a per-row lookup.
    const rows = await prisma.$queryRaw<{ blastId: string; status: string; sentAt: Date | null; openCount: number; openedAt: Date | null; groupSentAt: Date | null; lastOpenedAt: Date | null }[]>(Prisma.sql`
      SELECT r."blastId", r."status", r."sentAt", r."openCount", r."openedAt", g."sentAt" AS "groupSentAt", g."lastOpenedAt"
      FROM "RecruiterBlastRecipient" r
      LEFT JOIN "RecruiterBlastGroup" g ON g."id" = r."groupId"
      WHERE r."blastId" IN (${Prisma.join(individual)}) AND r."openCount" > 0`);
    for (const r of rows) {
      const t = totals.get(r.blastId)!;
      const c = recipientOpens({ status: r.status, sentAt: r.sentAt, openCount: r.openCount, openedAt: r.openedAt, group: { sentAt: r.groupSentAt, lastOpenedAt: r.lastOpenedAt } });
      t.opens += c.count;
      if (c.count > 0) t.openedRecruiters += 1;
    }
  }
  if (bcc.length) {
    const groups = await prisma.recruiterBlastGroup.findMany({
      where: { blastId: { in: bcc }, openCount: { gt: 0 } },
      select: { blastId: true, status: true, sentAt: true, openCount: true, firstOpenedAt: true, lastOpenedAt: true },
    });
    for (const g of groups) totals.get(g.blastId)!.opens += countedOpens({ status: g.status, sentAt: g.sentAt, openCount: g.openCount, firstOpenedAt: g.firstOpenedAt, lastOpenedAt: g.lastOpenedAt }).count;
  }
  return totals;
}

/**
 * The recruiters of one INDIVIDUAL send that count as opened, most readings first: exactly the rows
 * blastsOpenTotals() counts for the "Recruiters who opened" tile (REC-01), so the list behind the tile
 * has the number clicked. Read through countedOpens(), never from the raw counter, which also holds
 * scanner hits and hits on bounced mail.
 */
export async function openedRecipients(blastId: string, search?: string | null): Promise<{ id: string; opens: CountedOpens }[]> {
  const rows = await prisma.recruiterBlastRecipient.findMany({
    where: {
      blastId,
      openCount: { gt: 0 },
      ...(search ? { OR: [{ email: { contains: search, mode: 'insensitive' } }, { name: { contains: search, mode: 'insensitive' } }] } : {}),
    },
    select: { id: true, email: true, status: true, sentAt: true, openedAt: true, openCount: true, repliedAt: true, group: { select: { sentAt: true, lastOpenedAt: true } } },
  });
  return rows
    .map((r) => ({ r, opens: recipientOpens(r) }))
    .filter(({ opens }) => opens.count > 0)
    .sort((a, b) => (b.r.repliedAt?.getTime() ?? -Infinity) - (a.r.repliedAt?.getTime() ?? -Infinity) || b.opens.count - a.opens.count || a.r.email.localeCompare(b.r.email))
    .map(({ r, opens }) => ({ id: r.id, opens }));
}

export async function blastOpenTotals(blast: { id: string; mode: string }): Promise<OpenTotals> {
  return (await blastsOpenTotals([blast])).get(blast.id)!;
}

/** The Gmail messages (groups) of a send with the counted opens in place of the stored counter. */
export async function withGroupOpens<G extends { id: string; status: string; sentAt: Date | null; openCount: number; firstOpenedAt: Date | null; lastOpenedAt: Date | null }>(groups: G[], mode: string): Promise<G[]> {
  const individual = mode === 'INDIVIDUAL';
  const statusOf = new Map<string, string>();
  if (individual) {
    const ids = groups.filter((g) => g.openCount > 0).map((g) => g.id);
    if (ids.length) {
      const rows = await prisma.recruiterBlastRecipient.findMany({ where: { groupId: { in: ids } }, select: { groupId: true, status: true } });
      for (const r of rows) if (r.groupId) statusOf.set(r.groupId, r.status);
    }
  }
  return groups.map((g) => {
    const c = countedOpens({ status: individual ? statusOf.get(g.id) ?? g.status : g.status, sentAt: g.sentAt, openCount: g.openCount, firstOpenedAt: g.firstOpenedAt, lastOpenedAt: g.lastOpenedAt });
    return { ...g, openCount: c.count, firstOpenedAt: c.at };
  });
}

/** Last stored hit of each Gmail message (group), for readers that only hold the recruiter rows. */
export async function lastOpenedByGroup(groupIds: string[]): Promise<Map<string, Date | null>> {
  const out = new Map<string, Date | null>();
  const unique = [...new Set(groupIds)];
  for (let i = 0; i < unique.length; i += 5000) {
    const rows = await prisma.recruiterBlastGroup.findMany({ where: { id: { in: unique.slice(i, i + 5000) } }, select: { id: true, lastOpenedAt: true } });
    for (const r of rows) out.set(r.id, r.lastOpenedAt);
  }
  return out;
}

export const RECIPIENTS_PER_PAGE = 200;

export interface RecipientPageRow {
  email: string;
  name: string | null;
  status: string;
  skipReason: string | null;
  sentAt: Date | null;
  repliedAt: Date | null;
  /** Counted opens (not the stored counter) and when. */
  openCount: number;
  openedAt: Date | null;
  /** Stored hits that do not count (a bounced email's, a scanner's), for the tooltip. */
  opensIgnored: number;
}

const rowSelect = { id: true, email: true, name: true, status: true, skipReason: true, sentAt: true, openedAt: true, openCount: true, repliedAt: true } as const;

/**
 * One page of a send's recruiters: replied first, then by counted opens, then by address. Sorting by
 * the counted opens (not the stored counter) keeps a bounced or scanner-only email from sitting at
 * the top, so the people who really opened are on page one. Individual copies only need the few
 * emails that have a reply or a stored hit loaded and sorted; everyone else follows in address order.
 */
export async function recipientsPage(blast: { id: string; mode: string }, page: number, pageSize = RECIPIENTS_PER_PAGE): Promise<RecipientPageRow[]> {
  const skip = (Math.max(1, page) - 1) * pageSize;
  const plain = (r: { sentAt: Date | null; openedAt: Date | null; openCount: number } & Omit<RecipientPageRow, 'openCount' | 'openedAt' | 'opensIgnored'>, c: CountedOpens): RecipientPageRow => ({
    email: r.email, name: r.name, status: r.status, skipReason: r.skipReason, sentAt: r.sentAt, repliedAt: r.repliedAt, openCount: c.count, openedAt: c.at, opensIgnored: c.ignored,
  });
  const none: CountedOpens = { count: 0, at: null, ignored: 0, why: null };

  if (blast.mode !== 'INDIVIDUAL') {
    const rows = await prisma.recruiterBlastRecipient.findMany({ where: { blastId: blast.id }, orderBy: [{ repliedAt: { sort: 'desc', nulls: 'last' } }, { email: 'asc' }], skip, take: pageSize, select: rowSelect });
    return rows.map((r) => plain(r, none));
  }

  const candidates = await prisma.recruiterBlastRecipient.findMany({
    where: { blastId: blast.id, OR: [{ repliedAt: { not: null } }, { openCount: { gt: 0 } }] },
    select: { ...rowSelect, group: { select: { sentAt: true, lastOpenedAt: true } } },
  });
  const counted = new Map<string, CountedOpens>();
  const head = candidates
    .map((r) => {
      const c = recipientOpens(r);
      counted.set(r.id, c);
      return { r, c };
    })
    .filter(({ r, c }) => r.repliedAt || c.count > 0)
    .sort((a, b) => (b.r.repliedAt?.getTime() ?? -Infinity) - (a.r.repliedAt?.getTime() ?? -Infinity) || b.c.count - a.c.count || a.r.email.localeCompare(b.r.email));

  const rows: RecipientPageRow[] = head.slice(skip, skip + pageSize).map(({ r, c }) => plain(r, c));
  const need = pageSize - rows.length;
  if (need > 0) {
    const tail = await prisma.recruiterBlastRecipient.findMany({
      where: { blastId: blast.id, id: { notIn: head.map(({ r }) => r.id) } },
      orderBy: { email: 'asc' },
      skip: Math.max(0, skip - head.length),
      take: need,
      select: rowSelect,
    });
    for (const r of tail) rows.push(plain(r, counted.get(r.id) ?? none));
  }
  return rows;
}
