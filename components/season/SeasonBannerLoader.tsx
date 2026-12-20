import { activeSeason } from '@/lib/season/schedule';
import { yearRecap } from '@/lib/season/recap';
import type { Scope } from '@/lib/analytics/metrics';
import { SeasonBanner } from './SeasonBanner';

/**
 * The festive banner for the top of the dashboard and Home: nothing at all outside the festive days (so after 4 Jan it
 * costs nothing and shows nothing). The year numbers are only fetched on the two days-ranges that use them.
 */
export async function SeasonBannerLoader({ scope, canSeeRecruiter, orgView }: { scope: Scope; canSeeRecruiter: boolean; orgView: boolean }) {
  const season = activeSeason();
  if (!season) return null;
  const recap = await yearRecap(scope, canSeeRecruiter);
  return <SeasonBanner initial={season.id} recap={recap} scopeLabel={orgView ? 'across the organization' : 'in your workspace'} />;
}
