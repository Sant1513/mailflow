import { activeSeason } from '@/lib/season/schedule';
import { SeasonBanner } from './SeasonBanner';

/**
 * The festive greeting for the public landing and sign-in page: the same drawing and greeting as inside the app, but never
 * any numbers (this page is open to everyone). Nothing outside the festive days.
 */
export function SeasonGreeting() {
  const season = activeSeason();
  if (!season) return null;
  return (
    <div className="relative z-10 mx-auto max-w-6xl px-4 pt-4 sm:px-6">
      <SeasonBanner initial={season.id} recap={null} scopeLabel="" variant="public" />
    </div>
  );
}
