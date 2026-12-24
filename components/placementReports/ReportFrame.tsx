'use client';

import { useEffect, useState } from 'react';

/**
 * Shows one report inside the MailFlow page. The report is a static page from public/placement-reports/<slug>/ in a same-site frame; it
 * follows MailFlow's light or dark theme, writes its filters back to this page's address (so a copied link opens the same view), and reads
 * its data from the API with the person's own session.
 */
export function ReportFrame({ slug, name }: { slug: string; name: string }) {
  const [src, setSrc] = useState<string | null>(null);
  useEffect(() => {
    const q = new URLSearchParams(window.location.search);
    q.set('embed', '1');
    setSrc(`/placement-reports/${slug}/index.html?${q.toString()}`);
  }, [slug]);
  return (
    <div className="h-[calc(100dvh-4rem)] p-2 sm:p-3 lg:h-[calc(100dvh-4.5rem)]">
      {src && <iframe key={src} src={src} title={`${name} report`} className="h-full w-full rounded-lg border-0" />}
    </div>
  );
}
