'use client';

import { Gift } from 'lucide-react';
import { SEASON_OFF_KEY, SEASON_PREVIEW_KEY, resolveSeason } from '@/lib/season/schedule';
import { useActiveSeason, useSeason } from './useSeason';

/** This person's own switch for the festive look, kept in this browser (nobody else's screen changes). */
function useSeasonToggle() {
  const active = useActiveSeason();
  const painted = useSeason();
  const on = painted !== null;
  function toggle() {
    if (!active) return;
    const d = document.documentElement;
    try {
      if (on) localStorage.setItem(SEASON_OFF_KEY, 'off');
      else localStorage.removeItem(SEASON_OFF_KEY);
    } catch {
      /* private mode: still applies to this page */
    }
    let preview: string | null = null;
    try {
      preview = sessionStorage.getItem(SEASON_PREVIEW_KEY);
    } catch {
      /* ignore */
    }
    const next = resolveSeason(active, preview, on);
    if (next) d.setAttribute('data-season', next);
    else d.removeAttribute('data-season');
  }
  return { active, on, toggle };
}

/** "Festive look" in the profile menu while a festive look is on. Shows nothing outside the festive days. */
export function SeasonSwitch({ onDone }: { onDone?: () => void }) {
  const { active, on, toggle } = useSeasonToggle();
  if (!active) return null;
  return (
    <button
      type="button"
      onClick={() => {
        toggle();
        onDone?.();
      }}
      role="switch"
      aria-checked={on}
      className="flex w-full items-center gap-2 rounded-xl px-3 py-2 text-left text-muted-foreground hover:bg-elevated hover:text-foreground"
    >
      <Gift size={15} /> Festive look
      <span className={`ml-auto rounded-full px-2 py-0.5 text-[10px] font-semibold ${on ? 'bg-ink text-ink-foreground' : 'bg-muted text-faint'}`}>{on ? 'On' : 'Off'}</span>
    </button>
  );
}

/** The same switch as a small link in the footer of the landing page, where there is no profile menu. */
export function SeasonFooterSwitch() {
  const { active, on, toggle } = useSeasonToggle();
  if (!active) return null;
  return (
    <button type="button" onClick={toggle} role="switch" aria-checked={on} className="inline-flex items-center gap-1.5 rounded-full border border-border px-2.5 py-1 text-xs text-muted-foreground hover:bg-elevated hover:text-foreground">
      <Gift size={12} aria-hidden /> Festive look: {on ? 'on' : 'off'}
    </button>
  );
}
