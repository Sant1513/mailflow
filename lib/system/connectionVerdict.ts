/**
 * "Why is MailFlow slow right now?", as plain functions (no browser, no I/O), behind the connection pill in the top bar.
 *
 * A page that feels slow was slow in one of three places:
 *   1. YOURS  - between your browser and Vercel (your own connection),
 *   2. LINK   - between Vercel and the server (the laptop's Wi-Fi and the Tailscale hop),
 *   3. WORK   - on the server itself (CPU, the app's event loop, the database).
 * Every request the browser makes gives its time to first byte (TTFB). The front door (middleware.ts) adds
 * `Server-Timing: laptop;dur=<ms>` = the time from asking the server until its first byte came back (retries included).
 * So YOURS = TTFB - laptop. The server answers /api/server-info with its own handling time, and the same request's laptop
 * part minus that is the pure LINK time; what is left of the laptop part is WORK. Machine readings (Wi-Fi signal, CPU,
 * event-loop delay, database ping) then say which kind of "slow" it is.
 */
import type { ServerKind } from '@/lib/system/serverIdentity';
import type { ServerHealth } from '@/lib/system/serverHealth';

export type ConnLevel = 'good' | 'slow' | 'bad' | 'unknown';
export type ConnCause = 'none' | 'yours' | 'link' | 'wifi' | 'busy' | 'database' | 'server' | 'offline' | 'unknown';

/** One request the browser made to this site, as the Performance API reports it. */
export interface RequestSample {
  /** Date.now() when it finished. */
  at: number;
  /** When it started on the browser's performance clock (ties a request to the answer the page got for it). */
  startMs: number;
  /** Path only (never the query), for the one request we pair with the server's answer. */
  path: string;
  totalMs: number;
  /** Time to first byte: request sent -> first byte back. */
  ttfbMs: number;
  /** The `laptop` Server-Timing entry: the front door's wait for the server's first byte (all tries); null when not forwarded. */
  upstreamMs: number | null;
  /** How many tries the door needed (1 = first try worked); null when unknown. */
  tries: number | null;
}

/** The last /api/server-info answer plus what the browser worked out from the same request. */
export interface HealthSnapshot extends ServerHealth {
  /** Time of the answer (Date.now()). */
  receivedAt: number;
  /** Vercel -> server -> Vercel round trip with no work in it (the request's laptop part minus the route's own time); null when unknown. */
  linkMs: number | null;
}

export interface Summary {
  /** Samples the verdict is based on: the forwarded requests when there are any, else every fresh request. */
  count: number;
  /** How many of them carried the server part. */
  viaDoor: number;
  /** Typical response time: median time to first byte. */
  ttfbMs: number | null;
  /** Your connection: median of (TTFB - server part). */
  yourMs: number | null;
  /** Cloud <-> server round trip (measured pure when possible, else the quickest recent request). */
  linkMs: number | null;
  /** What the server spends (median server part minus the link). */
  workMs: number | null;
  /** Share of recent requests that needed more than one try, 0-100. */
  retriedPct: number;
}

export interface Verdict {
  level: ConnLevel;
  cause: ConnCause;
  /** One plain line: "All fine", "Laptop Wi-Fi is weak (signal 31%)", ... */
  message: string;
  /** An optional second line with the supporting number. */
  detail: string | null;
  summary: Summary;
  /** 0-4 filled bars for the icon. */
  bars: 0 | 1 | 2 | 3 | 4;
}

/** [slow from, bad from] in ms for each part; below the first number is good. */
export const LIMITS = {
  ttfb: [800, 2000],
  yours: [250, 800],
  link: [400, 1000],
  work: [600, 1500],
  db: [150, 600],
  loop: [100, 400],
} as const;
const CPU_BUSY = 85;
const CPU_SEVERE = 92;
const WIFI_WEAK = 50; // below this the signal is weak
const WIFI_SEVERE = 30; // below this it is bad even if pages still load fine
const LOOP_BUSY_P99 = 200;
const DB_SLOW_MS = 300;
const DB_SEVERE_MS = 800;
const RETRY_NOTE_PCT = 15;
const MIN_SAMPLES = 3;
/** A sample older than this is forgotten (a tab left open for hours should not judge today's connection by this morning's). */
export const FRESH_MS = 10 * 60_000;

export type Rating = 'good' | 'slow' | 'bad';

export function rate(metric: keyof typeof LIMITS, ms: number): Rating {
  const [slow, bad] = LIMITS[metric];
  return ms >= bad ? 'bad' : ms >= slow ? 'slow' : 'good';
}

export function rateWifi(signalPct: number): Rating {
  return signalPct < WIFI_SEVERE ? 'bad' : signalPct < WIFI_WEAK ? 'slow' : 'good';
}

export function rateCpu(pct: number): Rating {
  return pct >= CPU_SEVERE ? 'bad' : pct >= CPU_BUSY ? 'slow' : 'good';
}

export function median(values: number[]): number | null {
  const v = values.filter((n) => Number.isFinite(n)).sort((a, b) => a - b);
  if (!v.length) return null;
  const mid = v.length >> 1;
  return v.length % 2 ? v[mid]! : (v[mid - 1]! + v[mid]!) / 2;
}

/** "420 ms", "1.4 s", "12 s". */
export function formatMs(ms: number): string {
  if (!Number.isFinite(ms)) return '-';
  if (ms < 1000) return `${Math.round(ms)} ms`;
  const s = ms / 1000;
  return s < 10 ? `${s.toFixed(1)} s` : `${Math.round(s)} s`;
}

export function summarize(samples: RequestSample[], health: HealthSnapshot | null, now: number = Date.now()): Summary {
  const fresh = samples.filter((s) => now - s.at <= FRESH_MS && Number.isFinite(s.ttfbMs) && s.ttfbMs >= 0);
  const door = fresh.filter((s): s is RequestSample & { upstreamMs: number } => s.upstreamMs !== null && Number.isFinite(s.upstreamMs));
  // Static files the front door serves itself (logo, icons) never reach the server and answer in a flash: they would hide a
  // slow link. So once any forwarded request is known, only those count; with none (cloud, dev) every request does.
  const basis = door.length ? door : fresh;
  const ttfbMs = median(basis.map((s) => s.ttfbMs));
  const yourMs = median(door.map((s) => Math.max(0, s.ttfbMs - s.upstreamMs)));
  const upstream = median(door.map((s) => s.upstreamMs));
  const pure = health?.linkMs != null && Number.isFinite(health.linkMs) ? Math.max(0, health.linkMs) : null;
  const linkMs = door.length ? (pure ?? Math.min(...door.map((s) => s.upstreamMs))) : pure;
  const workMs = upstream !== null && linkMs !== null ? Math.max(0, upstream - linkMs) : null;
  const retried = door.filter((s) => (s.tries ?? 1) > 1).length;
  return { count: basis.length, viaDoor: door.length, ttfbMs, yourMs, linkMs, workMs, retriedPct: door.length ? Math.round((100 * retried) / door.length) : 0 };
}

/** The word for the machine in sentences: the laptop, the Oracle server, or just "the server". */
function machine(kind: ServerKind | null): string {
  return kind === 'laptop' ? 'laptop' : 'server';
}

function barsFor(level: ConnLevel, ttfbMs: number | null, cause: ConnCause): 0 | 1 | 2 | 3 | 4 {
  if (cause === 'offline' || level === 'unknown') return 0;
  if (level === 'bad') return 1;
  if (level === 'slow') return 2;
  return ttfbMs !== null && ttfbMs <= 400 ? 4 : 3;
}

/** The first reading that is bad enough to colour the pill even while pages still load fine, or null. */
function severeReading(health: HealthSnapshot | null, kind: ServerKind | null): { cause: ConnCause; message: string } | null {
  if (!health) return null;
  const m = machine(kind);
  if (kind === 'laptop' && health.wifi?.signalPct != null && health.wifi.signalPct < WIFI_SEVERE) {
    return { cause: 'wifi', message: `Laptop Wi-Fi is weak (signal ${Math.round(health.wifi.signalPct)}%)` };
  }
  if (health.cpuPct != null && health.cpuPct >= CPU_SEVERE) return { cause: 'busy', message: `The ${m} is busy (CPU ${Math.round(health.cpuPct)}%)` };
  if (health.eventLoop && health.eventLoop.p99Ms >= LIMITS.loop[1]) return { cause: 'busy', message: `The ${m} is busy (the app lags by ${Math.round(health.eventLoop.p99Ms)} ms)` };
  if (health.dbMs != null && health.dbMs >= DB_SEVERE_MS) return { cause: 'database', message: `The ${m}'s database is slow (${Math.round(health.dbMs)} ms)` };
  return null;
}

/** Turns the recent requests and the server's health into one verdict with the dominant cause in plain words. */
export function judge(input: { samples: RequestSample[]; health: HealthSnapshot | null; kind: ServerKind | null; offline: boolean; now?: number }): Verdict {
  const { samples, health, kind, offline } = input;
  const summary = summarize(samples, health, input.now);
  const done = (level: ConnLevel, cause: ConnCause, message: string, detail: string | null = null): Verdict => ({ level, cause, message, detail, summary, bars: barsFor(level, summary.ttfbMs, cause) });
  const m = machine(kind);

  if (offline) return done('bad', 'offline', 'The server is not reachable right now', 'The last check did not get an answer. It tries again every minute.');
  if (summary.ttfbMs === null || summary.count < MIN_SAMPLES) {
    const severe = severeReading(health, kind);
    return severe ? done('slow', severe.cause, severe.message) : done('unknown', 'none', 'Measuring…');
  }

  const level: ConnLevel = summary.ttfbMs >= LIMITS.ttfb[1] ? 'bad' : summary.ttfbMs >= LIMITS.ttfb[0] ? 'slow' : 'good';
  if (level === 'good') {
    const severe = severeReading(health, kind);
    return severe ? done('slow', severe.cause, severe.message, 'Pages still load quickly, but this is likely to slow them down.') : done('good', 'none', 'All fine');
  }

  // Slow or bad: blame the part that is furthest over what is normal for it.
  const parts: { cause: 'yours' | 'link' | 'work'; ms: number; ratio: number }[] = [];
  if (summary.yourMs !== null) parts.push({ cause: 'yours', ms: summary.yourMs, ratio: summary.yourMs / LIMITS.yours[0] });
  if (summary.linkMs !== null) parts.push({ cause: 'link', ms: summary.linkMs, ratio: summary.linkMs / LIMITS.link[0] });
  if (summary.workMs !== null) parts.push({ cause: 'work', ms: summary.workMs, ratio: summary.workMs / LIMITS.work[0] });
  parts.sort((a, b) => b.ratio - a.ratio);
  const top = parts[0];

  if (!top) {
    return done(level, 'unknown', 'Responses are slow, and the cause cannot be told', 'No server timing came with these requests, so the delay cannot be split between your connection and the server.');
  }
  if (top.ratio < 0.7) return done(level, 'unknown', 'Responses are a little slow, with no single cause', `Your connection ${formatMs(summary.yourMs ?? 0)}, cloud to ${m} ${formatMs(summary.linkMs ?? 0)}, ${m} work ${formatMs(summary.workMs ?? 0)}.`);

  if (top.cause === 'yours') return done(level, 'yours', 'Your connection to the server is slow', `Your browser waits ${formatMs(top.ms)} just to reach the cloud.`);

  if (top.cause === 'link') {
    const wifi = kind === 'laptop' ? health?.wifi : null;
    if (wifi?.signalPct != null && wifi.signalPct < WIFI_WEAK) {
      const speed = wifi.txMbps != null ? `Upload link speed ${Math.round(wifi.txMbps)} Mbps. ` : '';
      return done(level, 'wifi', `Laptop Wi-Fi is weak (signal ${Math.round(wifi.signalPct)}%)`, `${speed}The cloud to laptop trip takes ${formatMs(top.ms)}.`);
    }
    const retry = summary.retriedPct >= RETRY_NOTE_PCT ? ` ${summary.retriedPct}% of requests had to be retried.` : '';
    return done(level, 'link', `The link between the cloud and the ${m} is slow`, `The trip takes ${formatMs(top.ms)}.${retry}`);
  }

  // The server's own work is the biggest part.
  if (health?.cpuPct != null && health.cpuPct >= CPU_BUSY) return done(level, 'busy', `The ${m} is busy (CPU ${Math.round(health.cpuPct)}%)`, `It spends ${formatMs(top.ms)} building a typical answer.`);
  if (health?.eventLoop && health.eventLoop.p99Ms >= LOOP_BUSY_P99) return done(level, 'busy', `The ${m} is busy (the app lags by ${Math.round(health.eventLoop.p99Ms)} ms)`, `It spends ${formatMs(top.ms)} building a typical answer.`);
  if (health?.dbMs != null && health.dbMs >= DB_SLOW_MS) return done(level, 'database', `The ${m}'s database is slow (${Math.round(health.dbMs)} ms)`, `It spends ${formatMs(top.ms)} building a typical answer.`);
  return done(level, 'server', `The ${m} is slow to build pages`, `It spends ${formatMs(top.ms)} on a typical answer; its CPU and database look normal.`);
}
