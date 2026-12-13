import { NextResponse } from 'next/server';
import { Role } from '@prisma/client';
import { requireSession } from '@/lib/auth/session';
import { withErrorHandling } from '@/lib/api/respond';
import { DrillError, drillCsv, loadDrill, type DrillQuery } from '@/lib/analytics/drill';
import { DRILL_CSV_ROWS, csvCapText } from '@/lib/export/csvCore';

/**
 * "Click a number, see everything behind it" — GET /api/drill?kind=…
 *
 * The scope comes from the session, never from the request: a signed-in person sees their workspace
 * (or the workspace a Super Admin is viewing); `scope=org` (the whole organization) is for Super Admins
 * only. The other parameters narrow the list to exactly what the number on the dashboard counted:
 *   since / until   ISO instants or IST days (YYYY-MM-DD; `from` / `to` are accepted as the same thing)
 *   campaignId, userId, blastId, batchId, view, q (search), page, pageSize, format=csv
 * plus kind-specific filters (assigneeId, status, tag for Team Performance; the ledger's own filters).
 * See lib/analytics/drill.ts for the kinds.
 */
export const dynamic = 'force-dynamic';
export const maxDuration = 30;

const CSV_ROWS = DRILL_CSV_ROWS; // longer lists say "first N of M" in the file, its name and X-Export-* headers

const text = (v: string | null, max = 200) => (v ? v.trim().slice(0, max) : undefined) || undefined;
/** An id parameter: left out, or a plain id. Anything else is refused, never ignored (a lost filter would widen the list). */
const id = (v: string | null, name: string) => {
  if (!v) return undefined;
  if (!/^[A-Za-z0-9_-]{1,64}$/.test(v)) throw new DrillError(`Not a valid ${name}.`);
  return v;
};

type Session = Awaited<ReturnType<typeof requireSession>>;

function buildQuery(session: Session, p: URLSearchParams): DrillQuery {
  const isSuperAdmin = session.role === Role.SUPER_ADMIN;

  let scope: DrillQuery['scope'];
  if (p.get('scope') === 'org') {
    if (!isSuperAdmin) throw new DrillError('Only a Super Admin can see the whole organization.', 403);
    scope = { organizationId: session.organizationId };
  } else {
    if (!session.workspaceId) throw new DrillError('No workspace is attached to your account.');
    scope = { workspaceId: session.workspaceId };
  }

  const csv = p.get('format') === 'csv';
  const pageSize = csv ? CSV_ROWS : Math.min(100, Math.max(1, Number(p.get('pageSize')) || 25));
  const page = csv ? 1 : Math.max(1, Math.floor(Number(p.get('page')) || 1));

  return {
    kind: text(p.get('kind'), 40) ?? '',
    scope,
    organizationId: session.organizationId,
    isSuperAdmin,
    isAdmin: isSuperAdmin || session.role === Role.ADMIN,
    since: text(p.get('since') ?? p.get('from'), 40),
    until: text(p.get('until') ?? p.get('to'), 40),
    campaignId: id(p.get('campaignId'), 'campaign'),
    userId: id(p.get('userId'), 'person'),
    blastId: id(p.get('blastId'), 'Recruiter send'),
    batchId: id(p.get('batchId'), 'send'),
    view: text(p.get('view'), 20),
    q: text(p.get('q'), 100),
    page,
    skip: (page - 1) * pageSize,
    take: pageSize,
    withBody: !csv,
    params: p,
  };
}

export const GET = withErrorHandling(async (req) => {
  const session = await requireSession();
  const p = new URL(req.url).searchParams;

  let query: DrillQuery;
  let result;
  try {
    query = buildQuery(session, p);
    result = await loadDrill(query);
  } catch (e) {
    if (e instanceof DrillError) return NextResponse.json({ error: e.message }, { status: e.status });
    throw e;
  }

  if (p.get('format') === 'csv') {
    const partial = csvCapText(result.rows.length, result.total);
    const name = `mailflow-${query.kind}-${new Date().toISOString().slice(0, 10)}${partial ? `-first-${result.rows.length}-of-${result.total}` : ''}.csv`;
    return new NextResponse(`\uFEFF${drillCsv(result)}`, {
      headers: {
        'Content-Type': 'text/csv; charset=utf-8',
        'Content-Disposition': `attachment; filename="${name}"`,
        'Cache-Control': 'no-store',
        'X-Export-Rows': String(result.rows.length),
        'X-Export-Total': String(result.total),
        'X-Export-Partial': partial ? '1' : '0',
      },
    });
  }
  return NextResponse.json(result, { headers: { 'Cache-Control': 'no-store' } });
});
