import { istYmd } from '@/lib/dates/istRange';

/**
 * The festive looks (Christmas 2026 to New Year 2027), one after the other, each for a range of India days.
 * Outside every range the app is exactly as it always is: when the last range ends nothing is switched off
 * by hand, the date simply stops matching (and the cleanup commit deletes lib/season, components/season and
 * app/season.css). Change a date here and it is the only place.
 *
 * The look is only a set of colour tokens (app/season.css), a few static decorations (components/season) and one
 * banner on the dashboard. It never touches emails, and not the public pages (login, sign, unsubscribe, RSVP).
 */
export type SeasonId = 'evergreen' | 'frost' | 'midnight' | 'aqua';

export interface SeasonDef {
  id: SeasonId;
  /** What the person sees it called. */
  name: string;
  /** First and last India day, inclusive (YYYY-MM-DD). */
  from: string;
  to: string;
}

export const SEASONS: readonly SeasonDef[] = [
  { id: 'evergreen', name: 'Christmas: evergreen and champagne', from: '2026-12-20', to: '2026-12-26' },
  { id: 'frost', name: 'Winter frost', from: '2026-12-27', to: '2026-12-29' },
  { id: 'midnight', name: 'New Year: midnight and gold', from: '2026-12-30', to: '2027-01-01' },
  { id: 'aqua', name: 'Fresh start: aqua', from: '2027-01-02', to: '2027-01-04' },
];

export const SEASON_IDS: readonly SeasonId[] = SEASONS.map((s) => s.id);

/** The look for this moment, by India date; null on every other day (so: normal from 5 Jan 2027). */
export function activeSeason(now: Date = new Date()): SeasonDef | null {
  const day = istYmd(now);
  return SEASONS.find((s) => day >= s.from && day <= s.to) ?? null;
}

export function isSeasonId(v: unknown): v is SeasonId {
  return typeof v === 'string' && (SEASON_IDS as readonly string[]).includes(v);
}

/** One person's own switch ("Festive look" in the profile menu): per browser, never for the others. */
export const SEASON_OFF_KEY = 'mailflow.season';
/** `?season=frost` shows another look for this tab (to look at them); `?season=clear` goes back. Only while a look is active. */
export const SEASON_PREVIEW_KEY = 'mailflow.season-preview';

/**
 * Which look to paint: the preview of this tab when there is one, else the date's look; nothing when the person
 * switched it off. Pure, so it can be tested (the inline script below does the same on the first paint).
 */
export function resolveSeason(active: SeasonId | null, preview: string | null, off: boolean): SeasonId | null {
  if (!active || off) return null;
  return isSeasonId(preview) ? preview : active;
}

/**
 * Runs before first paint (inlined by app/(app)/layout.tsx, the signed-in app only) so the page never flashes the
 * normal look first. Sets `data-season-active` (the date's look, for the switch in the profile menu) and `data-season`
 * (what is painted). Kept as a string for the same reason as the theme script.
 */
export function seasonInitScript(active: SeasonId): string {
  return `(function(){try{var d=document.documentElement;var a=${JSON.stringify(active)};var ids=${JSON.stringify(SEASON_IDS)};d.setAttribute('data-season-active',a);var q=new URLSearchParams(location.search).get('season');if(q==='clear')sessionStorage.removeItem(${JSON.stringify(SEASON_PREVIEW_KEY)});else if(q&&ids.indexOf(q)>-1)sessionStorage.setItem(${JSON.stringify(SEASON_PREVIEW_KEY)},q);var p=sessionStorage.getItem(${JSON.stringify(SEASON_PREVIEW_KEY)});var s=(p&&ids.indexOf(p)>-1)?p:a;if(localStorage.getItem(${JSON.stringify(SEASON_OFF_KEY)})==='off')s='';if(s)d.setAttribute('data-season',s);else d.removeAttribute('data-season');}catch(e){}})();`;
}

/** The instant the New Year starts in India, for the midnight look's countdown. */
export const NEW_YEAR_MIDNIGHT_IST = new Date('2027-01-01T00:00:00+05:30');

export interface Countdown {
  days: number;
  hours: number;
  minutes: number;
  seconds: number;
  done: boolean;
}

export function countdownTo(target: Date, now: Date = new Date()): Countdown {
  const ms = target.getTime() - now.getTime();
  if (ms <= 0) return { days: 0, hours: 0, minutes: 0, seconds: 0, done: true };
  const total = Math.floor(ms / 1000);
  return { days: Math.floor(total / 86_400), hours: Math.floor((total % 86_400) / 3600), minutes: Math.floor((total % 3600) / 60), seconds: total % 60, done: false };
}
