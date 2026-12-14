'use client';

import { useEffect, useState } from 'react';
import type { ServerIdentity } from '@/lib/system/serverIdentity';
import type { ServerInfoAnswer } from '@/lib/system/serverHealth';
import type { HealthSnapshot, RequestSample } from '@/lib/system/connectionVerdict';
import { linkFromPair, pushSamples, sampleFromEntry, type TimingEntryLike } from '@/components/nav/requestSamples';

const INFO_PATH = '/api/server-info';

export interface ServerStatus {
  info: ServerIdentity | null;
  offline: boolean;
  /** The last ~30 requests this page made to the site (ring buffer, newest last). */
  samples: RequestSample[];
  /** The last /api/server-info health answer with the link time worked out from it; null on the cloud or before the first answer. */
  health: HealthSnapshot | null;
}

/**
 * Everything the top bar shows about the server, from one place: which server answers (asked again every minute and when
 * the tab comes back, as the badge always did) and how the connection to it behaves. The connection part sends NO request
 * of its own: a PerformanceObserver reads the timings the browser already keeps for every request the page makes, and the
 * server-info answer that was being fetched anyway carries the machine's health.
 */
export function useServerStatus(): ServerStatus {
  const [info, setInfo] = useState<ServerIdentity | null>(null);
  const [offline, setOffline] = useState(false);
  const [samples, setSamples] = useState<RequestSample[]>([]);
  const [health, setHealth] = useState<HealthSnapshot | null>(null);

  useEffect(() => {
    let live = true;
    // The cloud-to-server round trip is "the server-info request's server part minus the route's own handling time". The
    // sample (from the observer) and the answer (from fetch) arrive in either order; whichever comes second does the pairing.
    let pairing: { t0: number; handledMs: number } | null = null;
    let infoSample: RequestSample | null = null;
    const tryPair = () => {
      const link = linkFromPair(pairing, infoSample);
      if (link === undefined) return;
      pairing = null;
      setHealth((h) => (h ? { ...h, linkMs: link } : h));
    };

    let observer: PerformanceObserver | null = null;
    try {
      if (typeof PerformanceObserver !== 'undefined') {
        observer = new PerformanceObserver((list) => {
          const fresh: RequestSample[] = [];
          for (const e of list.getEntries()) {
            const end = (e as PerformanceResourceTiming).responseEnd || e.startTime + e.duration; // when it finished, on the performance clock
            const s = sampleFromEntry(e as unknown as TimingEntryLike, window.location.origin, Math.round(performance.timeOrigin + end));
            if (!s) continue;
            fresh.push(s);
            if (s.path === INFO_PATH) infoSample = s;
          }
          if (!fresh.length || !live) return;
          setSamples((prev) => pushSamples(prev, fresh));
          tryPair();
        });
        observer.observe({ type: 'resource', buffered: true });
        observer.observe({ type: 'navigation', buffered: true });
      }
    } catch {
      observer = null; // an old browser: the pill then only has the server's own readings
    }

    const load = async () => {
      const t0 = performance.now();
      try {
        const res = await fetch(INFO_PATH, { cache: 'no-store' });
        if (!res.ok) throw new Error(String(res.status));
        const data = (await res.json()) as ServerInfoAnswer;
        if (!live) return;
        setInfo({ kind: data.kind, label: data.label });
        setOffline(false);
        if (data.health) {
          const h = data.health;
          pairing = { t0, handledMs: h.handledMs };
          setHealth((prev) => ({ ...h, receivedAt: Date.now(), linkMs: prev?.linkMs ?? null }));
          tryPair();
        } else {
          setHealth(null);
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
      observer?.disconnect();
      clearInterval(timer);
      document.removeEventListener('visibilitychange', onVisible);
    };
  }, []);

  return { info, offline, samples, health };
}
