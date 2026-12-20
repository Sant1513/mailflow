import NextLink from 'next/link';
import type { ComponentProps } from 'react';

/**
 * The app's link: next/link with the background pre-loading switched off.
 *
 * By default Next.js fetches the next page of EVERY link that scrolls into view, so each page view of the sidebar, the top
 * bar and a table of rows sent 15 to 50 extra requests. Through the Vercel front door every request is a fresh connection
 * to the server (about 1.5 s each over the Tailscale Funnel), the extra ones queued up in front of the click and made a tab
 * switch take 5 to 12 s (measured 2026-12-20: the page the person clicked waited 1.6 to 3.4 s just to start). Pre-loading
 * saves nothing here anyway: every page is rendered per person, so only the loading screen could be fetched early.
 *
 * Use this everywhere instead of importing next/link. A link that really should pre-load can say prefetch={true}.
 */
export default function AppLink(props: ComponentProps<typeof NextLink>) {
  return <NextLink prefetch={false} {...props} />;
}
