'use client';

import { useEffect } from 'react';
import { usePathname } from 'next/navigation';
import { pageTitle } from '@/lib/ui/pageTitle';

/** Sets the browser-tab title to the current page ("Campaigns — MailFlow"); renders nothing (VIS-14). */
export function RouteTitle() {
  const pathname = usePathname();
  useEffect(() => {
    document.title = pageTitle(pathname);
  }, [pathname]);
  return null;
}
