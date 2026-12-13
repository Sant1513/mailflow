import { Prisma } from '@prisma/client';
import { utcTimestamp } from '@/lib/db/utcTimestamp';
import { QUICK_SEND_DESCRIPTION, QUICK_SEND_ON_APPROVAL } from '@/lib/quickSend/stats';
import type { MetricScope, MetricWindow } from '@/lib/metrics/types';

/** Small SQL builders shared by the metric functions. Dates always go through utcTimestamp (see lib/db/utcTimestamp.ts). */

export const isWorkspaceScope = (scope: MetricScope): scope is { workspaceId: string } => 'workspaceId' in scope;

/** `col >= from AND col < to` for the ends that are set; TRUE when both are open. */
export function windowSql(column: Prisma.Sql, win: MetricWindow = {}): Prisma.Sql {
  const parts: Prisma.Sql[] = [];
  if (win.from) parts.push(Prisma.sql`${column} >= ${utcTimestamp(win.from)}`);
  if (win.to) parts.push(Prisma.sql`${column} < ${utcTimestamp(win.to)}`);
  return parts.length ? Prisma.join(parts, ' AND ') : Prisma.sql`TRUE`;
}

/** The same window for Prisma's query builder (`where: { createdAt: windowWhere(win) }`), or undefined when open. */
export function windowWhere(win: MetricWindow = {}): { gte?: Date; lt?: Date } | undefined {
  if (!win.from && !win.to) return undefined;
  return { ...(win.from ? { gte: win.from } : {}), ...(win.to ? { lt: win.to } : {}) };
}

/** Campaign rows (alias `c`) of the scope. */
export function campaignScopeSql(scope: MetricScope, alias = 'c'): Prisma.Sql {
  const a = Prisma.raw(`"${alias}"`);
  return isWorkspaceScope(scope) ? Prisma.sql`${a}."workspaceId" = ${scope.workspaceId}` : Prisma.sql`${a}."organizationId" = ${scope.organizationId}`;
}

/** Recruiter send rows (alias `b`) of the scope. */
export function blastScopeSql(scope: MetricScope, alias = 'b'): Prisma.Sql {
  return campaignScopeSql(scope, alias);
}

/** Descriptions that mark a campaign as a Quick Send. */
export const QUICK_SEND_DESCRIPTIONS = [QUICK_SEND_DESCRIPTION, QUICK_SEND_ON_APPROVAL];

export const n = (v: unknown): number => Number(v ?? 0);
