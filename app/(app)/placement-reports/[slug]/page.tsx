import { notFound } from 'next/navigation';
import { getOptionalSession } from '@/lib/auth/session';
import { placementReport } from '@/lib/placementReports/reports';
import { latestSnapshot } from '@/lib/placementReports/snapshot';
import { refreshIfStale } from '@/lib/placementReports/refresh';
import { ReportFrame } from '@/components/placementReports/ReportFrame';
import { PageHeader } from '@/components/ui/PageHeader';

export const dynamic = 'force-dynamic';

export async function generateMetadata({ params }: { params: { slug: string } }) {
  const r = placementReport(params.slug);
  return { title: `${r?.name ?? 'Report'} · Placement Reports` };
}

/** One report. The page itself is static (public/placement-reports/<slug>/); its data comes from the API, which checks access again. */
export default async function PlacementReportPage({ params }: { params: { slug: string } }) {
  const report = placementReport(params.slug);
  if (!report) notFound();
  const session = await getOptionalSession();
  if (session && report.kind === 'metabase') await refreshIfStale(session.organizationId, report.slug); // first visit, or a missed schedule
  const snap = session ? await latestSnapshot(session.organizationId, report.slug) : null;
  if (!snap) {
    return (
      <div className="space-y-6 p-4 sm:p-6">
        <PageHeader
          eyebrow="Placement Reports"
          title={report.name}
          description={
            session?.role === 'SUPER_ADMIN'
              ? 'No data has been loaded for this report yet. Open the Data page to see why or to load it.'
              : 'No data has been uploaded for this report yet. A Super Admin uploads it.'
          }
        />
      </div>
    );
  }
  return <ReportFrame slug={report.slug} name={report.name} />;
}
