import { MessageClassification, MessageDirection, type Prisma } from '@prisma/client';
import { prisma } from '@/lib/db/client';
import { scopeWhere } from '@/lib/metrics/conversations';
import { windowWhere } from '@/lib/metrics/sql';
import { rated, type MetricScope, type MetricWindow, type Rated } from '@/lib/metrics/types';

/**
 * First response and answer rate, defined ONCE (DASH-05, INS-04, INS-08). Three screens used three rules and all of them
 * mostly measured nothing (the "first outbound message" of a thread is our own campaign email, which is always earlier than
 * the reply, so almost no thread counted: 0, 2 or 9 of 3,523 conversations).
 *
 *   A person writes     the first inbound message classified HUMAN_REPLY (not a bounce, out-of-office or auto-reply)
 *   We answer           the first OUTBOUND message sent after that
 *   First response      minutes from the first to the second
 *   Answer rate         conversations we answered ÷ conversations in which a person wrote
 *   Window              the time the person first wrote (the "inbound time"): the number answers "of the people who wrote in this period, how fast did we reply"
 *
 * Every figure is shown with its sample (how many conversations it is taken from) and as median and P90 next to the mean:
 * a handful of very slow answers drag a mean, the median says what a typical person waited.
 */
export interface ResponseRecord {
  conversationId: string;
  assigneeId: string | null;
  /** When a person (HUMAN_REPLY) first wrote in. */
  firstHumanInboundAt: Date;
  /** Our first message after that, or null if nobody has answered. */
  firstAnswerAt: Date | null;
}

export interface ResponseSummary {
  /** Conversations in which a person wrote (the sample every figure below is taken from). */
  withHumanInbound: number;
  answered: number;
  answerRate: Rated;
  /** Minutes from the person's first message to our next one, over the answered conversations. */
  medianMinutes: number | null;
  p90Minutes: number | null;
  meanMinutes: number | null;
}

/** Nearest-rank percentile (p in 0..100) of a sorted list; null for an empty list. */
function percentile(sorted: number[], p: number): number | null {
  if (!sorted.length) return null;
  const rank = Math.max(1, Math.ceil((p / 100) * sorted.length));
  return sorted[Math.min(sorted.length, rank) - 1]!;
}

const round = (v: number | null) => (v === null ? null : Math.round(v));

/** The figures of a list of records (pure). */
export function summariseResponses(records: ResponseRecord[]): ResponseSummary {
  const minutes = records
    .filter((r) => r.firstAnswerAt)
    .map((r) => Math.max(0, (r.firstAnswerAt!.getTime() - r.firstHumanInboundAt.getTime()) / 60_000))
    .sort((a, b) => a - b);
  const answered = minutes.length;
  return {
    withHumanInbound: records.length,
    answered,
    answerRate: rated(answered, records.length),
    medianMinutes: round(percentile(minutes, 50)),
    p90Minutes: round(percentile(minutes, 90)),
    meanMinutes: answered ? round(minutes.reduce((a, b) => a + b, 0) / answered) : null,
  };
}

/** The record of one conversation from its messages (pure): null when no person wrote in. */
export function responseRecordOf(conversationId: string, assigneeId: string | null, messages: { direction: string; classification: string; sentAt: Date | null; receivedAt: Date | null }[]): ResponseRecord | null {
  const at = (m: { sentAt: Date | null; receivedAt: Date | null }, inbound: boolean) => (inbound ? m.receivedAt ?? m.sentAt : m.sentAt);
  let firstHuman: Date | null = null;
  for (const m of messages) {
    if (m.direction === MessageDirection.INBOUND && m.classification === MessageClassification.HUMAN_REPLY) {
      const t = at(m, true);
      if (t && (!firstHuman || t < firstHuman)) firstHuman = t;
    }
  }
  if (!firstHuman) return null;
  let answer: Date | null = null;
  for (const m of messages) {
    if (m.direction !== MessageDirection.OUTBOUND) continue;
    const t = at(m, false);
    if (t && t > firstHuman && (!answer || t < answer)) answer = t;
  }
  return { conversationId, assigneeId, firstHumanInboundAt: firstHuman, firstAnswerAt: answer };
}

/**
 * One record per conversation of the scope in which a person first wrote in the window. `extra` narrows the conversations
 * (an agent, a tag, a status, the Performance page's filters). Only conversations with a human reply are read, a small share.
 */
export async function responseRecords(scope: MetricScope, win: MetricWindow = {}, extra: Prisma.ConversationWhereInput = {}): Promise<ResponseRecord[]> {
  const range = windowWhere(win);
  const human: Prisma.ConversationMessageWhereInput = { direction: MessageDirection.INBOUND, classification: MessageClassification.HUMAN_REPLY };
  const convs = await prisma.conversation.findMany({
    where: { AND: [scopeWhere(scope), extra, { messages: { some: { ...human, ...(range?.gte ? { OR: [{ receivedAt: { gte: range.gte } }, { receivedAt: null, sentAt: { gte: range.gte } }] } : {}) } } }] },
    select: {
      id: true,
      assigneeId: true,
      messages: { where: { OR: [human, { direction: MessageDirection.OUTBOUND }] }, select: { direction: true, classification: true, sentAt: true, receivedAt: true } },
    },
  });
  const out: ResponseRecord[] = [];
  for (const c of convs) {
    const r = responseRecordOf(c.id, c.assigneeId, c.messages);
    if (!r) continue;
    if (range?.gte && r.firstHumanInboundAt < range.gte) continue;
    if (range?.lt && r.firstHumanInboundAt >= range.lt) continue;
    out.push(r);
  }
  return out;
}

export async function responseTimes(scope: MetricScope, win: MetricWindow = {}, extra: Prisma.ConversationWhereInput = {}): Promise<ResponseSummary> {
  return summariseResponses(await responseRecords(scope, win, extra));
}

export interface AssigneeResponse extends ResponseSummary {
  userId: string;
  userName: string | null;
  userEmail: string;
  /** Conversations assigned to this person in which a person wrote in the window (= withHumanInbound). */
  assigned: number;
}

export async function responseTimesByAssignee(scope: MetricScope, win: MetricWindow = {}, extra: Prisma.ConversationWhereInput = {}): Promise<AssigneeResponse[]> {
  const records = await responseRecords(scope, win, extra);
  const by = new Map<string, ResponseRecord[]>();
  for (const r of records) if (r.assigneeId) by.set(r.assigneeId, [...(by.get(r.assigneeId) ?? []), r]);
  if (!by.size) return [];
  const users = await prisma.user.findMany({ where: { id: { in: [...by.keys()] } }, select: { id: true, name: true, email: true } });
  return users
    .map((u) => ({ userId: u.id, userName: u.name, userEmail: u.email, assigned: by.get(u.id)!.length, ...summariseResponses(by.get(u.id)!) }))
    .sort((a, b) => b.withHumanInbound - a.withHumanInbound);
}

/** The conversations behind the tiles: 'with-inbound' (the sample), 'answered', 'unanswered'. */
export type ResponseView = 'with-inbound' | 'answered' | 'unanswered';

export async function responseConversationIds(scope: MetricScope, win: MetricWindow, view: ResponseView, extra: Prisma.ConversationWhereInput = {}): Promise<string[]> {
  const records = await responseRecords(scope, win, extra);
  return records.filter((r) => (view === 'with-inbound' ? true : view === 'answered' ? !!r.firstAnswerAt : !r.firstAnswerAt)).map((r) => r.conversationId);
}

/** "3h 20m" style text for a number of minutes ("—" for none). */
export function formatMinutes(m: number | null): string {
  if (m === null) return '—';
  if (m < 60) return `${m}m`;
  const h = Math.floor(m / 60);
  const rem = m % 60;
  if (h < 24) return rem > 0 ? `${h}h ${rem}m` : `${h}h`;
  const d = Math.floor(h / 24);
  const rh = h % 24;
  return rh > 0 ? `${d}d ${rh}h` : `${d}d`;
}
