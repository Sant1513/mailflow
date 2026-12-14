import { Prisma } from '@prisma/client';
import { prisma } from '@/lib/db/client';
import { utcTimestamp } from '@/lib/db/utcTimestamp';
import { OPEN_TOO_FAST_MS } from '@/lib/email/botDetect';
import { recruiterRepliedSql } from '@/lib/metrics/recruiter';
import { QUICK_SEND_DESCRIPTION, QUICK_SEND_ON_APPROVAL } from '@/lib/quickSend/stats';

/**
 * One ledger of every email the organization sent, whatever sent it (Super Admin → Organization):
 *   CAMPAIGN     a campaign email (EmailJob)
 *   QUICK_SEND   a Quick Send email (an EmailJob of a Quick Send campaign)
 *   RECRUITER    a Recruiter Bulk Send message (one Gmail message: a Bcc group or a single copy)
 *   INBOX_REPLY  a reply written in MailFlow's inbox or straight in Gmail in a tracked thread
 * Every row knows who LAUNCHED it (the campaign/send creator, or the mailbox owner for inbox
 * replies) and which MAILBOX carried it, so sends from someone else's mailbox (backup /
 * fallback mailboxes, recruiter sends from teammates' mailboxes) are visible. "People" counts
 * every address on the message (To + Cc + Bcc).
 */
export type LedgerSource = 'CAMPAIGN' | 'QUICK_SEND' | 'RECRUITER' | 'INBOX_REPLY';
export const LEDGER_SOURCES: LedgerSource[] = ['CAMPAIGN', 'QUICK_SEND', 'RECRUITER', 'INBOX_REPLY'];

export interface LedgerFilter {
  organizationId: string;
  from: Date;
  to: Date;
  workspaceIds?: string[];
  userIds?: string[];
  accountIds?: string[];
  sources?: LedgerSource[];
  status?: 'SENT' | 'FAILED' | 'ALL';
  borrowedOnly?: boolean;
  /** Only emails sent from the launcher's own mailbox (the opposite of borrowedOnly). */
  ownOnly?: boolean;
  /** Only emails sent from these people's mailboxes ("their mailbox was used"). */
  ownerIds?: string[];
  /** Only one campaign / Quick Send / Recruiter send / conversation. */
  refId?: string;
}

const QUICK = [QUICK_SEND_DESCRIPTION, QUICK_SEND_ON_APPROVAL];

/** The ledger as a SQL CTE (organization + time window), then the filters. */
export function ledgerSql(f: LedgerFilter): Prisma.Sql {
  const conds: Prisma.Sql[] = [Prisma.sql`TRUE`];
  if (f.workspaceIds?.length) conds.push(Prisma.sql`l.ws = ANY(${f.workspaceIds}::text[])`);
  if (f.userIds?.length) conds.push(Prisma.sql`l.launched_by = ANY(${f.userIds}::text[])`);
  if (f.accountIds?.length) conds.push(Prisma.sql`l.account_id = ANY(${f.accountIds}::text[])`);
  if (f.sources?.length) conds.push(Prisma.sql`l.source = ANY(${f.sources}::text[])`);
  if (f.status === 'SENT') conds.push(Prisma.sql`l.sent = 1`);
  if (f.status === 'FAILED') conds.push(Prisma.sql`l.failed = 1`);
  if (f.borrowedOnly) conds.push(Prisma.sql`l.borrowed`);
  if (f.ownOnly) conds.push(Prisma.sql`NOT l.borrowed`);
  if (f.ownerIds?.length) conds.push(Prisma.sql`l.owner_id = ANY(${f.ownerIds}::text[])`);
  if (f.refId) conds.push(Prisma.sql`l.ref_id = ${f.refId}`);
  // The window, as the UTC wall-clock our columns hold (see utcTimestamp: a bare Date shifts by the database's zone).
  const from = utcTimestamp(f.from);
  const to = utcTimestamp(f.to);
  return Prisma.sql`
    WITH raw AS (
      SELECT CASE WHEN c."description" = ANY(${QUICK}::text[]) THEN 'QUICK_SEND' ELSE 'CAMPAIGN' END AS source,
             COALESCE(j."sentAt", j."lastAttemptAt") AS at, c."workspaceId" AS ws, c."createdById" AS launched_by,
             j."emailProviderAccountId" AS account_id,
             1 + COALESCE(array_length(j."ccEmails", 1), 0) + COALESCE(array_length(j."bccEmails", 1), 0) AS people,
             CASE WHEN j."status" = 'SENT' THEN 1 ELSE 0 END AS sent, CASE WHEN j."status" = 'FAILED' THEN 1 ELSE 0 END AS failed,
             c."id" AS ref_id, c."name" AS ref_name,
             j."id" AS item_id, j."subject" AS subject, j."toEmail" AS to_email
      FROM "EmailJob" j JOIN "Campaign" c ON c."id" = j."campaignId"
      WHERE c."organizationId" = ${f.organizationId} AND j."status" IN ('SENT', 'FAILED')
        AND COALESCE(j."sentAt", j."lastAttemptAt") >= ${from} AND COALESCE(j."sentAt", j."lastAttemptAt") < ${to}
      UNION ALL
      SELECT 'RECRUITER', g."sentAt", b."workspaceId", b."createdById", g."accountId",
             g."recipientCount" + CASE WHEN b."mode" = 'BCC' THEN 1 ELSE 0 END + COALESCE(array_length(b."ccAddresses", 1), 0),
             CASE WHEN g."status" = 'SENT' THEN 1 ELSE 0 END, CASE WHEN g."status" = 'FAILED' THEN 1 ELSE 0 END,
             b."id", b."name", g."id", b."subject", b."toAddress"
      FROM "RecruiterBlastGroup" g JOIN "RecruiterBlast" b ON b."id" = g."blastId"
      WHERE b."organizationId" = ${f.organizationId} AND g."status" IN ('SENT', 'FAILED') AND g."recipientCount" > 0
        AND g."sentAt" >= ${from} AND g."sentAt" < ${to}
      UNION ALL
      SELECT 'INBOX_REPLY', m."sentAt", cv."workspaceId", a."userId", a."id",
             1 + COALESCE(array_length(m."cc", 1), 0) + COALESCE(array_length(m."bcc", 1), 0),
             1, 0, cv."id", cv."subject", m."id", m."subject", m."recipientEmail"
      FROM "ConversationMessage" m
      JOIN "Conversation" cv ON cv."id" = m."conversationId"
      LEFT JOIN "EmailProviderAccount" a ON a."id" = cv."emailProviderAccountId"
      WHERE cv."organizationId" = ${f.organizationId} AND m."direction" = 'OUTBOUND' AND m."status" = 'SENT'
        AND m."sentAt" >= ${from} AND m."sentAt" < ${to}
        -- campaign emails are also stored in their conversation; count them once, as campaign emails
        AND NOT EXISTS (SELECT 1 FROM "EmailJob" ej WHERE ej."gmailMessageId" = m."gmailMessageId")
    ),
    l AS (
      SELECT raw.*, acc."userId" AS owner_id,
             (raw.account_id IS NOT NULL AND acc."userId" IS DISTINCT FROM raw.launched_by) AS borrowed
      FROM raw LEFT JOIN "EmailProviderAccount" acc ON acc."id" = raw.account_id
    ),
    f AS (SELECT * FROM l WHERE ${Prisma.join(conds, ' AND ')})`;
}

const n = (v: unknown) => Number(v ?? 0);

/** The conditions that pick the human replies the ledger counts (also used to list them). */
function replyCondsSql(f: LedgerFilter): Prisma.Sql[] {
  const replyConds: Prisma.Sql[] = [Prisma.sql`cv."organizationId" = ${f.organizationId}`, Prisma.sql`m."direction" = 'INBOUND'`, Prisma.sql`m."classification" = 'HUMAN_REPLY'`, Prisma.sql`m."receivedAt" >= ${utcTimestamp(f.from)}`, Prisma.sql`m."receivedAt" < ${utcTimestamp(f.to)}`];
  if (f.workspaceIds?.length) replyConds.push(Prisma.sql`cv."workspaceId" = ANY(${f.workspaceIds}::text[])`);
  if (f.userIds?.length) replyConds.push(Prisma.sql`cv."ownerId" = ANY(${f.userIds}::text[])`);
  if (f.accountIds?.length) replyConds.push(Prisma.sql`cv."emailProviderAccountId" = ANY(${f.accountIds}::text[])`);
  // Replies follow the type and "someone else's mailbox" filters too: recruiter replies live in
  // conversations tied to a recruiter send; "borrowed" means the mailbox isn't the owner's own.
  if (f.sources?.length) {
    const recruiter = f.sources.includes('RECRUITER');
    const other = f.sources.some((s) => s !== 'RECRUITER');
    if (recruiter && !other) replyConds.push(Prisma.sql`cv."recruiterBlastId" IS NOT NULL`);
    if (other && !recruiter) replyConds.push(Prisma.sql`cv."recruiterBlastId" IS NULL`);
  }
  if (f.borrowedOnly) {
    replyConds.push(Prisma.sql`EXISTS (SELECT 1 FROM "EmailProviderAccount" ra WHERE ra."id" = cv."emailProviderAccountId" AND ra."userId" IS DISTINCT FROM cv."ownerId")`);
  }
  if (f.status === 'FAILED') replyConds.push(Prisma.sql`FALSE`);
  return replyConds;
}

/** Ids of the human replies behind the ledger's "Replies received" number, newest first. */
export async function ledgerReplyIds(f: LedgerFilter, skip: number, take: number): Promise<{ total: number; ids: string[] }> {
  const where = Prisma.join(replyCondsSql(f), ' AND ');
  const [count, rows] = await Promise.all([
    prisma.$queryRaw<any[]>`SELECT COUNT(*) n FROM "ConversationMessage" m JOIN "Conversation" cv ON cv."id" = m."conversationId" WHERE ${where}`,
    prisma.$queryRaw<any[]>`SELECT m."id" FROM "ConversationMessage" m JOIN "Conversation" cv ON cv."id" = m."conversationId" WHERE ${where} ORDER BY m."receivedAt" DESC LIMIT ${take} OFFSET ${skip}`,
  ]);
  return { total: n(count[0]?.n), ids: rows.map((r) => r.id as string) };
}

export interface LedgerRow {
  source: LedgerSource;
  at: Date | null;
  workspaceId: string | null;
  launchedBy: string | null;
  accountId: string | null;
  ownerId: string | null;
  people: number;
  sent: boolean;
  failed: boolean;
  borrowed: boolean;
  refId: string;
  refName: string | null;
  itemId: string;
  subject: string | null;
  toEmail: string | null;
}

/** The individual emails behind the ledger's numbers (one row per email / Recruiter message), newest first. */
export async function ledgerRows(f: LedgerFilter, skip: number, take: number, q?: string): Promise<{ total: number; rows: LedgerRow[] }> {
  const L = ledgerSql(f);
  const like = q ? `%${q.replace(/[%_\\]/g, (c) => `\\${c}`)}%` : null;
  const search = like ? Prisma.sql`WHERE (f.to_email ILIKE ${like} OR f.subject ILIKE ${like} OR f.ref_name ILIKE ${like})` : Prisma.empty;
  const [count, rows] = await Promise.all([
    prisma.$queryRaw<any[]>`${L} SELECT COUNT(*) n FROM f ${search}`,
    prisma.$queryRaw<any[]>`${L} SELECT f.* FROM f ${search} ORDER BY f.at DESC NULLS LAST, f.item_id LIMIT ${take} OFFSET ${skip}`,
  ]);
  return {
    total: n(count[0]?.n),
    rows: rows.map((r) => ({
      source: r.source as LedgerSource,
      at: r.at ? new Date(r.at) : null,
      workspaceId: r.ws ?? null,
      launchedBy: r.launched_by ?? null,
      accountId: r.account_id ?? null,
      ownerId: r.owner_id ?? null,
      people: n(r.people),
      sent: n(r.sent) === 1,
      failed: n(r.failed) === 1,
      borrowed: !!r.borrowed,
      refId: r.ref_id as string,
      refName: r.ref_name ?? null,
      itemId: r.item_id as string,
      subject: r.subject ?? null,
      toEmail: r.to_email ?? null,
    })),
  };
}

/** One email a person opened: a campaign / Quick Send email, or a Recruiter send's individual copy. */
interface OpenedEmail {
  source: LedgerSource;
  email: string;
  name: string | null;
  refId: string;
  refName: string | null;
  subject: string | null;
  accountId: string | null;
  sentAt: Date | null;
  hits: number;
  firstAt: Date | null;
  lastAt: Date | null;
}

/**
 * The opened emails inside the (filtered) ledger. Campaign and Quick Send emails count a real open (a
 * link scanner or preview bot does not: `automated = false`). Recruiter Bulk Send counts per recruiter
 * with the same rule as lib/recruiterSend/opens.ts countedOpens(): delivered (SENT), with at least one
 * hit that was not only in the first minute after sending. A BCC message is one email for many people,
 * so it has no person to name and is left out. The window and every other filter are the ledger's own:
 * emails SENT in it, opened since.
 *
 * The recruiters that were opened are read on their own first (some tens of thousands at most) and
 * matched to the ledger by Gmail message afterwards, in two steps. One SQL join of the ledger's
 * 150 000+ Recruiter messages with the recipients table gets a nested-loop plan that takes minutes.
 */
async function openedEmails(f: LedgerFilter): Promise<OpenedEmail[]> {
  const L = ledgerSql(f);
  const tooFast = Prisma.raw(String(OPEN_TOO_FAST_MS / 1000));
  const [campaign, recruiters] = await Promise.all([
    // The open rule of lib/metrics/engagement.ts: a hit by a person (not flagged automated) at least OPEN_TOO_FAST_MS after the send, on an email that was
    // delivered (its address is not on the bounced list from the send onwards). Scanner hits in the first minute and bounced emails no longer count as opened (INS-03).
    prisma.$queryRaw<any[]>`${L}, bounced_addr AS (
        SELECT lower(btrim(sp."email")) AS email, MIN(sp."createdAt") AS at
        FROM "EmailSuppression" sp JOIN "Workspace" w ON w."id" = sp."workspaceId"
        WHERE sp."reason" = 'BOUNCED' AND w."organizationId" = ${f.organizationId} GROUP BY 1
      )
      SELECT f.source, lower(btrim(f.to_email)) AS email, f.ref_id, f.ref_name, f.subject, f.account_id, f.at AS sent_at, o.hits, o.first_at, o.last_at
      FROM f
      LEFT JOIN bounced_addr b ON b.email = lower(btrim(f.to_email))
      JOIN LATERAL (
        SELECT COUNT(*) AS hits, MIN(e."createdAt") AS first_at, MAX(e."createdAt") AS last_at
        FROM "EmailTrackingEvent" e WHERE e."emailJobId" = f.item_id AND e."type" = 'OPEN' AND e."automated" = false
          AND e."createdAt" >= f.at + make_interval(secs => ${tooFast})
      ) o ON o.hits > 0
      WHERE f.source IN ('CAMPAIGN', 'QUICK_SEND') AND f.sent = 1 AND f.to_email IS NOT NULL AND (b.at IS NULL OR b.at < f.at)`,
    prisma.$queryRaw<any[]>`
      SELECT r."groupId" AS group_id, lower(btrim(r."email")) AS email, r."name" AS name, r."openCount"::int AS hits,
             COALESCE(r."openedAt", g."lastOpenedAt") AS first_at, COALESCE(g."lastOpenedAt", r."openedAt") AS last_at
      FROM "RecruiterBlastRecipient" r
      JOIN "RecruiterBlastGroup" g ON g."id" = r."groupId"
      JOIN "RecruiterBlast" b ON b."id" = g."blastId" AND b."mode" = 'INDIVIDUAL' AND b."organizationId" = ${f.organizationId}
      WHERE r."openCount" > 0 AND r."status" = 'SENT' AND g."status" = 'SENT'
        AND NOT (
          COALESCE(r."sentAt", g."sentAt") IS NOT NULL AND COALESCE(r."openedAt", g."lastOpenedAt") IS NOT NULL AND COALESCE(g."lastOpenedAt", r."openedAt") IS NOT NULL
          AND COALESCE(g."lastOpenedAt", r."openedAt") < COALESCE(r."sentAt", g."sentAt") + make_interval(secs => ${tooFast})
        )`,
  ]);
  const groupIds = [...new Set(recruiters.map((r) => r.group_id as string))];
  const held = groupIds.length
    ? await prisma.$queryRaw<any[]>`${L} SELECT item_id, ref_id, ref_name, subject, account_id, at FROM f WHERE source = 'RECRUITER' AND sent = 1 AND item_id = ANY(${groupIds}::text[])`
    : [];
  const heldBy = new Map(held.map((h) => [h.item_id as string, h]));
  const when = (v: unknown) => (v ? new Date(v as string) : null);

  const out: OpenedEmail[] = campaign.map((r) => ({
    source: r.source as LedgerSource, email: r.email as string, name: null, refId: r.ref_id as string, refName: r.ref_name ?? null, subject: r.subject ?? null,
    accountId: r.account_id ?? null, sentAt: when(r.sent_at), hits: n(r.hits), firstAt: when(r.first_at), lastAt: when(r.last_at),
  }));
  for (const r of recruiters) {
    const h = heldBy.get(r.group_id as string);
    if (!h) continue;
    out.push({
      source: 'RECRUITER', email: r.email as string, name: r.name ?? null, refId: h.ref_id as string, refName: h.ref_name ?? null, subject: h.subject ?? null,
      accountId: h.account_id ?? null, sentAt: when(h.at), hits: n(r.hits), firstAt: when(r.first_at), lastAt: when(r.last_at),
    });
  }
  return out;
}

/** People who opened and emails opened, for the card (one person who opened two emails counts once). */
export async function ledgerOpenTotals(f: LedgerFilter): Promise<{ people: number; emails: number }> {
  const all = await openedEmails(f);
  return { people: new Set(all.map((o) => o.email)).size, emails: all.length };
}

export interface OpenedPerson {
  email: string;
  name: string | null;
  /** How many of the filtered emails this person opened. */
  emailsOpened: number;
  firstAt: Date | null;
  lastAt: Date | null;
  /** How many campaigns / Quick Sends / Recruiter sends those emails belong to. */
  sends: number;
  sources: LedgerSource[];
  /** The newest of those emails (at most 40), newest first. */
  opened: Omit<OpenedEmail, 'email' | 'name'>[];
}

/** People who opened the filtered emails, one row per person (newest opener first), with the emails they opened. */
export async function ledgerOpenedPeople(f: LedgerFilter, skip: number, take: number, q?: string): Promise<{ total: number; people: OpenedPerson[] }> {
  const all = await openedEmails(f);
  const needle = q?.trim().toLowerCase();
  const match = needle ? all.filter((o) => [o.email, o.name, o.subject, o.refName].some((v) => v?.toLowerCase().includes(needle))) : all;
  const byPerson = new Map<string, OpenedEmail[]>();
  for (const o of match) {
    const list = byPerson.get(o.email);
    if (list) list.push(o);
    else byPerson.set(o.email, [o]);
  }
  const time = (d: Date | null) => d?.getTime() ?? 0;
  const people: OpenedPerson[] = [...byPerson.entries()].map(([email, list]) => {
    const newestFirst = [...list].sort((a, b) => time(b.lastAt) - time(a.lastAt));
    const firsts = list.map((o) => o.firstAt).filter((d): d is Date => !!d);
    return {
      email,
      name: list.find((o) => o.name)?.name ?? null,
      emailsOpened: list.length,
      firstAt: firsts.length ? new Date(Math.min(...firsts.map((d) => d.getTime()))) : null,
      lastAt: newestFirst[0]?.lastAt ?? null,
      sends: new Set(list.map((o) => o.refId)).size,
      sources: [...new Set(list.map((o) => o.source))],
      opened: newestFirst.slice(0, 40).map(({ email: _e, name: _n, ...rest }) => rest),
    };
  });
  people.sort((a, b) => time(b.lastAt) - time(a.lastAt) || a.email.localeCompare(b.email));
  return { total: people.length, people: people.slice(skip, skip + take) };
}

/** Reads the ledger's filters from a query string (days or from/to IST dates; workspace, user, mailbox, type, status, borrowed, own…). */
export function parseLedgerFilters(q: URLSearchParams, organizationId: string, now = new Date()): LedgerFilter {
  const list = (v: string | null) => (v ? v.split(',').map((s) => s.trim()).filter(Boolean).slice(0, 50) : undefined);
  const istDay = (d: string) => new Date(`${d}T00:00:00+05:30`);
  const fromQ = q.get('from');
  const toQ = q.get('to');
  let from: Date;
  let to: Date;
  if (fromQ && toQ && /^\d{4}-\d{2}-\d{2}$/.test(fromQ) && /^\d{4}-\d{2}-\d{2}$/.test(toQ)) {
    from = istDay(fromQ);
    to = new Date(istDay(toQ).getTime() + 864e5);
  } else {
    const days = [7, 30, 90, 365].includes(Number(q.get('days'))) ? Number(q.get('days')) : 30;
    to = now;
    from = new Date(to.getTime() - days * 864e5);
  }
  const types = list(q.get('type'))?.filter((t): t is LedgerSource => (LEDGER_SOURCES as string[]).includes(t));
  const status = q.get('status') === 'SENT' || q.get('status') === 'FAILED' ? (q.get('status') as 'SENT' | 'FAILED') : 'ALL';
  return {
    organizationId,
    from,
    to,
    workspaceIds: list(q.get('workspace')),
    userIds: list(q.get('user')),
    accountIds: list(q.get('mailbox')),
    sources: types,
    status,
    borrowedOnly: q.get('borrowed') === '1',
    ownOnly: q.get('own') === '1',
    ownerIds: list(q.get('owner')),
    refId: q.get('ref') || undefined,
  };
}

export interface LedgerReport {
  totals: { emails: number; people: number; failed: number; borrowed: number; senders: number; mailboxes: number; replies: number; replyRate: number | null; opened?: number; openedEmails?: number };
  bySource: { source: LedgerSource; emails: number; people: number; failed: number; borrowed: number }[];
  byDay: { day: string; source: LedgerSource; emails: number }[];
  byUser: {
    userId: string; name: string; email: string; workspace: string | null;
    emails: number; people: number; failed: number; bySource: Record<LedgerSource, number>;
    fromOwnMailbox: number; fromOthersMailboxes: number; othersUsedTheirMailbox: number; replies: number; lastAt: string | null;
  }[];
  byMailbox: { accountId: string; emailAddress: string; ownerName: string | null; emails: number; people: number; byOwner: number; byOthers: number; senders: { userId: string; name: string; emails: number }[] }[];
  borrowedPairs: { launchedBy: string; launchedByName: string; owner: string; ownerName: string; mailbox: string; accountId: string; emails: number; people: number }[];
  sends: { source: LedgerSource; refId: string; name: string; launchedBy: string; launchedByName: string; workspace: string | null; mailboxes: string[]; emails: number; people: number; failed: number; replies: number; firstAt: string; lastAt: string; borrowed: boolean }[];
}

/**
 * Every number on the Organization "Everything sent" section, for one set of filters.
 * `withOpens` adds the people who opened (a heavier read, so only the page asks; the digests do not).
 */
export async function ledgerReport(f: LedgerFilter, opts: { withOpens?: boolean } = {}): Promise<LedgerReport> {
  const L = ledgerSql(f);
  const [totals, opens, bySource, byDay, byUser, byOwner, byMailbox, pairs, sends] = await Promise.all([
    prisma.$queryRaw<any[]>`${L} SELECT COALESCE(SUM(sent),0) emails, COALESCE(SUM(CASE WHEN sent = 1 THEN people END),0) people, COALESCE(SUM(failed),0) failed,
      COALESCE(SUM(CASE WHEN borrowed AND sent = 1 THEN 1 END),0) borrowed, COUNT(DISTINCT launched_by) senders, COUNT(DISTINCT account_id) mailboxes FROM f`,
    opts.withOpens ? ledgerOpenTotals(f) : Promise.resolve(null),
    prisma.$queryRaw<any[]>`${L} SELECT source, SUM(sent) emails, SUM(CASE WHEN sent = 1 THEN people ELSE 0 END) people, SUM(failed) failed, SUM(CASE WHEN borrowed AND sent = 1 THEN 1 ELSE 0 END) borrowed FROM f GROUP BY source`,
    prisma.$queryRaw<any[]>`${L} SELECT to_char((at AT TIME ZONE 'UTC') AT TIME ZONE 'Asia/Kolkata', 'YYYY-MM-DD') AS day, source, SUM(sent) emails FROM f GROUP BY 1, 2 ORDER BY 1`,
    prisma.$queryRaw<any[]>`${L} SELECT launched_by, source, SUM(sent) emails, SUM(CASE WHEN sent = 1 THEN people ELSE 0 END) people, SUM(failed) failed,
      SUM(CASE WHEN borrowed AND sent = 1 THEN 1 ELSE 0 END) borrowed, SUM(CASE WHEN NOT borrowed AND sent = 1 THEN 1 ELSE 0 END) own, MAX(at) last_at FROM f WHERE launched_by IS NOT NULL GROUP BY launched_by, source`,
    prisma.$queryRaw<any[]>`${L} SELECT owner_id, SUM(sent) emails FROM f WHERE borrowed AND owner_id IS NOT NULL GROUP BY owner_id`,
    prisma.$queryRaw<any[]>`${L} SELECT account_id, launched_by, owner_id, SUM(sent) emails, SUM(CASE WHEN sent = 1 THEN people ELSE 0 END) people FROM f WHERE account_id IS NOT NULL GROUP BY account_id, launched_by, owner_id`,
    prisma.$queryRaw<any[]>`${L} SELECT launched_by, owner_id, account_id, SUM(sent) emails, SUM(CASE WHEN sent = 1 THEN people ELSE 0 END) people FROM f WHERE borrowed GROUP BY 1, 2, 3 ORDER BY 4 DESC LIMIT 100`,
    prisma.$queryRaw<any[]>`${L} SELECT source, ref_id, MAX(ref_name) ref_name, launched_by, MAX(ws) ws, array_agg(DISTINCT account_id) FILTER (WHERE account_id IS NOT NULL) accounts,
      SUM(sent) emails, SUM(CASE WHEN sent = 1 THEN people ELSE 0 END) people, SUM(failed) failed, MIN(at) first_at, MAX(at) last_at, BOOL_OR(borrowed) borrowed
      FROM f WHERE source <> 'INBOX_REPLY' GROUP BY source, ref_id, launched_by ORDER BY MAX(at) DESC LIMIT 200`,
  ]);

  // Names for everyone and every mailbox mentioned.
  const userIds = new Set<string>();
  const accountIds = new Set<string>();
  const wsIds = new Set<string>();
  for (const r of [...byUser, ...byOwner, ...byMailbox, ...pairs, ...sends]) {
    if (r.launched_by) userIds.add(r.launched_by);
    if (r.owner_id) userIds.add(r.owner_id);
    if (r.account_id) accountIds.add(r.account_id);
    if (r.ws) wsIds.add(r.ws);
    for (const a of r.accounts ?? []) accountIds.add(a);
  }
  const [users, accounts, workspaces] = await Promise.all([
    prisma.user.findMany({ where: { id: { in: [...userIds] } }, select: { id: true, name: true, email: true, ownedWorkspaces: { select: { name: true }, take: 1 } } }),
    prisma.emailProviderAccount.findMany({ where: { id: { in: [...accountIds] } }, select: { id: true, emailAddress: true, userId: true } }),
    prisma.workspace.findMany({ where: { id: { in: [...wsIds] } }, select: { id: true, name: true } }),
  ]);
  const userById = new Map(users.map((u) => [u.id, u]));
  const accountById = new Map(accounts.map((a) => [a.id, a]));
  const wsById = new Map(workspaces.map((w) => [w.id, w.name]));
  const nameOf = (id: string | null) => (id ? userById.get(id)?.name || userById.get(id)?.email || 'Unknown user' : 'Unknown');

  // Replies (human) in the window: per conversation owner, per recruiter send, per campaign.
  const replyConds = replyCondsSql(f);
  const repliesByOwner = await prisma.$queryRaw<any[]>`
    SELECT cv."ownerId" owner, COUNT(*) replies FROM "ConversationMessage" m JOIN "Conversation" cv ON cv."id" = m."conversationId"
    WHERE ${Prisma.join(replyConds, ' AND ')} GROUP BY 1`;
  const repliesTotal = repliesByOwner.reduce((s, r) => s + n(r.replies), 0);
  const replyByOwner = new Map(repliesByOwner.map((r) => [r.owner as string, n(r.replies)]));

  const recruiterIds = sends.filter((s) => s.source === 'RECRUITER').map((s) => s.ref_id as string);
  const campaignIds = sends.filter((s) => s.source !== 'RECRUITER').map((s) => s.ref_id as string);
  const [recruiterReplies, campaignReplies] = await Promise.all([
    recruiterIds.length
      ? prisma.$queryRaw<any[]>`SELECT r."blastId" id, COUNT(*) n FROM "RecruiterBlastRecipient" r WHERE r."blastId" = ANY(${recruiterIds}::text[]) AND ${recruiterRepliedSql()} GROUP BY 1`
      : Promise.resolve([]),
    campaignIds.length
      ? prisma.$queryRaw<any[]>`SELECT j."campaignId" id, COUNT(DISTINCT cv."id") n FROM "EmailJob" j
          JOIN "Conversation" cv ON cv."gmailThreadId" = j."gmailThreadId" AND cv."emailProviderAccountId" = j."emailProviderAccountId"
          WHERE j."campaignId" = ANY(${campaignIds}::text[]) AND EXISTS (SELECT 1 FROM "ConversationMessage" m WHERE m."conversationId" = cv."id" AND m."direction" = 'INBOUND' AND m."classification" = 'HUMAN_REPLY')
          GROUP BY 1`
      : Promise.resolve([]),
  ]);
  const repliesByRef = new Map([...recruiterReplies, ...campaignReplies].map((r) => [r.id as string, n(r.n)]));

  const t = totals[0] ?? {};
  const emails = n(t.emails);
  const empty = (): Record<LedgerSource, number> => ({ CAMPAIGN: 0, QUICK_SEND: 0, RECRUITER: 0, INBOX_REPLY: 0 });

  // Per user.
  const perUser = new Map<string, LedgerReport['byUser'][number]>();
  for (const r of byUser) {
    const id = r.launched_by as string;
    const u = userById.get(id);
    const row = perUser.get(id) ?? { userId: id, name: u?.name || u?.email || 'Unknown user', email: u?.email ?? '', workspace: u?.ownedWorkspaces[0]?.name ?? null, emails: 0, people: 0, failed: 0, bySource: empty(), fromOwnMailbox: 0, fromOthersMailboxes: 0, othersUsedTheirMailbox: 0, replies: replyByOwner.get(id) ?? 0, lastAt: null };
    row.emails += n(r.emails); row.people += n(r.people); row.failed += n(r.failed);
    row.bySource[r.source as LedgerSource] += n(r.emails);
    row.fromOwnMailbox += n(r.own); row.fromOthersMailboxes += n(r.borrowed);
    const last = r.last_at ? new Date(r.last_at).toISOString() : null;
    if (last && (!row.lastAt || last > row.lastAt)) row.lastAt = last;
    perUser.set(id, row);
  }
  for (const r of byOwner) {
    const id = r.owner_id as string;
    const existing = perUser.get(id);
    if (existing) existing.othersUsedTheirMailbox = n(r.emails);
    else {
      const u = userById.get(id);
      perUser.set(id, { userId: id, name: u?.name || u?.email || 'Unknown user', email: u?.email ?? '', workspace: u?.ownedWorkspaces[0]?.name ?? null, emails: 0, people: 0, failed: 0, bySource: empty(), fromOwnMailbox: 0, fromOthersMailboxes: 0, othersUsedTheirMailbox: n(r.emails), replies: replyByOwner.get(id) ?? 0, lastAt: null });
    }
  }

  // Per mailbox.
  const perMailbox = new Map<string, LedgerReport['byMailbox'][number]>();
  for (const r of byMailbox) {
    const acc = accountById.get(r.account_id);
    const row: LedgerReport['byMailbox'][number] = perMailbox.get(r.account_id) ?? { accountId: r.account_id, emailAddress: acc?.emailAddress ?? 'Unknown mailbox', ownerName: acc ? nameOf(acc.userId) : null, emails: 0, people: 0, byOwner: 0, byOthers: 0, senders: [] };
    row.emails += n(r.emails); row.people += n(r.people);
    if (r.launched_by && r.launched_by === r.owner_id) row.byOwner += n(r.emails); else row.byOthers += n(r.emails);
    if (r.launched_by) row.senders.push({ userId: r.launched_by, name: nameOf(r.launched_by), emails: n(r.emails) });
    perMailbox.set(r.account_id, row);
  }

  return {
    totals: { emails, people: n(t.people), failed: n(t.failed), borrowed: n(t.borrowed), senders: n(t.senders), mailboxes: n(t.mailboxes), replies: repliesTotal, replyRate: emails ? Math.round((repliesTotal / emails) * 1000) / 10 : null, ...(opens ? { opened: opens.people, openedEmails: opens.emails } : {}) },
    bySource: LEDGER_SOURCES.map((s) => {
      const r = bySource.find((x) => x.source === s);
      return { source: s, emails: n(r?.emails), people: n(r?.people), failed: n(r?.failed), borrowed: n(r?.borrowed) };
    }),
    byDay: byDay.map((r) => ({ day: r.day as string, source: r.source as LedgerSource, emails: n(r.emails) })),
    byUser: [...perUser.values()].sort((a, b) => b.emails - a.emails || b.othersUsedTheirMailbox - a.othersUsedTheirMailbox),
    byMailbox: [...perMailbox.values()].map((m) => ({ ...m, senders: m.senders.sort((a, b) => b.emails - a.emails) })).sort((a, b) => b.emails - a.emails),
    borrowedPairs: pairs.map((r) => ({ launchedBy: r.launched_by, launchedByName: nameOf(r.launched_by), owner: r.owner_id, ownerName: nameOf(r.owner_id), mailbox: accountById.get(r.account_id)?.emailAddress ?? '', accountId: r.account_id, emails: n(r.emails), people: n(r.people) })),
    sends: sends.map((r) => ({
      source: r.source as LedgerSource, refId: r.ref_id, name: r.ref_name ?? '(untitled)', launchedBy: r.launched_by, launchedByName: nameOf(r.launched_by),
      workspace: wsById.get(r.ws) ?? null, mailboxes: ((r.accounts ?? []) as string[]).map((a) => accountById.get(a)?.emailAddress ?? '').filter(Boolean),
      emails: n(r.emails), people: n(r.people), failed: n(r.failed), replies: repliesByRef.get(r.ref_id) ?? 0,
      firstAt: new Date(r.first_at).toISOString(), lastAt: new Date(r.last_at).toISOString(), borrowed: !!r.borrowed,
    })),
  };
}

/** What the filters can choose from. */
export async function ledgerOptions(organizationId: string) {
  const [workspaces, users, mailboxes] = await Promise.all([
    prisma.workspace.findMany({ where: { organizationId }, select: { id: true, name: true, owner: { select: { name: true } } }, orderBy: { name: 'asc' } }),
    prisma.user.findMany({ where: { organizationId }, select: { id: true, name: true, email: true }, orderBy: { name: 'asc' } }),
    prisma.emailProviderAccount.findMany({ where: { organizationId }, select: { id: true, emailAddress: true, status: true }, orderBy: { emailAddress: 'asc' } }),
  ]);
  return {
    workspaces: workspaces.map((w) => ({ id: w.id, name: w.owner?.name ? `${w.name} (${w.owner.name})` : w.name })),
    users: users.map((u) => ({ id: u.id, name: u.name || u.email, email: u.email })),
    mailboxes: mailboxes.map((m) => ({ id: m.id, name: m.emailAddress, status: m.status })),
  };
}
