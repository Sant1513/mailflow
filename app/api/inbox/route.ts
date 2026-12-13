import { NextResponse } from 'next/server';
import { prisma } from '@/lib/db/client';
import { requireSession } from '@/lib/auth/session';
import { withErrorHandling } from '@/lib/api/respond';
import { resolveWorkspaceId } from '@/lib/permissions/workspace';
import { ConversationStatus, MessageClassification, Prisma } from '@prisma/client';
import { checkSlaBreach } from '@/lib/sla';
import { ownersSharingWith, teamScope } from '@/lib/conversations/access';
import { accountScope, replySyncHealth } from '@/lib/gmail/health';
import { intParam } from '@/lib/api/paging';

/**
 * §51 Inbox list. Filters: unread | mine | open | waiting | resolved | all,
 * plus tag, campaign and free-text search (§64).
 *
 * scope=mine (default): this workspace's conversations, plus any assigned to me from another
 * inbox. scope=shared: the inboxes teammates shared with me (Settings → Inbox sharing).
 * scope=team (admins only): every reply that landed in any mailbox of the admin's organisation (Super Admin: the whole
 * company), optionally one mailbox owner (?ownerId=).
 */
export const GET = withErrorHandling(async (req) => {
  const session = await requireSession();
  const url = new URL(req.url);
  const workspaceId = await resolveWorkspaceId(session, url.searchParams.get('workspaceId'));

  const filter = url.searchParams.get('filter') ?? 'open';
  const tag = url.searchParams.get('tag');
  const assigneeId = url.searchParams.get('assigneeId');
  const q = url.searchParams.get('q')?.trim();
  const page = intParam(url.searchParams.get('page'), 1);
  const pageSize = intParam(url.searchParams.get('pageSize'), 40, 1, 100);

  const team = teamScope(session);
  const wanted = url.searchParams.get('scope');
  const scope: 'mine' | 'shared' | 'team' = wanted === 'shared' ? 'shared' : wanted === 'team' && team ? 'team' : 'mine';
  const sharingOwners = await ownersSharingWith(session);
  const ownerFilter = url.searchParams.get('ownerId');
  const scopeWhere: Prisma.ConversationWhereInput =
    scope === 'team'
      ? { AND: [team!, ...(ownerFilter ? [{ ownerId: ownerFilter }] : [])] }
      : scope === 'shared'
      ? { ownerId: { in: sharingOwners }, workspaceId: { not: workspaceId } }
      : workspaceId === session.workspaceId
        ? { OR: [{ workspaceId }, { assigneeId: session.userId }] }
        : { workspaceId };
  // A conversation that only holds delivery reports (a bounce that was stored as a thread before bounces were kept
  // out of the inbox) is not a conversation: hidden, and left out of every count.
  const REPORTS = [MessageClassification.BOUNCE, MessageClassification.DELIVERY_FAILURE];
  const onlyReports: Prisma.ConversationWhereInput = {
    AND: [
      { messages: { some: { classification: { in: REPORTS } } } },
      { messages: { none: { OR: [{ direction: 'OUTBOUND' }, { classification: { notIn: REPORTS } }] } } },
    ],
  };
  const visible: Prisma.ConversationWhereInput = { NOT: onlyReports };
  const where: Prisma.ConversationWhereInput = {};

  switch (filter) {
    case 'unread':
      where.unread = true;
      break;
    case 'mine':
      where.assigneeId = session.userId;
      break;
    case 'open':
      where.status = { in: [ConversationStatus.OPEN, ConversationStatus.IN_PROGRESS] };
      break;
    case 'waiting':
      where.status = ConversationStatus.WAITING_FOR_STUDENT;
      break;
    case 'resolved':
      where.status = { in: [ConversationStatus.RESOLVED, ConversationStatus.CLOSED] };
      break;
    case 'all':
    default:
      break;
  }

  if (tag) where.tags = { some: { tag: { name: tag } } };
  if (assigneeId === 'none') where.assigneeId = null;
  else if (assigneeId) where.assigneeId = assigneeId;

  if (q) {
    where.OR = [
      { subject: { contains: q, mode: 'insensitive' } },
      { recipientEmail: { contains: q, mode: 'insensitive' } },
      { contact: { name: { contains: q, mode: 'insensitive' } } },
      { messages: { some: { plainTextBody: { contains: q, mode: 'insensitive' } } } },
      { gmailThreadId: q },
    ];
  }

  const [conversations, total, counts, slaRules] = await Promise.all([
    prisma.conversation.findMany({
      where: { AND: [scopeWhere, visible, where] },
      orderBy: [{ unread: 'desc' }, { lastMessageAt: 'desc' }],
      skip: (page - 1) * pageSize,
      take: pageSize,
      include: {
        contact: { select: { id: true, name: true, primaryEmail: true } },
        assignee: { select: { id: true, name: true } },
        account: { select: { emailAddress: true, displayName: true } },
        tags: { include: { tag: { select: { name: true, color: true } } } },
        messages: {
          orderBy: { sentAt: 'desc' },
          take: 1,
          select: { snippet: true, direction: true, sentAt: true, classification: true, senderName: true },
        },
      },
    }),
    prisma.conversation.count({ where: { AND: [scopeWhere, visible, where] } }),
    // Badge counts for the filter rail, independent of the active filter.
    Promise.all([
      prisma.conversation.count({ where: { AND: [scopeWhere, visible, { unread: true }] } }),
      prisma.conversation.count({ where: { AND: [scopeWhere, visible, { assigneeId: session.userId, status: { notIn: ['RESOLVED', 'CLOSED'] } }] } }),
      prisma.conversation.count({ where: { AND: [scopeWhere, visible, { status: { in: ['OPEN', 'IN_PROGRESS'] } }] } }),
      prisma.conversation.count({ where: { AND: [scopeWhere, visible, { status: 'WAITING_FOR_STUDENT' }] } }),
    ]),
    // Active SLA rules for breach detection.
    prisma.slaRule.findMany({
      where: scope === 'shared' ? { workspace: { ownerId: { in: sharingOwners } }, active: true } : { workspaceId, active: true },
      select: { workspaceId: true, firstResponseMinutes: true, appliesTo: true, tagName: true, assigneeId: true },
    }),
  ]);

  // Team view: whose mailbox each reply landed in, with counts, for the owner filter.
  let owners: { id: string; name: string; count: number }[] | undefined;
  if (scope === 'team') {
    const grouped = await prisma.conversation.groupBy({ by: ['ownerId'], where: { AND: [team!, visible, where] }, _count: { _all: true } });
    const people = await prisma.user.findMany({ where: { id: { in: grouped.map((g) => g.ownerId) } }, select: { id: true, name: true } });
    owners = grouped.map((g) => ({ id: g.ownerId, name: people.find((p) => p.id === g.ownerId)?.name ?? 'Unknown', count: g._count._all })).sort((a, b) => b.count - a.count);
  }

  // Team view: are replies actually being read from every mailbox? (lib/gmail/health.ts)
  const mailScope = scope === 'team' ? accountScope(session) : null;
  const replySync = mailScope ? await replySyncHealth(mailScope).catch(() => undefined) : undefined;

  // For each conversation, fetch the first (oldest) message direction in a single
  // bulk query so we can show a "direct inbound" badge for pre-Rule-3 conversations.
  const convIds = conversations.map((c) => c.id);
  const firstMessages = convIds.length
    ? await prisma.conversationMessage.findMany({
        where: { conversationId: { in: convIds } },
        distinct: ['conversationId'],
        orderBy: { sentAt: 'asc' },
        select: { conversationId: true, direction: true },
      })
    : [];
  const firstDir = new Map(firstMessages.map((m) => [m.conversationId, m.direction]));
  // AI triage drafts waiting for approval.
  const drafts = convIds.length
    ? await prisma.scheduledReply.findMany({
        where: { conversationId: { in: convIds }, status: 'DRAFT' },
        distinct: ['conversationId'],
        select: { conversationId: true },
      })
    : [];
  const hasDraft = new Set(drafts.map((d) => d.conversationId));

  return NextResponse.json({
    conversations: conversations.map((c) => {
      const sla = checkSlaBreach(
        {
          firstMessageAt: c.firstMessageAt,
          status: c.status,
          assigneeId: c.assigneeId,
          tags: c.tags,
        },
        slaRules.filter((r) => r.workspaceId === c.workspaceId),
      );
      return {
        id: c.id,
        subject: c.subject,
        status: c.status,
        unread: c.unread,
        lastMessageAt: c.lastMessageAt,
        messageCount: c.messageCount,
        contact: c.contact,
        recipientEmail: c.recipientEmail,
        assignee: c.assignee,
        // Whose inbox it is, for conversations from a shared inbox or assigned from another one.
        mailbox: c.workspaceId === session.workspaceId ? null : c.account,
        tags: c.tags.map((t) => t.tag),
        lastMessage: c.messages[0] ?? null,
        // INBOUND = thread started by a direct email, not a MailFlow campaign.
        firstMessageDirection: firstDir.get(c.id) ?? null,
        slaBreached: sla.slaBreached,
        slaMinutesOverdue: sla.slaMinutesOverdue,
        aiDraft: hasDraft.has(c.id),
      };
    }),
    total,
    page,
    pageSize,
    counts: { unread: counts[0], mine: counts[1], open: counts[2], waiting: counts[3] },
    scope,
    hasSharedInboxes: sharingOwners.length > 0,
    canSeeTeam: !!team,
    owners,
    replySync,
  });
});
