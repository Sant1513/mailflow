import '@/app/season.css'; // season: the festive looks, 20 Dec 2026 to 4 Jan 2027
import { activeSeason, seasonInitScript } from '@/lib/season/schedule';
import { SeasonScope } from './SeasonScope';
import { SeasonDecor } from './SeasonDecor';
import { SeasonFx } from './SeasonFx';

/**
 * Everything a page needs to wear the festive look, in one piece: the first-paint script that sets the look on <html>,
 * the garland along the top and the falling snow or fireworks. It renders nothing outside the festive days. Put it first
 * inside the page; the signed-in app, the landing and sign-in page and the small public pages of the product use it.
 * Pages meant for people outside the team (signing, unsubscribe, RSVP) do not.
 */
export function SeasonShell() {
  const season = activeSeason();
  if (!season) return null;
  return (
    <>
      <script dangerouslySetInnerHTML={{ __html: seasonInitScript(season.id) }} />
      <SeasonScope active={season.id} />
      <SeasonDecor />
      <SeasonFx />
    </>
  );
}
