import { notFound } from 'next/navigation';
import { getOptionalSession } from '@/lib/auth/session';
import { placementReport } from '@/lib/placementReports/reports';
import { latestSnapshot } from '@/lib/placementReports/snapshot';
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
  const snap = session ? await latestSnapshot(session.organizationId, report.slug) : null;
  if (!snap) {
    return (
      <div className="space-y-6 p-4 sm:p-6">
        <PageHeader
          eyebrow="Placement Reports"
          title={report.name}
          description={
            session?.role === 'SUPER_ADMIN'
              ? 'No data has been uploaded for this report yet. Upload its data file on the Upload data page.'
              : 'No data has been uploaded for this report yet. A Super Admin uploads it.'
          }
        />
      </div>
    );
  }
  return <ReportFrame slug={report.slug} name={report.name} />;
}
