import type { Prisma } from '@prisma/client';
import type { MetricScope, MetricWindow, Rated } from '@/lib/metrics/types';

/**
 * First response and answer rate on the human-inbound definition (DASH-05, INS-04, INS-08).
 * SKELETON: signatures are stable; bodies arrive in the next commits.
 */
export interface ResponseRecord {
  conversationId: string;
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

export function summariseResponses(_records: ResponseRecord[]): ResponseSummary {
  throw new Error('metrics.summariseResponses: not implemented yet');
}

/** One record per conversation of the scope whose first human message arrived in the window. */
export function responseRecords(_scope: MetricScope, _win: MetricWindow, _extra?: Prisma.ConversationWhereInput): Promise<ResponseRecord[]> {
  throw new Error('metrics.responseRecords: not implemented yet');
}

export function responseTimes(_scope: MetricScope, _win: MetricWindow, _extra?: Prisma.ConversationWhereInput): Promise<ResponseSummary> {
  throw new Error('metrics.responseTimes: not implemented yet');
}

export interface AssigneeResponse extends ResponseSummary {
  userId: string;
  userName: string | null;
  userEmail: string;
  assigned: number;
}

export function responseTimesByAssignee(_scope: MetricScope, _win: MetricWindow): Promise<AssigneeResponse[]> {
  throw new Error('metrics.responseTimesByAssignee: not implemented yet');
}

/** Ids of the conversations behind the tiles: 'with-inbound' (the sample), 'answered', 'unanswered'. */
export type ResponseView = 'with-inbound' | 'answered' | 'unanswered';
export function responseConversationIds(_scope: MetricScope, _win: MetricWindow, _view: ResponseView, _extra?: Prisma.ConversationWhereInput): Promise<string[]> {
  throw new Error('metrics.responseConversationIds: not implemented yet');
}
