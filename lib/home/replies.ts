import { Prisma } from '@prisma/client';
import { utcTimestamp } from '@/lib/db/utcTimestamp';
import type { TimeWindow } from '@/lib/home/filters';
import type { HomeScope } from '@/lib/home/scope';

/**
 * "Replied" on Home, provisional until package B's reply definition lands (lib/home/metricsAdapter.ts): human replies received in
 * the window, one per message, split by whether the conversation belongs to a Recruiter Bulk Send. The tile and its list
 * (drill kind `home-replies`) share this one fragment.
 */
export type ReplyKind = 'mail' | 'recruiter';

/** `FROM … WHERE …` of the reply messages of the chosen kinds. */
export function repliesFrom(scope: HomeScope, win: TimeWindow, kinds: ReplyKind[]): Prisma.Sql {
  const ws = scope.workspaceId ? Prisma.sql`cv."workspaceId" = ${scope.workspaceId}` : Prisma.sql`cv."organizationId" = ${scope.organizationId}`;
  const mail = kinds.includes('mail');
  const recruiter = kinds.includes('recruiter');
  const kind = mail && recruiter ? Prisma.sql`TRUE` : mail ? Prisma.sql`cv."recruiterBlastId" IS NULL` : recruiter ? Prisma.sql`cv."recruiterBlastId" IS NOT NULL` : Prisma.sql`FALSE`;
  return Prisma.sql`FROM "ConversationMessage" m JOIN "Conversation" cv ON cv."id" = m."conversationId"
    WHERE ${ws} AND ${kind} AND m."direction" = 'INBOUND' AND m."classification" = 'HUMAN_REPLY'
      AND m."receivedAt" >= ${utcTimestamp(win.from)} AND m."receivedAt" < ${utcTimestamp(win.to)}`;
}
