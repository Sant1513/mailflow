import { redirect } from 'next/navigation';
import { getOptionalSession } from '@/lib/auth/session';
import { hasPlacementReportsAccess } from '@/lib/placementReports/access';
import { NoAccess } from '@/components/placementReports/NoAccess';

/** Every Placement Reports page passes through here: the product is only for people a Super Admin switched it on for. */
export default async function PlacementReportsLayout({ children }: { children: React.ReactNode }) {
  const session = await getOptionalSession();
  if (!session) redirect('/login');
  if (!(await hasPlacementReportsAccess(session))) return <NoAccess />;
  return <>{children}</>;
}
