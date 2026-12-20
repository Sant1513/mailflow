'use client';

import { useSyncExternalStore } from 'react';
import { isSeasonId, type SeasonId } from '@/lib/season/schedule';

/** The festive look painted right now (`data-season` on <html>), null when none: off, or after the last day. */
function subscribe(onChange: () => void) {
  const mo = new MutationObserver(onChange);
  mo.observe(document.documentElement, { attributes: true, attributeFilter: ['data-season', 'data-season-active'] });
  return () => mo.disconnect();
}
const read = (attr: string) => (): SeasonId | null => {
  const v = document.documentElement.getAttribute(attr);
  return isSeasonId(v) ? v : null;
};
const readPainted = read('data-season');
const readActive = read('data-season-active');
const none = () => null;

export function useSeason(): SeasonId | null {
  return useSyncExternalStore(subscribe, readPainted, none);
}

/** The look the date calls for (even when this person switched it off), null when there is none. */
export function useActiveSeason(): SeasonId | null {
  return useSyncExternalStore(subscribe, readActive, none);
}
