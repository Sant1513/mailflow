import fs from 'node:fs';
import os from 'node:os';
import { monitorEventLoopDelay, type IntervalHistogram } from 'node:perf_hooks';
import { prisma } from '@/lib/db/client';
import { parseHostStats, type HostStatsFile, type ServerHealth } from '@/lib/system/serverHealth';

/**
 * How healthy the machine running the app is, for /api/server-info (and the connection pill in the top bar). Node only.
 * Four independent readings; any of them can be missing without the others being affected:
 *  - the supervisor's file (Wi-Fi signal and speed, CPU, memory; laptop-server/netstats.mjs, path in MAILFLOW_NETSTATS_FILE),
 *  - the event-loop delay of this app process (how long work waits because the app is busy),
 *  - a `select 1` on the database (short timeout; it also waits for a free connection, so a clogged pool shows up here),
 *  - the free memory, read live when the file has none.
 */

const STALE_SEC = 180; // the supervisor writes every ~45 s; a reading older than this is not shown as current
const LOOP_RESOLUTION_MS = 50;
const LOOP_WINDOW_MS = 60_000;
const DB_TIMEOUT_MS = 1500;
const DB_CACHE_MS = 5000;

/** The supervisor's file, or null (no path, no file, unreadable, not our format). Never throws. */
export function readHostStats(file: string | undefined = process.env.MAILFLOW_NETSTATS_FILE, read: (path: string) => string = (p) => fs.readFileSync(p, 'utf8')): HostStatsFile | null {
  if (!file) return null;
  try {
    return parseHostStats(read(file));
  } catch {
    return null;
  }
}

// ---------- event-loop delay ----------
let loop: IntervalHistogram | null = null;
let loopSince = 0;
let lastLoop: ServerHealth['eventLoop'] = null;

const lagMs = (ns: number) => Math.max(0, Math.round((ns / 1e6 - LOOP_RESOLUTION_MS) * 10) / 10); // an idle loop reads about its resolution

/**
 * The app's event-loop delay over the last minute or so (the histogram is cleared when a window is older than a minute).
 * The first call only starts the measuring (null); a reading right after a clear repeats the previous window's.
 */
export function eventLoopLag(now: number = Date.now()): ServerHealth['eventLoop'] {
  if (!loop) {
    loop = monitorEventLoopDelay({ resolution: LOOP_RESOLUTION_MS });
    loop.enable();
    loopSince = now;
    return null;
  }
  const enough = now - loopSince >= 2000 && (loop as IntervalHistogram & { count?: number }).count !== 0;
  if (enough) {
    lastLoop = { meanMs: lagMs(loop.mean), p99Ms: lagMs(loop.percentile(99)), maxMs: lagMs(loop.max) };
    if (now - loopSince >= LOOP_WINDOW_MS) {
      loop.reset();
      loopSince = now;
    }
  }
  return lastLoop;
}

// ---------- database ----------
let dbCache: { at: number; result: { ms: number | null; timedOut: boolean } } | null = null;
let dbInFlight: Promise<{ ms: number | null; timedOut: boolean }> | null = null;

/** `select 1` timed, with a 1.5 s limit; read-only, and answered from the last result for 5 s so many tabs cost one query. */
export async function pingDatabase(
  now: number = Date.now(),
  query: () => Promise<unknown> = () => prisma.$queryRaw`select 1`,
  timeoutMs: number = DB_TIMEOUT_MS,
): Promise<{ ms: number | null; timedOut: boolean }> {
  if (dbCache && now - dbCache.at < DB_CACHE_MS) return dbCache.result;
  if (dbInFlight) return dbInFlight;
  dbInFlight = (async () => {
    const t0 = performance.now();
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      await Promise.race([query(), new Promise((_, reject) => { timer = setTimeout(() => reject(new Error('timeout')), timeoutMs); })]);
      return { ms: Math.round((performance.now() - t0) * 10) / 10, timedOut: false };
    } catch {
      return { ms: null, timedOut: true };
    } finally {
      if (timer) clearTimeout(timer);
    }
  })()
    .then((result) => {
      dbCache = { at: Date.now(), result };
      return result;
    })
    .finally(() => {
      dbInFlight = null;
    });
  return dbInFlight;
}

/** Test hook: forget what was measured. */
export function resetHostHealthForTests() {
  loop?.disable();
  loop = null;
  lastLoop = null;
  dbCache = null;
  dbInFlight = null;
}

/**
 * The health block of /api/server-info. `startedAt` is performance.now() at the start of the route, so `handledMs` covers
 * everything the route did (session check, database ping) - the browser subtracts it from the time the cloud waited, which
 * leaves the pure round trip between the cloud and this machine.
 */
export async function collectHealth(startedAt: number, deps: { now?: number; stats?: HostStatsFile | null; ping?: typeof pingDatabase } = {}): Promise<ServerHealth> {
  const now = deps.now ?? Date.now();
  const stats = deps.stats === undefined ? readHostStats() : deps.stats;
  const ageSec = stats ? Math.max(0, Math.round((now - stats.at) / 1000)) : null;
  const fresh = stats && ageSec !== null && ageSec <= STALE_SEC ? stats : null;
  const db = await (deps.ping ?? pingDatabase)(now);
  const eventLoop = eventLoopLag(now);
  return {
    handledMs: Math.round((performance.now() - startedAt) * 10) / 10,
    eventLoop,
    dbMs: db.ms,
    dbTimedOut: db.timedOut,
    cpuPct: fresh?.cpuPct ?? null,
    freeMemMb: fresh?.freeMemMb ?? Math.round(os.freemem() / 1048576),
    totalMemMb: fresh?.totalMemMb ?? Math.round(os.totalmem() / 1048576),
    wifi: fresh?.wifi ?? null,
    hostAgeSec: ageSec,
  };
}
