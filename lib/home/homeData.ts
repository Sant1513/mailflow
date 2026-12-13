import { Role } from '@prisma/client';
import { prisma } from '@/lib/db/client';
import type { AppSession } from '@/lib/auth/session';
import { reviewScope } from '@/lib/permissions/reviewer';
import { compareWindowOf, resolveFilters, windowOf, type RawFilters, type ResolvedFilters, type TimeWindow } from '@/lib/home/filters';
import { homeScopeOf, isReviewerRole, canSeeRecruiter, mailboxWhere, type HomeScope } from '@/lib/home/scope';
import { collectExceptions, type ExceptionList } from '@/lib/home/exceptions';
import { deliveryStrip, mailboxHealthReport, type DeliveryStrip, type HealthReport } from '@/lib/home/mailboxHealth';
import { kpiPair, recruiterKpis, type KpiPair, type RecruiterKpis } from '@/lib/home/metricsAdapter';
import { memo } from '@/lib/home/memo';

/**
 * What a Home / health page needs, resolved from the session and the address, plus the cached data bundles. The scope is
 * always derived from the session here, never from the request (a filter that names a scope the person cannot have is ignored).
 */

/** Seconds a computed bundle is reused. The page prints "as of" so nobody mistakes it for live. */
export const HOME_CACHE_MS = 60_000;

export interface HomeContext {
  session: AppSession;
  scope: HomeScope;
  filters: ResolvedFilters;
  win: TimeWindow;
  compareWin: TimeWindow | null;
  canSeeOrg: boolean;
  /** Super Admin lands on the organisation (doc 03 §3.2); everyone else on their workspace. */
  defaultOrg: boolean;
  canSeeRecruiter: boolean;
  now: Date;
}

export type ContextResult = { ok: true; ctx: HomeContext } | { ok: false; reason: 'no-workspace' };

export function homeContext(session: AppSession, raw: RawFilters, now = new Date()): ContextResult {
  // Not while viewing as someone else: that page is that person's workspace (as on the Dashboard).
  const canSeeOrg = session.role === Role.SUPER_ADMIN && !session.viewingAs;
  const filters = resolveFilters(raw, { now, canSeeOrg, defaultOrg: canSeeOrg });
  const orgView = canSeeOrg && (filters.scope === 'org' || !session.workspaceId);
  if (!orgView && !session.workspaceId) return { ok: false, reason: 'no-workspace' };
  const scope = homeScopeOf(session, orgView);
  return {
    ok: true,
    ctx: { session, scope, filters, win: windowOf(filters), compareWin: compareWindowOf(filters), canSeeOrg, defaultOrg: canSeeOrg, canSeeRecruiter: canSeeRecruiter(scope), now },
  };
}

/** Everything that decides what a person sees, as a cache key part. */
function keyOf(scope: HomeScope): string {
  // Someone who sees only their own mailboxes gets their own answer; reviewers share one per scope.
  return `${scope.organizationId}|${scope.workspaceId ?? '*'}|${scope.role}|${isReviewerRole(scope.role) ? '' : scope.userId}`;
}

const reviewWhereOf = async (session: AppSession) => (isReviewerRole(session.role) ? await reviewScope(session) : null);

export interface Freshness {
  generatedAt: string;
  mailboxes: number;
  /** The oldest "last read" among connected mailboxes (the later of inbox sync and reply scan); null = a mailbox was never read. */
  oldestReadAt: string | null;
  neverRead: number;
  /** Connected mailboxes not read for more than 24 hours. */
  unreadOver24h: number;
}

export async function freshness(scope: HomeScope, now: Date): Promise<Freshness> {
  const rows = await prisma.emailProviderAccount.findMany({ where: { ...mailboxWhere(scope), status: 'CONNECTED', refreshTokenEnc: { not: null } }, select: { lastSyncAt: true, replyScanAt: true } });
  let oldest: number | null = null;
  let never = 0;
  let stale = 0;
  for (const r of rows) {
    const t = Math.max(r.lastSyncAt?.getTime() ?? 0, r.replyScanAt?.getTime() ?? 0);
    if (!t) {
      never += 1;
      stale += 1;
      continue;
    }
    if (oldest === null || t < oldest) oldest = t;
    if (now.getTime() - t > 24 * 3_600_000) stale += 1;
  }
  return { generatedAt: now.toISOString(), mailboxes: rows.length, oldestReadAt: oldest === null ? null : new Date(oldest).toISOString(), neverRead: never, unreadOver24h: stale };
}

export interface HomeBundle {
  generatedAt: string;
  exceptions: ExceptionList;
  strip: DeliveryStrip;
  kpis: KpiPair;
  recruiter: RecruiterKpis | null;
  fresh: Freshness;
}

/** The whole Home page's data. Cached for a minute per person-scope, channel, window and comparison. */
export function loadHomeBundle(ctx: HomeContext): Promise<HomeBundle> {
  const { scope, filters, win, compareWin, now } = ctx;
  const key = `home|${keyOf(scope)}|${filters.channel}|${win.from.toISOString()}|${win.to.toISOString()}|${filters.compare}`;
  return memo(key, HOME_CACHE_MS, async () => {
    const strip = await deliveryStrip(scope, filters.channel, now);
    const [exceptions, kpis, recruiter, fresh] = await Promise.all([
      reviewWhereOf(ctx.session).then((reviewWhere) => collectExceptions({ scope, reviewWhere, delivery: strip, now }, filters.channel)),
      kpiPair(scope, win, compareWin, filters.channel),
      recruiterKpis(scope, win, now),
      freshness(scope, now),
    ]);
    return { generatedAt: now.toISOString(), exceptions, strip, kpis, recruiter, fresh };
  });
}

/** Just the exceptions (and the strip they need), for the strip shown at the top of the Dashboard. */
export function loadExceptionsBundle(ctx: Pick<HomeContext, 'session' | 'scope' | 'now'>, channel: 'all' = 'all'): Promise<{ exceptions: ExceptionList; fresh: Freshness }> {
  const { scope, now } = ctx;
  return memo(`exceptions|${keyOf(scope)}|${channel}`, HOME_CACHE_MS, async () => {
    const strip = await deliveryStrip(scope, channel, now);
    const [exceptions, fresh] = await Promise.all([
      reviewWhereOf(ctx.session).then((reviewWhere) => collectExceptions({ scope, reviewWhere, delivery: strip, now }, channel)),
      freshness(scope, now),
    ]);
    return { exceptions, fresh };
  });
}

export function loadHealthReport(ctx: HomeContext): Promise<{ report: HealthReport; fresh: Freshness }> {
  const { scope, filters, win, now } = ctx;
  const key = `health|${keyOf(scope)}|${filters.channel}|${win.from.toISOString()}|${win.to.toISOString()}`;
  return memo(key, HOME_CACHE_MS, async () => {
    const [report, fresh] = await Promise.all([mailboxHealthReport(scope, win, filters.channel, now), freshness(scope, now)]);
    return { report, fresh };
  });
}
