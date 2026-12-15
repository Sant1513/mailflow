import { Prisma, Role } from '@prisma/client';
import { prisma } from '@/lib/db/client';
import { DrillError, emailJobs, ist, type DrillQuery, type DrillResult, type DrillRow, type DrillField } from '@/lib/analytics/drill';
import { campaignOutcomeIds } from '@/lib/metrics/engagement';
import { istRange } from '@/lib/dates/istRange';
import { CHANNELS, CHANNEL_LABEL, type Channel } from '@/lib/home/filters';
import { SEND_CHANNEL_LABEL, channelsFor, cohortWith, type SendChannel } from '@/lib/home/cohort';
import { metricScopeOf, type HomeScope } from '@/lib/home/scope';
import { categoryLabel } from '@/lib/home/thresholds';
import { replyMessageWhere } from '@/lib/metrics/replies';
import { HOME_METRICS, homeDrillParams, type HomeMetric } from '@/lib/home/drillParams';
import { FOLLOW_UP_AFTER_DAYS, followUpFrom, openedRecipients, repliedFrom, type OpenedRecipient } from '@/lib/home/recruiterRows';

/**
 * The rows behind every Home and Deliverability & Health number (drill kind `home-cohort`): the send cohort of
 * lib/home/cohort.ts, filtered exactly as the number was. The tile and the list are the same SQL (`cohortWith`), so the count on
 * the tile equals the total at the top of the list (tests/home/drill.db.test.ts proves it).
 *
 *   metric   sent       one row per send (a person emailed once per send)            ← "Emails sent"
 *            people     one row per different person                                  ← "People emailed"
 *            delivered  sends that did not hard-bounce                                ← "Delivered"
 *            bounced    sends whose address hard-bounced                              ← "Bounced"
 *            unsub      people who unsubscribed after being emailed                   ← "Unsubscribed"
 *   channel  all | campaign | quick | recruiter   (Recruiter Bulk Send is for admins only)
 *   accountId, category   optional: one mailbox, one bounce reason
 *   since / until         the window, as the page counted it (ISO instants or IST days)
 *
 * Registered in lib/analytics/drill.ts by one line that imports this file lazily (no import cycle).
 */

type Loaded = Omit<DrillResult, 'kind' | 'page' | 'pageSize'>;

export { HOME_METRICS, homeDrillParams, type HomeMetric };

const METRIC_TITLE: Record<HomeMetric, string> = {
  sent: 'Emails sent',
  people: 'People emailed',
  delivered: 'Delivered (sent and not bounced)',
  bounced: 'Bounced (hard bounces)',
  unsub: 'People who unsubscribed after being emailed',
};

const num = (v: unknown): number => Number(v ?? 0);

/** The scope a drill request means, from what the drill route derived from the session. */
export function homeScopeOfDrill(c: Pick<DrillQuery, 'scope' | 'organizationId' | 'isSuperAdmin' | 'isAdmin'>): HomeScope {
  return {
    organizationId: c.organizationId,
    workspaceId: 'workspaceId' in c.scope ? c.scope.workspaceId : null,
    userId: '',
    role: c.isSuperAdmin ? Role.SUPER_ADMIN : c.isAdmin ? Role.ADMIN : Role.OPERATOR,
  };
}

/** The window of the drill; a missing end means the last 30 days (never "all time": a cohort needs a window). */
function windowOfDrill(c: DrillQuery): { from: Date; to: Date } {
  const r = istRange(c.since, c.until);
  const to = r.lt ?? new Date(Date.now() + 1);
  const from = r.gte ?? new Date(to.getTime() - 30 * 86_400_000);
  return { from, to };
}

interface SendRow { channel: SendChannel; account_id: string | null; person: string; bounced: boolean; category: string | null; unsub: boolean; ref_id: string; ws: string; at: Date }
interface PersonRow { person: string; sends: bigint | number; last_at: Date; bounced: boolean; unsub: boolean; channels: string[]; last_ref: string; last_channel: SendChannel; last_account: string | null }

export async function homeCohortDrill(c: DrillQuery): Promise<Loaded> {
  const scope = homeScopeOfDrill(c);
  const metric = (HOME_METRICS as readonly string[]).includes(c.params.get('metric') ?? '') ? (c.params.get('metric') as HomeMetric) : 'sent';
  const rawChannel = c.params.get('channel') ?? 'all';
  const channel: Channel = (CHANNELS as readonly string[]).includes(rawChannel) ? (rawChannel as Channel) : 'all';
  if (channel === 'recruiter' && !c.isAdmin) throw new DrillError('Only an Admin can open this.', 403);
  const channels = channelsFor(channel, scope);
  const win = windowOfDrill(c);

  const accountId = c.params.get('accountId');
  let accountName: string | null = null;
  if (accountId) {
    if (!/^[A-Za-z0-9_-]{1,64}$/.test(accountId)) throw new DrillError('Not a valid mailbox.');
    // The drill does not know which person is asking, so (like Mailbox sends) any mailbox of the workspace in view is allowed; another workspace's is not.
    const a = await prisma.emailProviderAccount.findFirst({ where: { id: accountId, organizationId: scope.organizationId, ...(scope.workspaceId ? { workspaceId: scope.workspaceId } : {}) }, select: { emailAddress: true } });
    if (!a) throw new DrillError('That mailbox is not available to you.', 403);
    accountName = a.emailAddress;
  }
  const category = c.params.get('category');
  if (category && !/^[A-Z_]{1,40}$/.test(category)) throw new DrillError('Not a valid reason.');

  const what = [METRIC_TITLE[metric], channel === 'all' ? null : CHANNEL_LABEL[channel], accountName, category ? `reason: ${categoryLabel(category)}` : null].filter(Boolean).join(' · ');
  const description = `Counted from the emails sent between ${ist(win.from)} and ${ist(new Date(win.to.getTime() - 1))} (India time). A bounce is a hard bounce of that address, found by the mailbox scan, even if it arrived after the window.`;
  if (!channels.length) return { title: what, description, total: 0, rows: [], note: 'There is nothing to show for this channel.' };

  const conds: Prisma.Sql[] = [Prisma.sql`TRUE`];
  if (metric === 'delivered') conds.push(Prisma.sql`NOT bounced`);
  if (metric === 'bounced') conds.push(Prisma.sql`bounced`);
  if (metric === 'unsub') conds.push(Prisma.sql`unsub`);
  if (accountId) conds.push(Prisma.sql`account_id = ${accountId}`);
  if (category) {
    conds.push(Prisma.sql`bounced`);
    conds.push(category === 'UNCATEGORISED' ? Prisma.sql`category IS NULL` : Prisma.sql`category = ${category}`);
  }
  if (c.q) conds.push(Prisma.sql`person ILIKE ${`%${c.q.replace(/[%_\\]/g, (ch) => `\\${ch}`)}%`}`);
  const where = Prisma.join(conds, ' AND ');
  const cw = cohortWith(scope, win, channels);
  const byPerson = metric === 'people' || metric === 'unsub';

  const countRows = byPerson
    ? await prisma.$queryRaw<{ n: bigint | number }[]>`${cw} SELECT COUNT(DISTINCT person) AS n FROM cohort WHERE ${where}`
    : await prisma.$queryRaw<{ n: bigint | number }[]>`${cw} SELECT COUNT(*) AS n FROM cohort WHERE ${where}`;
  const total = num(countRows[0]?.n);

  let rows: DrillRow[];
  if (byPerson) {
    const list = await prisma.$queryRaw<PersonRow[]>`
      ${cw}
      SELECT person, COUNT(*) AS sends, MAX(at) AS last_at, BOOL_OR(bounced) AS bounced, BOOL_OR(unsub) AS unsub, ARRAY_AGG(DISTINCT channel) AS channels,
             (ARRAY_AGG(ref_id ORDER BY at DESC))[1] AS last_ref, (ARRAY_AGG(channel ORDER BY at DESC))[1] AS last_channel, (ARRAY_AGG(account_id ORDER BY at DESC))[1] AS last_account
      FROM cohort WHERE ${where} GROUP BY person ORDER BY MAX(at) DESC, person LIMIT ${c.take} OFFSET ${c.skip}`;
    const names = await lookups(list.map((r) => ({ channel: r.last_channel, ref: r.last_ref, account: r.last_account, ws: null })));
    rows = list.map((r) => ({
      id: r.person,
      title: r.person,
      subtitle: `${num(r.sends)} email${num(r.sends) === 1 ? '' : 's'} · ${r.channels.map((x) => SEND_CHANNEL_LABEL[x as SendChannel] ?? x).join(', ')}`,
      badge: r.unsub ? { text: 'Unsubscribed', tone: 'warn' } : r.bounced ? { text: 'Bounced', tone: 'bad' } : { text: 'Emailed', tone: 'neutral' },
      at: ist(new Date(r.last_at)) ?? undefined,
      href: refHref(r.last_channel, r.last_ref),
      fields: compactFields([
        field('Person', r.person),
        field('Emails in this window', num(r.sends)),
        field('Latest', ist(new Date(r.last_at))),
        field('Channels', r.channels.map((x) => SEND_CHANNEL_LABEL[x as SendChannel] ?? x).join(', ')),
        field('Latest send', names.ref(r.last_channel, r.last_ref), { href: refHref(r.last_channel, r.last_ref) }),
        field('Latest mailbox', names.account(r.last_account)),
        field('Bounced', yesNo(r.bounced)),
        field('Unsubscribed', yesNo(r.unsub)),
      ]),
    }));
  } else {
    const list = await prisma.$queryRaw<SendRow[]>`
      ${cw}
      SELECT channel, account_id, person, bounced, category, unsub, ref_id, ws, at FROM cohort WHERE ${where} ORDER BY at DESC, person, ref_id LIMIT ${c.take} OFFSET ${c.skip}`;
    const names = await lookups(list.map((r) => ({ channel: r.channel, ref: r.ref_id, account: r.account_id, ws: r.ws })));
    rows = list.map((r) => ({
      id: `${r.ref_id}:${r.person}:${new Date(r.at).getTime()}`,
      title: r.person,
      subtitle: `${names.ref(r.channel, r.ref_id) ?? SEND_CHANNEL_LABEL[r.channel]} · ${SEND_CHANNEL_LABEL[r.channel]}`,
      badge: r.bounced ? { text: r.category ? `Bounced · ${categoryLabel(r.category)}` : 'Bounced', tone: 'bad' } : r.unsub ? { text: 'Unsubscribed', tone: 'warn' } : { text: 'Delivered', tone: 'good' },
      at: ist(new Date(r.at)) ?? undefined,
      href: refHref(r.channel, r.ref_id),
      fields: compactFields([
        field('Person', r.person),
        field('Channel', SEND_CHANNEL_LABEL[r.channel]),
        field(r.channel === 'recruiter' ? 'Recruiter send' : 'Campaign', names.ref(r.channel, r.ref_id), { href: refHref(r.channel, r.ref_id) }),
        field('Sent', ist(new Date(r.at))),
        field('Sent from mailbox', names.account(r.account_id)),
        field('Workspace', names.workspace(r.ws)),
        field('Bounced', yesNo(r.bounced)),
        field('Bounce reason', r.bounced ? categoryLabel(r.category ?? 'UNCATEGORISED') : null),
        field('Unsubscribed afterwards', yesNo(r.unsub)),
      ]),
    }));
  }
  return { title: what, description, total, rows };
}

// ── small helpers ────────────────────────────────────────────────────────────

const yesNo = (b: boolean) => (b ? 'Yes' : 'No');
const field = (label: string, value: string | number | null | undefined, extra: Partial<DrillField> = {}): DrillField | null => (value === null || value === undefined || value === '' ? null : { label, value: String(value), ...extra });
const compactFields = (xs: (DrillField | null)[]): DrillField[] => xs.filter((x): x is DrillField => !!x);
const refHref = (channel: SendChannel, id: string): string => (channel === 'recruiter' ? `/recruiter-send/${id}` : `/campaigns/${id}`);

async function lookups(items: { channel: SendChannel; ref: string; account: string | null; ws: string | null }[]) {
  const campaignIds = [...new Set(items.filter((i) => i.channel !== 'recruiter').map((i) => i.ref))];
  const blastIds = [...new Set(items.filter((i) => i.channel === 'recruiter').map((i) => i.ref))];
  const accountIds = [...new Set(items.map((i) => i.account).filter((x): x is string => !!x))];
  const wsIds = [...new Set(items.map((i) => i.ws).filter((x): x is string => !!x))];
  const [campaigns, blasts, accounts, workspaces] = await Promise.all([
    campaignIds.length ? prisma.campaign.findMany({ where: { id: { in: campaignIds } }, select: { id: true, name: true } }) : Promise.resolve([]),
    blastIds.length ? prisma.recruiterBlast.findMany({ where: { id: { in: blastIds } }, select: { id: true, name: true } }) : Promise.resolve([]),
    accountIds.length ? prisma.emailProviderAccount.findMany({ where: { id: { in: accountIds } }, select: { id: true, emailAddress: true } }) : Promise.resolve([]),
    wsIds.length ? prisma.workspace.findMany({ where: { id: { in: wsIds } }, select: { id: true, name: true } }) : Promise.resolve([]),
  ]);
  const cName = new Map(campaigns.map((x) => [x.id, x.name]));
  const bName = new Map(blasts.map((x) => [x.id, x.name]));
  const aName = new Map(accounts.map((x) => [x.id, x.emailAddress]));
  const wName = new Map(workspaces.map((x) => [x.id, x.name]));
  return {
    ref: (channel: SendChannel, id: string) => (channel === 'recruiter' ? bName.get(id) : cName.get(id)) ?? null,
    account: (id: string | null) => (id ? aName.get(id) ?? null : null),
    workspace: (id: string | null) => (id ? wName.get(id) ?? null : null),
  };
}


// ── the Recruiter KPI row (drill kind `home-recruiter`) ───────────────────────────────────

export const RECRUITER_METRICS = ['opened', 'replied', 'followup'] as const;
export type RecruiterMetric = (typeof RECRUITER_METRICS)[number];

const RECRUITER_TITLE: Record<RecruiterMetric, string> = {
  opened: 'Recruiters who opened (individual copies, counted readings)',
  replied: 'Recruiters who replied (delivered, wrote back from the address emailed)',
  followup: `Recruiters due a follow-up (no reply, ${FOLLOW_UP_AFTER_DAYS}+ days since the first email, no follow-up started)`,
};

/** The moment the tile was counted (the page passes it as `asOf`), so the follow-up cut-off is the same in the list. */
function asOfOf(c: DrillQuery): Date {
  const raw = c.params.get('asOf');
  const d = raw ? new Date(raw) : null;
  return d && !Number.isNaN(d.getTime()) ? d : new Date();
}

export async function homeRecruiterDrill(c: DrillQuery): Promise<Loaded> {
  if (!c.isAdmin) throw new DrillError('Only an Admin can open this.', 403);
  const scope = homeScopeOfDrill(c);
  const win = windowOfDrill(c);
  const metric = (RECRUITER_METRICS as readonly string[]).includes(c.params.get('metric') ?? '') ? (c.params.get('metric') as RecruiterMetric) : 'replied';
  const description = `Recruiters in Recruiter Bulk Sends whose message left a mailbox between ${ist(win.from)} and ${ist(new Date(win.to.getTime() - 1))} (India time).`;
  const q = c.q ? c.q.toLowerCase() : null;

  if (metric === 'opened') {
    const all = (await openedRecipients(scope, win)).filter((r) => !q || r.email.toLowerCase().includes(q) || (r.name ?? '').toLowerCase().includes(q));
    const page = all.slice(c.skip, c.skip + c.take);
    return {
      title: RECRUITER_TITLE.opened,
      description,
      total: all.length,
      rows: page.map((r) => ({
        id: r.id,
        title: r.name ? `${r.name} <${r.email}>` : r.email,
        subtitle: r.blastName,
        badge: { text: `${r.countedOpens} counted open${r.countedOpens === 1 ? '' : 's'}`, tone: 'info' as const },
        at: ist(r.sentAt) ?? undefined,
        href: `/recruiter-send/${r.blastId}`,
        fields: compactFields([field('Recruiter', r.name ? `${r.name} <${r.email}>` : r.email), field('Recruiter send', r.blastName, { href: `/recruiter-send/${r.blastId}` }), field('Sent', ist(r.sentAt)), field('Sent from mailbox', r.fromEmail), field('Counted opens', r.countedOpens), field('First opened', ist(r.openedAt))]),
      })),
    };
  }

  const from = metric === 'replied' ? repliedFrom(scope, win) : followUpFrom(scope, win, asOfOf(c));
  const search = q ? Prisma.sql` AND (lower(r."email") LIKE ${`%${q.replace(/[%_\\]/g, (ch) => `\\${ch}`)}%`} OR lower(COALESCE(r."name", '')) LIKE ${`%${q.replace(/[%_\\]/g, (ch) => `\\${ch}`)}%`})` : Prisma.empty;
  type RecruiterRow = { id: string; email: string; name: string | null; times: bigint | number; sent_at: Date; replied_at: Date | null; blast_id: string; blast_name: string; from_email: string | null };
  // Replied lists one row per recruiter row (the tile counts those, like the Recruiter pages and Outreach); the follow-up list is one row per
  // different recruiter (a person due a follow-up is one person however many sends they are in).
  const [count, list] = await Promise.all([
    metric === 'replied'
      ? prisma.$queryRaw<{ n: bigint | number }[]>`SELECT COUNT(*) AS n ${from} ${search}`
      : prisma.$queryRaw<{ n: bigint | number }[]>`SELECT COUNT(DISTINCT lower(r."email")) AS n ${from} ${search}`,
    metric === 'replied'
      ? prisma.$queryRaw<RecruiterRow[]>`
          SELECT r."id" AS id, lower(r."email") AS email, r."name" AS name, 1 AS times, g."sentAt" AS sent_at, r."repliedAt" AS replied_at, b."id" AS blast_id, b."name" AS blast_name, g."fromEmail" AS from_email
          ${from} ${search} ORDER BY g."sentAt" DESC, r."id" LIMIT ${c.take} OFFSET ${c.skip}`
      : prisma.$queryRaw<RecruiterRow[]>`
          SELECT lower(r."email") AS id, lower(r."email") AS email, (ARRAY_AGG(r."name" ORDER BY g."sentAt" DESC))[1] AS name, COUNT(*) AS times, MAX(g."sentAt") AS sent_at, MAX(r."repliedAt") AS replied_at,
                 (ARRAY_AGG(b."id" ORDER BY g."sentAt" DESC))[1] AS blast_id, (ARRAY_AGG(b."name" ORDER BY g."sentAt" DESC))[1] AS blast_name, (ARRAY_AGG(g."fromEmail" ORDER BY g."sentAt" DESC))[1] AS from_email
          ${from} ${search} GROUP BY lower(r."email") ORDER BY MAX(g."sentAt") DESC, lower(r."email") LIMIT ${c.take} OFFSET ${c.skip}`,
  ]);
  return {
    title: RECRUITER_TITLE[metric],
    description,
    total: num(count[0]?.n),
    rows: list.map((r) => ({
      id: r.id,
      title: r.name ? `${r.name} <${r.email}>` : r.email,
      subtitle: `${r.blast_name}${num(r.times) > 1 ? ` · emailed ${num(r.times)} times in this window` : ''}`,
      badge: metric === 'replied' ? { text: 'Replied', tone: 'good' as const } : { text: 'No reply yet', tone: 'warn' as const },
      at: ist(new Date(r.sent_at)) ?? undefined,
      href: `/recruiter-send/${r.blast_id}`,
      fields: compactFields([field('Recruiter', r.name ? `${r.name} <${r.email}>` : r.email), field('Latest send', r.blast_name, { href: `/recruiter-send/${r.blast_id}` }), field('Sent', ist(new Date(r.sent_at))), field('Sent from mailbox', r.from_email), field('Replied', ist(r.replied_at ? new Date(r.replied_at) : null))]),
    })),
  };
}

// ── emails a person opened, every channel (drill kind `emails-opened`) ───────────────────────

/**
 * The rows behind the Dashboard's "Emails opened" and "Open rate": the Campaign and Quick Send emails a person opened (the metric
 * dictionary's "opened" cohort, as before) together with the Recruiter Bulk Send individual copies that have a counted reading
 * (`openedRecipients`, the very rows the Recruiter row's "Opened" tile counts), newest send first, one list. Recruiter mail is for
 * admins only, and a list narrowed to one campaign, batch or person stays campaign-only. The total is the two counts added, so the tile
 * and the list agree.
 */
export async function emailsOpenedDrill(c: DrillQuery): Promise<Loaded> {
  const win = windowOfDrill(c);
  const withRecruiter = c.isAdmin && !c.campaignId && !c.batchId && !c.userId;
  const needed = c.skip + c.take;
  const q = c.q ? c.q.toLowerCase() : null;
  const [camp, copiesAll] = await Promise.all([
    campaignOutcomeIds(c.scope, { from: win.from, to: win.to }, 'opened', { campaignId: c.campaignId, userId: c.userId, batchId: c.batchId, accountId: c.params.get('accountId') ?? undefined, search: c.q }, { skip: 0, take: needed }),
    withRecruiter ? openedRecipients(homeScopeOfDrill(c), win) : Promise.resolve([] as OpenedRecipient[]),
  ]);
  const copies = q ? copiesAll.filter((r) => [r.email, r.name, r.blastName, r.subject].some((v) => (v ?? '').toLowerCase().includes(q))) : copiesAll;

  // One list, newest send first: the first `needed` of each source are all the page can need.
  const sentAt = new Map((camp.ids.length ? await prisma.emailJob.findMany({ where: { id: { in: camp.ids } }, select: { id: true, sentAt: true } }) : []).map((j) => [j.id, j.sentAt?.getTime() ?? 0]));
  type Entry = { t: number; key: string; job?: string; copy?: OpenedRecipient };
  const entries: Entry[] = [
    ...camp.ids.map((id): Entry => ({ t: sentAt.get(id) ?? 0, key: id, job: id })),
    ...copies.map((r): Entry => ({ t: r.sentAt?.getTime() ?? 0, key: r.id, copy: r })),
  ].sort((a, b) => b.t - a.t || (a.key < b.key ? -1 : a.key > b.key ? 1 : 0));
  const page = entries.slice(c.skip, c.skip + c.take);

  const jobIds = page.flatMap((e) => (e.job ? [e.job] : []));
  const jobRows = jobIds.length ? (await emailJobs({ ...c, skip: 0, take: jobIds.length }, 'SENT', { ids: jobIds, total: camp.total })).rows : [];
  const byJob = new Map(jobRows.map((r) => [r.id, r]));
  const rows: DrillRow[] = page.flatMap((e): DrillRow[] => {
    if (e.job) return byJob.has(e.job) ? [byJob.get(e.job)!] : [];
    const r = e.copy!;
    const href = `/recruiter-send/${r.blastId}`;
    return [
      {
        id: `recruiter:${r.id}`,
        title: r.name ? `${r.name} <${r.email}>` : r.email,
        subtitle: `${r.blastName}${r.subject ? ` · ${r.subject}` : ''}`,
        badge: { text: 'Sent', tone: 'good' },
        at: ist(r.sentAt) ?? undefined,
        href,
        fields: compactFields([
          field('Recipient', r.name ? `${r.name} <${r.email}>` : r.email),
          field('Recruiter send', r.blastName, { href }),
          field('Type', r.followUp ? 'Recruiter follow-up' : 'Recruiter Bulk Send'),
          field('Subject', r.subject),
          field('Sent', ist(r.sentAt)),
          field('Sent from mailbox', r.fromEmail),
          field('Opened', `${r.countedOpens} counted open${r.countedOpens === 1 ? '' : 's'}`),
          field('First opened', ist(r.openedAt)),
        ]),
      },
    ];
  });
  return {
    title: 'Emails a person opened',
    description: `Delivered emails a person opened, sent between ${ist(win.from)} and ${ist(new Date(win.to.getTime() - 1))} (India time): Campaign and Quick Send emails${withRecruiter ? ' and Recruiter Bulk Send individual copies (a Bcc message cannot say who opened it)' : ''}. Link scanners and image proxies are left out, an open counts once per email, and it must come at least a minute after sending.`,
    total: camp.total + copies.length,
    rows,
  };
}

// ── replies (drill kind `home-replies`) ─────────────────────────────────────────────────

/** Human replies received in the window, the rows behind the "Replies received" tile (the dictionary's replyMessageWhere, as the tile counts them). */
export async function homeRepliesDrill(c: DrillQuery): Promise<Loaded> {
  const scope = homeScopeOfDrill(c);
  const win = windowOfDrill(c);
  const rawChannel = c.params.get('channel') ?? 'all';
  const channel: Channel = (CHANNELS as readonly string[]).includes(rawChannel) ? (rawChannel as Channel) : 'all';
  if (channel === 'recruiter' && !c.isAdmin) throw new DrillError('Only an Admin can open this.', 403);
  const channels = channelsFor(channel, scope);
  const mail = channels.some((x) => x !== 'recruiter');
  const recruiter = channels.includes('recruiter');
  const description = `Human replies (not out-of-office, auto-replies or bounces) received between ${ist(win.from)} and ${ist(new Date(win.to.getTime() - 1))} (India time). Campaign and Quick Send replies are listed together.`;
  const title = 'Replies received' + (channel === 'all' ? '' : ` · ${CHANNEL_LABEL[channel]}`);
  if (!mail && !recruiter) return { title, description, total: 0, rows: [] };
  const where: Prisma.ConversationMessageWhereInput = {
    ...replyMessageWhere(metricScopeOf(scope), win, mail && recruiter ? 'all' : mail ? 'campaign' : 'recruiter'),
    ...(c.q ? { OR: [{ senderEmail: { contains: c.q, mode: 'insensitive' } }, { conversation: { subject: { contains: c.q, mode: 'insensitive' } } }] } : {}),
  };
  const [total, list] = await Promise.all([
    prisma.conversationMessage.count({ where }),
    prisma.conversationMessage.findMany({
      where,
      orderBy: [{ receivedAt: 'desc' }, { id: 'asc' }],
      skip: c.skip,
      take: c.take,
      select: { id: true, senderEmail: true, receivedAt: true, conversation: { select: { id: true, subject: true, recruiterBlastId: true } } },
    }),
  ]);
  return {
    title,
    description,
    total,
    rows: list.map((r) => {
      const isRecruiter = r.conversation.recruiterBlastId !== null;
      const subject = r.conversation.subject ?? '(no subject)';
      return {
        id: r.id,
        title: r.senderEmail ?? '(unknown sender)',
        subtitle: subject,
        badge: { text: isRecruiter ? 'Recruiter Bulk Send' : 'Campaign / Quick Send', tone: 'info' as const },
        at: ist(r.receivedAt ?? undefined) ?? undefined,
        href: `/inbox/${r.conversation.id}`,
        fields: compactFields([field('From', r.senderEmail), field('Subject', subject), field('Received', ist(r.receivedAt ?? undefined)), field('About', isRecruiter ? 'A Recruiter Bulk Send' : 'A campaign or Quick Send'), field('Conversation', 'Open in the inbox', { href: `/inbox/${r.conversation.id}` })]),
      };
    }),
  };
}
