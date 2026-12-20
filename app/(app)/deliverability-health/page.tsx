import Link from '@/components/ui/AppLink';
import { redirect } from 'next/navigation';
import { Suspense } from 'react';
import { getOptionalSession } from '@/lib/auth/session';
import { homeContext, loadHealthReport, type Freshness } from '@/lib/home/homeData';
import type { HealthReport } from '@/lib/home/mailboxHealth';
import { describeRange } from '@/lib/home/filters';
import { getViews } from '@/lib/home/savedViews';
import { istYmd } from '@/lib/dates/istRange';
import { GlobalFilterBar } from '@/components/home/GlobalFilterBar';
import { FreshnessStamp } from '@/components/home/FreshnessStamp';
import { DefinitionNote } from '@/components/home/DefinitionNote';
import { HealthLinks, MailboxTable, OverallCard, ReasonMix, SoftBounces } from '@/components/home/HealthSections';
import { DnsSection } from '@/components/home/DnsSection';

export const dynamic = 'force-dynamic';
export const metadata = { title: 'Deliverability & Health · MailFlow' };

/**
 * Deliverability & Health (INS-13, INS-14, VIS-21): bounce % per mailbox and by channel, why mail bounced, soft bounces, plain advice
 * and the SPF / DKIM / DMARC state of the sending domains, with when each was checked. Same filter bar as Home; every count opens
 * the emails it counted. Super Admins open on the whole organization, everyone else on their workspace (and, below admin, on their
 * own mailboxes only).
 */
export default async function DeliverabilityHealthPage({ searchParams }: { searchParams: Record<string, string | string[] | undefined> }) {
  const session = await getOptionalSession();
  if (!session) redirect('/login');
  const res = homeContext(session, searchParams);
  if (!res.ok) {
    return (
      <div className="p-6">
        <h1 className="font-heading text-2xl font-bold tracking-tight">Deliverability &amp; Health</h1>
        <p className="mt-2 text-sm text-muted-foreground">No workspace is attached to your account yet. Ask an administrator.</p>
      </div>
    );
  }
  const ctx = res.ctx;
  const orgView = ctx.scope.workspaceId === null;

  let data: { report: HealthReport; fresh: Freshness } | null = null;
  try {
    data = await loadHealthReport(ctx);
  } catch (err) {
    console.error('[health] could not load', err);
  }
  const views = await getViews(session.organizationId, session.userId).catch(() => []);
  const writable = session.role !== 'VIEWER' && !session.viewingAs;
  const mineOnly = ctx.scope.role !== 'ADMIN' && ctx.scope.role !== 'SUPER_ADMIN';

  return (
    <div className="space-y-5 p-4 sm:p-6">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          {session.viewingAs && <div className="eyebrow mb-2">{session.viewingAs.workspaceName}</div>}
          <h1 className="font-heading text-[26px] font-bold tracking-tight sm:text-3xl">Deliverability &amp; Health</h1>
          <p className="mt-1 text-sm text-faint">Is mail landing, which mailbox is hurting, and why it bounces.{mineOnly ? ' You see your own mailboxes.' : ''}</p>
        </div>
        <Link href="/home" className="btn-secondary !py-1.5 text-sm">
          Home
        </Link>
      </div>

      <Suspense fallback={null}>
        <GlobalFilterBar
          filters={ctx.filters}
          today={istYmd(ctx.now)}
          canSeeOrg={ctx.canSeeOrg}
          defaultOrg={ctx.defaultOrg}
          canSeeRecruiter={ctx.canSeeRecruiter}
          showCompare={false}
          rangeText={describeRange(ctx.filters)}
          compareText={null}
          views={views}
          canSaveViews={writable}
          scopeLabel={orgView ? 'Whole organization' : mineOnly ? 'Your mailboxes' : 'Your workspace'}
        />
      </Suspense>

      {!data ? (
        <div role="alert" className="panel p-4 text-sm text-foreground">
          The health numbers could not be loaded just now. Nothing is wrong with your data; reload in a minute, and tell an admin if it stays.
        </div>
      ) : (
        <>
          <FreshnessStamp fresh={data.fresh} />
          <HealthBody report={data.report} ctx={{ channel: ctx.filters.channel, win: ctx.win, scopeOrg: orgView, generatedAt: data.report.generatedAt }} />
        </>
      )}

      <section id="auth" aria-labelledby="auth-title" className="panel scroll-mt-20 p-4" data-testid="health-auth">
        <h2 id="auth-title" className="font-heading text-base font-semibold text-foreground">
          Sender authentication
        </h2>
        <p className="text-xs text-faint">SPF, DKIM and DMARC of the sending domains. Receiving servers use them to decide whether to trust the mail; without them the blocks above get worse. Looked up at most every six hours.</p>
        <Suspense fallback={<p className="mt-3 text-sm text-muted-foreground">Checking sender authentication…</p>}>
          <DnsSection scope={ctx.scope} />
        </Suspense>
      </section>

      <DefinitionNote health />
      <HealthLinks />
    </div>
  );
}

function HealthBody({ report, ctx }: { report: HealthReport; ctx: { channel: import('@/lib/home/filters').Channel; win: import('@/lib/home/filters').TimeWindow; scopeOrg: boolean; generatedAt: string } }) {
  return (
    <>
      <OverallCard report={report} ctx={ctx} />
      <MailboxTable report={report} ctx={ctx} />
      <div className="grid gap-5 lg:grid-cols-2">
        <ReasonMix report={report} ctx={ctx} />
        <SoftBounces report={report} />
      </div>
    </>
  );
}
