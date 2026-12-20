'use client';

import { useEffect } from 'react';
import { SEASON_OFF_KEY, SEASON_PREVIEW_KEY, resolveSeason, type SeasonId } from '@/lib/season/schedule';

/**
 * Keeps the festive look tied to the signed-in app: the inline script in the layout paints it before first paint, this
 * re-applies it after hydration and removes it when the person leaves the app by an in-page link (sign out to the
 * login page), so the public pages never carry it.
 */
export function SeasonScope({ active }: { active: SeasonId }) {
  useEffect(() => {
    const d = document.documentElement;
    let preview: string | null = null;
    let off = false;
    try {
      preview = sessionStorage.getItem(SEASON_PREVIEW_KEY);
      off = localStorage.getItem(SEASON_OFF_KEY) === 'off';
    } catch {
      /* private mode: the date's look */
    }
    d.setAttribute('data-season-active', active);
    const painted = resolveSeason(active, preview, off);
    if (painted) d.setAttribute('data-season', painted);
    else d.removeAttribute('data-season');
    return () => {
      d.removeAttribute('data-season');
      d.removeAttribute('data-season-active');
    };
  }, [active]);
  return null;
}
