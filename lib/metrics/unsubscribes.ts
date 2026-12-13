import type { Prisma } from '@prisma/client';
import { prisma } from '@/lib/db/client';
import type { MetricScope, MetricWindow } from '@/lib/metrics/types';
import { isWorkspaceScope, windowWhere } from '@/lib/metrics/sql';

/**
 * Unsubscribes and blocked addresses (DASH-01, ADM-01, INS-05).
 *
 *  - Unsubscribed        = people who opted out: suppression rows with reason UNSUBSCRIBED created in the window.
 *  - Bounced addresses blocked = addresses that bounced and are now never mailed again: reason BOUNCED.
 *  - Complaints are not measured (no feedback loop is connected), so they are not shown as a number.
 *
 * The dashboard used to count every suppression row as an "unsubscribe" (8,955 for one workspace, of
 * which 151 were people). Each number below is one row per address per workspace (unsubscribes) or per
 * organisation (bounces: lib/suppressions/scope.ts), counted by the time the row was created.
 */
export type SuppressionKind = 'unsubscribed' | 'bounced-blocked' | 'all';

/** The Prisma filter behind both the tiles and the drill list (view=unsubscribed / view=bounced-blocked). */
export function suppressionWhere(scope: MetricScope, win: MetricWindow, kind: SuppressionKind): Prisma.EmailSuppressionWhereInput {
  const range = windowWhere(win);
  return {
    ...(isWorkspaceScope(scope) ? { workspaceId: scope.workspaceId } : { workspace: { organizationId: scope.organizationId } }),
    ...(range ? { createdAt: range } : {}),
    ...(kind === 'unsubscribed' ? { reason: 'UNSUBSCRIBED' } : kind === 'bounced-blocked' ? { reason: 'BOUNCED' } : {}),
  };
}

/** People who unsubscribed in the window. */
export function unsubscribedCount(scope: MetricScope, win: MetricWindow = {}): Promise<number> {
  return prisma.emailSuppression.count({ where: suppressionWhere(scope, win, 'unsubscribed') });
}

/** Addresses blocked because they bounced, in the window. */
export function bouncedAddressesBlockedCount(scope: MetricScope, win: MetricWindow = {}): Promise<number> {
  return prisma.emailSuppression.count({ where: suppressionWhere(scope, win, 'bounced-blocked') });
}
