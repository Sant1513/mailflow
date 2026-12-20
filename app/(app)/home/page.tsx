import Link from '@/components/ui/AppLink';
import { redirect } from 'next/navigation';
import { Suspense } from 'react';
import { getOptionalSession } from '@/lib/auth/session';
import { homeContext, loadHomeBundle, type HomeBundle } from '@/lib/home/homeData';
import { describeCompare, describeRange } from '@/lib/home/filters';
import { getViews } from '@/lib/home/savedViews';
import { istYmd } from '@/lib/dates/istRange';
import { GlobalFilterBar } from '@/components/home/GlobalFilterBar';
import { ExceptionsStrip } from '@/components/home/ExceptionsStrip';
import { FreshnessStamp } from '@/components/home/FreshnessStamp';
import { DeliveryStripView } from '@/components/home/DeliveryStripView';
import { KpiRow, RecruiterKpiRow } from '@/components/home/KpiRows';
import { DefinitionNote } from '@/components/home/DefinitionNote';
import { SeasonBannerLoader } from '@/components/season/SeasonBannerLoader'; // season

export const dynamic = 'force-dynamic';
export const metadata = { title: 'Home · MailFlow' };

/**
 * Home (DASH-08…12, CAMP-06, REC-06): what needs you first, then delivery health, then the numbers, all under one filter bar
 * (period, compare, scope, channel) held in the address. Super Admins open on the whole organization; everyone else on their
 * workspace. The Dashboard stays as it was, with the same "What needs you today" strip on top.
 */
export default async function HomePage({ searchParams }: { searchParams: Record<string, string | string[] | undefined> }) {
  const session = await getOptionalSession();
  if (!session) redirect('/login');
  const res = homeContext(session, searchParams);
  if (!res.ok) {
    return (
      <div className="p-6">
        <h1 className="font-heading text-2xl font-bold tracking-tight">Home</h1>
        <p className="mt-2 text-sm text-muted-foreground">No workspace is attached to your account yet. Ask an administrator.</p>
      </div>
    );
  }
  const ctx = res.ctx;
  const orgView = ctx.scope.workspaceId === null;

  let bundle: HomeBundle | null = null;
  try {
    bundle = await loadHomeBundle(ctx);
  } catch (err) {
    console.error('[home] could not load', err);
  }
  const views = await getViews(session.organizationId, session.userId).catch(() => []);
  const writable = session.role !== 'VIEWER' && !session.viewingAs;

  return (
    <div className="space-y-5 p-4 sm:p-6">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          {session.viewingAs && <div className="eyebrow mb-2">{session.viewingAs.workspaceName}</div>}
          <h1 className="font-heading text-[26px] font-bold tracking-tight sm:text-3xl">Home</h1>
          <p className="mt-1 text-sm text-faint">What needs you, how mail is landing, and the numbers behind it.</p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <Link href="/dashboard" className="btn-secondary !py-1.5 text-sm">
            Dashboard
          </Link>
          <Link href="/deliverability-health" className="btn-secondary !py-1.5 text-sm">
            Deliverability &amp; Health
          </Link>
        </div>
      </div>

      {/* season: the festive greeting (nothing outside 20 Dec to 4 Jan) */}
      <Suspense fallback={null}>
        <SeasonBannerLoader scope={ctx.scope.workspaceId ? { workspaceId: ctx.scope.workspaceId } : { organizationId: session.organizationId }} canSeeRecruiter={ctx.canSeeRecruiter} orgView={orgView} />
      </Suspense>

      <Suspense fallback={null}>
        <GlobalFilterBar
          filters={ctx.filters}
          today={istYmd(ctx.now)}
          canSeeOrg={ctx.canSeeOrg}
          defaultOrg={ctx.defaultOrg}
          canSeeRecruiter={ctx.canSeeRecruiter}
          rangeText={describeRange(ctx.filters)}
          compareText={describeCompare(ctx.filters)}
          views={views}
          canSaveViews={writable}
          scopeLabel={orgView ? 'Whole organization' : 'Your workspace'}
        />
      </Suspense>

      {!bundle ? (
        <div role="alert" className="panel p-4 text-sm text-foreground">
          The Home numbers could not be loaded just now. Nothing is wrong with your data; reload in a minute, and tell an admin if it stays.
        </div>
      ) : (
        <>
          <FreshnessStamp fresh={bundle.fresh} />
          <ExceptionsStrip list={bundle.exceptions} />
          <DeliveryStripView strip={bundle.strip} scopeOrg={orgView} />
          <KpiRow pair={bundle.kpis} channel={ctx.filters.channel} win={ctx.win} scopeOrg={orgView} asOf={bundle.generatedAt} />
          {bundle.recruiter && (ctx.filters.channel === 'all' || ctx.filters.channel === 'recruiter') && <RecruiterKpiRow k={bundle.recruiter} win={ctx.win} scopeOrg={orgView} asOf={bundle.generatedAt} />}
          <DefinitionNote />
        </>
      )}
    </div>
  );
}
