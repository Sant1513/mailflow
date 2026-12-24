import { getOptionalSession } from '@/lib/auth/session';
import { PLACEMENT_REPORTS } from '@/lib/placementReports/reports';
import { snapshotHistory } from '@/lib/placementReports/snapshot';
import { getSource, sheetsAccounts } from '@/lib/placementReports/source';
import { ReportData } from '@/components/placementReports/ReportData';
import { PageHeader } from '@/components/ui/PageHeader';

export const metadata = { title: 'Data · Placement Reports' };
export const dynamic = 'force-dynamic';

/** Where a Super Admin connects each report to its Google Sheet. Anybody else gets a short "ask a Super Admin" note (the API refuses them too). */
export default async function PlacementReportsDataPage() {
  const session = await getOptionalSession();
  if (session?.role !== 'SUPER_ADMIN') {
    return (
      <div className="space-y-6 p-4 sm:p-6">
        <PageHeader eyebrow="Placement Reports" title="Data" description="Only a Super Admin connects report data." />
      </div>
    );
  }
  const accounts = await sheetsAccounts(session.organizationId);
  const reports = await Promise.all(
    PLACEMENT_REPORTS.map(async (r) => {
      const source = await getSource(session.organizationId, r.slug);
      return {
        ...r,
        source: source && { ...source, connectedAt: source.connectedAt.toISOString(), lastRefreshAt: source.lastRefreshAt?.toISOString() ?? null },
        history: (await snapshotHistory(session.organizationId, r.slug)).map((h) => ({ ...h, createdAt: h.createdAt.toISOString() })),
      };
    }),
  );
  return (
    <div className="space-y-6 p-4 sm:p-6">
      <PageHeader
        eyebrow="Placement Reports"
        title="Data"
        description="Each report reads your Google Sheet directly, through a Google account connected to MailFlow. The data stays in MailFlow and is shown only to people with access. It refreshes by itself every hour and whenever someone presses Refresh in the report."
      />
      <ReportData reports={reports} accounts={accounts} />
    </div>
  );
}
