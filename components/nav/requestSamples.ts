/**
 * Turns what the browser's Performance API knows about a request into a sample for the connection pill. Pure: no
 * browser globals, so it is tested without a browser. Costs no request: the entries already exist for every page,
 * script and API call, and the Server-Timing header the front door adds rides along on the responses it forwards.
 */
import type { RequestSample } from '@/lib/system/connectionVerdict';

/** The bits of PerformanceResourceTiming / PerformanceNavigationTiming that are read. */
export interface TimingEntryLike {
  name: string;
  entryType: string;
  startTime: number;
  requestStart: number;
  responseStart: number;
  responseEnd: number;
  transferSize?: number;
  serverTiming?: ReadonlyArray<{ name: string; duration: number; description: string }>;
}

/** Entries the ring keeps: the last N requests. */
export const RING_SIZE = 30;
/** The front door names the server's part after the server it forwarded to (middleware.ts). */
const UPSTREAM_NAMES = ['laptop', 'server'];

/** The sample for one entry, or null when it says nothing about the connection (another site, a cache hit, no response). */
export function sampleFromEntry(e: TimingEntryLike, origin: string, at: number): RequestSample | null {
  if (e.entryType !== 'resource' && e.entryType !== 'navigation') return null;
  let url: URL;
  try {
    url = new URL(e.name);
  } catch {
    return null;
  }
  if (url.origin !== origin) return null;
  // transferSize 0 = answered from the browser's cache: no trip happened. (Missing = an old browser: keep it.)
  if (e.transferSize === 0) return null;
  const ttfbMs = e.responseStart - e.requestStart;
  const totalMs = e.responseEnd - e.startTime;
  if (!(e.requestStart > 0) || !(e.responseStart > 0) || !Number.isFinite(ttfbMs) || ttfbMs < 0 || ttfbMs > 120_000) return null;
  const up = e.serverTiming?.find((t) => UPSTREAM_NAMES.includes(t.name));
  const tries = e.serverTiming?.find((t) => t.name === 'tries');
  const triesN = tries ? Number(tries.description) : NaN;
  return {
    at,
    startMs: e.startTime,
    path: url.pathname,
    totalMs: Number.isFinite(totalMs) && totalMs >= 0 ? totalMs : ttfbMs,
    ttfbMs,
    upstreamMs: up && Number.isFinite(up.duration) && up.duration >= 0 ? up.duration : null,
    tries: Number.isInteger(triesN) && triesN >= 1 && triesN <= 20 ? triesN : null,
  };
}

/**
 * The cloud-to-server round trip from one /api/server-info request: its server part (from the observer's sample) minus the
 * route's own handling time (from the answer). The sample and the answer arrive in either order, so this is asked again
 * whenever one of them arrives: undefined = not both here yet (or the sample belongs to an earlier poll), null = both here
 * but the request carried no server timing, a number = the link time in ms.
 */
export function linkFromPair(pair: { t0: number; handledMs: number } | null, sample: RequestSample | null): number | null | undefined {
  if (!pair || !sample || sample.startMs < pair.t0 - 2) return undefined;
  return sample.upstreamMs === null ? null : Math.max(0, sample.upstreamMs - pair.handledMs);
}

/** Adds samples to the ring, oldest out. */
export function pushSamples(ring: RequestSample[], add: RequestSample[], size: number = RING_SIZE): RequestSample[] {
  return add.length ? [...ring, ...add].slice(-size) : ring;
}
