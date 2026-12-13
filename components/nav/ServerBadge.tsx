'use client';

import { useEffect, useState } from 'react';
import { Server } from 'lucide-react';
import type { ServerIdentity } from '@/lib/system/serverIdentity';

/**
 * A small pill in the top bar that says which server is answering (Laptop / Oracle server / Cloud), so it is
 * clear where MailFlow is running, especially after it moves. It asks again every minute and when the tab
 * comes back, so a tab left open shows the new server after a move. Nothing is shown until the first answer.
 */
export function ServerBadge() {
  const [info, setInfo] = useState<ServerIdentity | null>(null);
  const [offline, setOffline] = useState(false);

  useEffect(() => {
    let live = true;
    const load = async () => {
      try {
        const res = await fetch('/api/server-info', { cache: 'no-store' });
        if (!res.ok) throw new Error(String(res.status));
        const data = (await res.json()) as ServerIdentity;
        if (live) {
          setInfo(data);
          setOffline(false);
        }
      } catch {
        if (live) setOffline(true);
      }
    };
    void load();
    const timer = setInterval(load, 60_000);
    const onVisible = () => document.visibilityState === 'visible' && void load();
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      live = false;
      clearInterval(timer);
      document.removeEventListener('visibilitychange', onVisible);
    };
  }, []);

  return <ServerBadgeView info={info} offline={offline} />;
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
