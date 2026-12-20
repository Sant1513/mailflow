import { EmailJobStatus, Prisma } from '@prisma/client';
import { prisma } from '@/lib/db/client';
import { jobScope, type Scope } from '@/lib/analytics/metrics';
import { utcTimestamp } from '@/lib/db/utcTimestamp';

/** The year in two numbers for the festive banner ("Thank you for 2026"): what went out since 1 Jan 2026, India time. */
export interface YearRecap {
  /** Campaign and Quick Send emails sent. */
  campaign: number;
  /** Recruiter Bulk Send emails (one per recruiter, like the Recruiter Send page); null when this person cannot see Recruiter sends. */
  recruiter: number | null;
}

const YEAR_START = new Date('2026-01-01T00:00:00+05:30');
const TTL_MS = 30 * 60_000;
const cache = new Map<string, { at: number; value: YearRecap }>();

/**
 * Two cheap counts, remembered for half an hour per scope: the banner shows on every dashboard load for a fortnight and a
 * year's count is not something to run each time. Never throws: the banner just shows its greeting without numbers.
 */
export async function yearRecap(scope: Scope, includeRecruiter: boolean): Promise<YearRecap | null> {
  const key = `${'workspaceId' in scope ? `w:${scope.workspaceId}` : `o:${scope.organizationId}`}|${includeRecruiter ? 'r' : '-'}`;
  const hit = cache.get(key);
  if (hit && Date.now() - hit.at < TTL_MS) return hit.value;
  try {
    const owner = 'workspaceId' in scope ? Prisma.sql`b."workspaceId" = ${scope.workspaceId}` : Prisma.sql`b."organizationId" = ${scope.organizationId}`;
    const [campaign, recruiterRows] = await Promise.all([
      prisma.emailJob.count({ where: { ...jobScope(scope), status: EmailJobStatus.SENT, sentAt: { gte: YEAR_START } } }),
      includeRecruiter
        ? prisma.$queryRaw<{ n: number | bigint | null }[]>`
            SELECT COALESCE(SUM(g."recipientCount"), 0)::bigint AS n
            FROM "RecruiterBlastGroup" g
            JOIN "RecruiterBlast" b ON b."id" = g."blastId"
            WHERE ${owner} AND g."status" = 'SENT' AND g."sentAt" >= ${utcTimestamp(YEAR_START)}`
        : Promise.resolve(null),
    ]);
    const value: YearRecap = { campaign, recruiter: recruiterRows ? Number(recruiterRows[0]?.n ?? 0) : null };
    cache.set(key, { at: Date.now(), value });
    return value;
  } catch (err) {
    console.error('[season] year recap', err);
    return null;
  }
}
