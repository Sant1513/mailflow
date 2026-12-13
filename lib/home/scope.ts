import { Prisma, Role } from '@prisma/client';
import type { AppSession } from '@/lib/auth/session';
import type { MetricScope } from '@/lib/metrics/types';

/**
 * Whose numbers a Home / health query reads. Built from the session, never from the browser:
 *   Super Admin     the whole organisation (or their own workspace when they pick it)
 *   Admin           their workspace; may also see Recruiter Bulk Send and every mailbox of that workspace
 *   Operator/Viewer their workspace; only their own mailboxes
 */
export interface HomeScope {
  organizationId: string;
  /** Set = one workspace; null = every workspace of the organisation (Super Admin only). */
  workspaceId: string | null;
  userId: string;
  role: Role;
}

export const isReviewerRole = (role: Role): boolean => role === Role.SUPER_ADMIN || role === Role.ADMIN;
/** Recruiter Bulk Send is an admin product: nobody else can open those sends, so nobody else sees their numbers. */
export const canSeeRecruiter = (scope: Pick<HomeScope, 'role'>): boolean => isReviewerRole(scope.role);

/** The metric dictionary's scope for a Home scope (the organisation when a Super Admin did not pick a workspace). */
export const metricScopeOf = (scope: Pick<HomeScope, 'organizationId' | 'workspaceId'>): MetricScope => (scope.workspaceId ? { workspaceId: scope.workspaceId } : { organizationId: scope.organizationId });

export function homeScopeOf(session: Pick<AppSession, 'organizationId' | 'workspaceId' | 'userId' | 'role'>, orgView: boolean): HomeScope {
  return { organizationId: session.organizationId, workspaceId: orgView ? null : session.workspaceId, userId: session.userId, role: session.role };
}

/** `AND` conditions on a Campaign alias. */
export function campaignScopeSql(scope: HomeScope, alias = 'c'): Prisma.Sql {
  const a = Prisma.raw(`"${alias}"`);
  return scope.workspaceId
    ? Prisma.sql`${a}."organizationId" = ${scope.organizationId} AND ${a}."workspaceId" = ${scope.workspaceId}`
    : Prisma.sql`${a}."organizationId" = ${scope.organizationId}`;
}

/** The same for a RecruiterBlast alias. */
export function blastScopeSql(scope: HomeScope, alias = 'b'): Prisma.Sql {
  return campaignScopeSql(scope, alias);
}

/**
 * The same for an EmailProviderAccount alias: a reviewer sees every mailbox in scope, anyone else only their own
 * (a mailbox address and its error text are not for the whole team: ADM-26).
 */
export function mailboxScopeSql(scope: HomeScope, alias = 'a'): Prisma.Sql {
  const a = Prisma.raw(`"${alias}"`);
  const base = scope.workspaceId
    ? Prisma.sql`${a}."organizationId" = ${scope.organizationId} AND ${a}."workspaceId" = ${scope.workspaceId}`
    : Prisma.sql`${a}."organizationId" = ${scope.organizationId}`;
  return isReviewerRole(scope.role) ? base : Prisma.sql`${base} AND ${a}."userId" = ${scope.userId}`;
}

/** The Prisma `where` equivalent for EmailProviderAccount. */
export function mailboxWhere(scope: HomeScope): Prisma.EmailProviderAccountWhereInput {
  return {
    organizationId: scope.organizationId,
    ...(scope.workspaceId ? { workspaceId: scope.workspaceId } : {}),
    ...(isReviewerRole(scope.role) ? {} : { userId: scope.userId }),
  };
}

/** The Prisma `where` equivalent for Campaign. */
export function campaignWhere(scope: HomeScope): { organizationId: string; workspaceId?: string } {
  return { organizationId: scope.organizationId, ...(scope.workspaceId ? { workspaceId: scope.workspaceId } : {}) };
}
