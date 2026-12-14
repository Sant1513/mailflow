'use client';

import { Server } from 'lucide-react';
import type { ServerIdentity } from '@/lib/system/serverIdentity';
import { ConnectionPill } from '@/components/nav/ConnectionPill';
import { useServerStatus } from '@/components/nav/useServerStatus';

/**
 * A small pill in the top bar that says which server is answering (Laptop / Oracle server / Cloud), so it is
 * clear where MailFlow is running, especially after it moves, and next to it the connection pill (signal bars and
 * the typical response time) that says why pages are slow when they are. One poll serves both: it asks again every
 * minute and when the tab comes back, so a tab left open shows the new server after a move. Nothing is shown until the
 * first answer.
 */
export function ServerBadge() {
  const { info, offline, samples, health } = useServerStatus();
  return (
    <>
      <ServerBadgeView info={info} offline={offline} />
      <ConnectionPill info={info} offline={offline} samples={samples} health={health} />
    </>
  );
}

/** The pill itself (nothing until the first answer arrives). Exported for tests. */
export function ServerBadgeView({ info, offline }: { info: ServerIdentity | null; offline: boolean }) {
  if (!info) return null;
  return (
    <div
      className="flex h-9 items-center gap-1.5 rounded-full border border-border-subtle bg-muted px-3 text-xs font-medium text-muted-foreground"
      title={offline ? `Last served by the ${info.label}; not reachable right now` : `You are on the ${info.label}`}
      role="status"
      aria-label={`Server: ${info.label}${offline ? ' (not reachable)' : ''}`}
    >
      <span className={`h-2 w-2 shrink-0 rounded-full ${offline ? 'bg-amber-500' : 'bg-emerald-500'}`} aria-hidden />
      <Server size={13} className="shrink-0 text-faint" aria-hidden />
      <span className="hidden whitespace-nowrap xl:inline">{info.label}</span>
    </div>
  );
}
