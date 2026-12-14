import { NextResponse } from 'next/server';
import { istDayEndExclusive, istDayStart } from '@/lib/dates/istRange';
import { istDayOf } from '@/lib/format';
import { prisma } from '@/lib/db/client';
import { requireSession } from '@/lib/auth/session';
import { withErrorHandling } from '@/lib/api/respond';
import { ConversationStatus } from '@prisma/client';
import { AWAITING_REPLY_STATUSES, NEEDS_REPLY_STATUSES, RESOLVED_STATUSES, VISIBLE_CONVERSATION } from '@/lib/metrics/conversations';
import { formatMinutes as fmtMinutes, responseRecords, summariseResponses, type ResponseRecord } from '@/lib/metrics/responseTimes';

function avgMinutes(ms: number[]): number | null {
  if (!ms.length) return null;
  return Math.round(ms.reduce((a, b) => a + b, 0) / ms.length);
}

export const GET = withErrorHandling(async (req) => {
  const session = await requireSession();
  const url = new URL(req.url);
  const workspaceId = session.workspaceId;
  if (!workspaceId) return NextResponse.json({ error: 'Pick a workspace first.' }, { status: 400 });

  // ── Filters ──────────────────────────────────────────────────────────────
  const fromParam = url.searchParams.get('from');
  const toParam = url.searchParams.get('to');
  const assigneeId = url.searchParams.get('assigneeId'); // '' | 'none' | userId
  const statusFilter = url.searchParams.get('status');   // '' | OPEN | RESOLVED | etc.
  const tagFilter = url.searchParams.get('tag');

  // IST days: the To day counts in full (lib/dates/istRange.ts).
  const from = fromParam ? istDayStart(fromParam) : new Date(Date.now() - 30 * 86_400_000);
  const to = toParam ? new Date(istDayEndExclusive(toParam).getTime() - 1) : new Date();
  // A malformed date used to reach the database as "Invalid Date" and fail with a 500; a range over a
  // year would build thousands of day buckets (INS-17).
  if (Number.isNaN(from.getTime()) || Number.isNaN(to.getTime())) {
    return NextResponse.json({ error: 'From and To must be dates like 2026-12-13.' }, { status: 400 });
  }
  if (to.getTime() - from.getTime() > 400 * 86_400_000) {
    return NextResponse.json({ error: 'Pick a range of at most 13 months.' }, { status: 400 });
  }

  // The conversations the Inbox lists (threads that only hold bounce notices are left out), started in the range.
  const where: any = {
    workspaceId,
    ...VISIBLE_CONVERSATION,
    createdAt: { gte: from, lte: to },
  };
  if (assigneeId === 'none') where.assigneeId = null;
  else if (assigneeId) where.assigneeId = assigneeId;
  if (statusFilter) {
    if (statusFilter === 'resolved') {
      where.status = { in: RESOLVED_STATUSES };
    } else if (statusFilter === 'open') {
      where.status = { in: NEEDS_REPLY_STATUSES };
    } else {
      where.status = statusFilter;
    }
  }
  if (tagFilter) where.tags = { some: { tag: { name: tagFilter } } };

  // ── Load conversations ────────────────────────────────────────────────────
  // Two light reads: a few columns per conversation for the totals, and the response records (lib/metrics/responseTimes.ts) —
  // only the conversations in which a person wrote, usually a small share. Keeps the database's monthly data allowance.
  const [rows, records] = await Promise.all([
    prisma.conversation.findMany({
      where,
      select: { id: true, status: true, assigneeId: true, createdAt: true, updatedAt: true, resolvedAt: true, unread: true },
    }),
    // The page's conversations (range, agent, status, tag) are the sample: the first response of the people who wrote in them.
    responseRecords({ workspaceId }, {}, where),
  ]);
  const recordsByAgent = new Map<string, ResponseRecord[]>();
  for (const r of records) if (r.assigneeId) recordsByAgent.set(r.assigneeId, [...(recordsByAgent.get(r.assigneeId) ?? []), r]);
  const assigneeIds = [...new Set(rows.map((r) => r.assigneeId).filter((id): id is string => !!id))];
  const assignees = new Map(
    (assigneeIds.length ? await prisma.user.findMany({ where: { id: { in: assigneeIds } }, select: { id: true, name: true, email: true } }) : []).map((u) => [u.id, u]),
  );
  const conversations = rows.map((r) => ({
    ...r,
    assignee: r.assigneeId ? assignees.get(r.assigneeId) ?? null : null,
  }));

  // ── Compute per-conversation FRT / resolution time ────────────────────────
  const resolved = new Set<ConversationStatus>(RESOLVED_STATUSES);
  const needsReply = new Set<ConversationStatus>(NEEDS_REPLY_STATUSES);
  const awaiting = new Set<ConversationStatus>(AWAITING_REPLY_STATUSES);

  let resolutionValues: number[] = [];

  const agentMap = new Map<string, {
    user: { id: string; name: string | null; email: string };
    total: number;
    resolvedCount: number;
  }>();

  // Day-by-day buckets
  const dayBuckets = new Map<string, { opened: number; resolved: number; }>();
  // One bucket per India calendar day (INS-17): the old UTC keys labelled every bar one day early and
  // dropped the last India day. 24 h steps are exact because India has no daylight saving.
  for (let t = from.getTime(); t <= to.getTime(); t += 86_400_000) {
    dayBuckets.set(istDayOf(t)!, { opened: 0, resolved: 0 });
  }

  for (const conv of conversations) {
    const dayKey = istDayOf(conv.createdAt)!;
    if (dayBuckets.has(dayKey)) dayBuckets.get(dayKey)!.opened++;
    if (resolved.has(conv.status)) {
      const rKey = istDayOf(conv.updatedAt)!;
      if (dayBuckets.has(rKey)) dayBuckets.get(rKey)!.resolved++;
      // Resolution time = created → resolved, from the moment the conversation turned resolved (Conversation.resolvedAt, INS-16).
      // One resolved before that was recorded has no such moment, so it is left out of the average, never guessed from its last edit.
      if (conv.resolvedAt) resolutionValues.push(Math.max(0, conv.resolvedAt.getTime() - conv.createdAt.getTime()) / 60_000);
    }

    // Per-agent tracking
    if (conv.assigneeId && conv.assignee) {
      const uid = conv.assigneeId;
      if (!agentMap.has(uid)) {
        agentMap.set(uid, { user: conv.assignee, total: 0, resolvedCount: 0 });
      }
      const ag = agentMap.get(uid)!;
      ag.total++;
      if (resolved.has(conv.status)) ag.resolvedCount++;
    }
  }

  const total = conversations.length;
  const resolvedCount = conversations.filter((c) => resolved.has(c.status)).length;
  const openCount = conversations.filter((c) => needsReply.has(c.status)).length;
  const awaitingCount = conversations.filter((c) => awaiting.has(c.status)).length;
  const response = summariseResponses(records);
  // Resolution rate: of the conversations a person wrote in, how many are resolved (the dashboard's definition; resolved ÷ ALL threads was about 2%).
  const wrote = new Set(records.map((r) => r.conversationId));
  const resolvedWhereWrote = conversations.filter((c) => resolved.has(c.status) && wrote.has(c.id)).length;
  const unreadCount = conversations.filter((c) => c.unread).length;

  const agents = [...agentMap.values()].map(({ user, total: t, resolvedCount: rc }) => {
    const mine = summariseResponses(recordsByAgent.get(user.id) ?? []);
    return {
      userId: user.id,
      name: user.name ?? user.email,
      email: user.email,
      total: t,
      /** Conversations assigned to this person in which a person wrote in, and how many of them were answered. */
      withHumanInbound: mine.withHumanInbound,
      responded: mine.answered,
      resolvedCount: rc,
      resolutionRate: t > 0 ? Math.round((rc / t) * 100) : 0,
      frtMinutes: mine.medianMinutes,
      frtFormatted: fmtMinutes(mine.medianMinutes),
      frtP90Formatted: fmtMinutes(mine.p90Minutes),
    };
  }).sort((a, b) => b.total - a.total);

  const trend = [...dayBuckets.entries()].map(([day, v]) => ({ day, ...v }));

  return NextResponse.json({
    kpis: {
      total,
      openCount,
      resolvedCount,
      unreadCount,
      resolutionRate: wrote.size > 0 ? Math.round((resolvedWhereWrote / wrote.size) * 100) : null,
      resolvedWhereWrote,
      awaitingCount,
      // Answer rate and first response on the human-inbound definition (lib/metrics/responseTimes.ts), with their sample.
      withHumanInbound: response.withHumanInbound,
      answered: response.answered,
      answerRate: response.answerRate.rate === null ? null : Math.round(response.answerRate.rate * 100),
      frtMinutes: response.medianMinutes,
      frtFormatted: fmtMinutes(response.medianMinutes),
      frtP90Formatted: fmtMinutes(response.p90Minutes),
      resolutionMinutes: avgMinutes(resolutionValues),
      /** How many of the resolved conversations have a recorded resolution moment (the average's sample). */
      resolutionSample: resolutionValues.length,
      resolutionFormatted: fmtMinutes(avgMinutes(resolutionValues)),
    },
    agents,
    trend,
  });
});
