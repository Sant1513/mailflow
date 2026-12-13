'use client';

import { useEffect } from 'react';
import { usePathname } from 'next/navigation';
import { pageTitle } from '@/lib/ui/pageTitle';

/**
 * Sets the browser-tab title to the current page ("Campaigns — MailFlow"); renders nothing (VIS-14).
 * Next puts the layout's generic title back each time the page re-renders (seen on a hard load of the dashboard:
 * "Dashboard — MailFlow", then "MailFlow — Masai School" again), so a one-time assignment is not enough: the title
 * is watched and re-applied for as long as this page is open.
 */
export function RouteTitle() {
  const pathname = usePathname();
  useEffect(() => {
    const want = pageTitle(pathname);
    const apply = () => {
      if (document.title !== want) document.title = want;
    };
    apply();
    const watcher = new MutationObserver(apply);
    watcher.observe(document.head, { subtree: true, childList: true, characterData: true });
    return () => watcher.disconnect();
  }, [pathname]);
  return null;
}
