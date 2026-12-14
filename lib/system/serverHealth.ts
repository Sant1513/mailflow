/**
 * Shapes shared by the server (app/api/server-info), the browser (components/nav/ConnectionPill) and the verdict
 * (lib/system/connectionVerdict.ts). Types and tiny pure helpers only, so it is safe to import from the browser.
 */
import type { ServerIdentity } from '@/lib/system/serverIdentity';

/** What the supervisor measured about the Wi-Fi link of the machine, numbers only (never the network's name). */
export interface WifiReading {
  signalPct: number | null;
  txMbps: number | null;
  rxMbps: number | null;
}

/**
 * How healthy the machine serving MailFlow is, as it answers /api/server-info. Only sent when the app runs on the
 * laptop or the Oracle server (the cloud has nothing worth reporting). Every field can be null: the app works
 * without the supervisor's reading (dev, tests), and a number that could not be measured is left out, never guessed.
 */
export interface ServerHealth {
  /** The route's own time, from the request reaching the handler to just before it answers (session check and database ping included). */
  handledMs: number;
  /** Delay of the app's event loop over the last minute or so (how long work waits because the app is busy); null until measured. */
  eventLoop: { meanMs: number; p99Ms: number; maxMs: number } | null;
  /** A `select 1` on the app's database, in ms; null when it was not measured (failed or took over 1.5 s). */
  dbMs: number | null;
  /** True when the database ping failed or timed out (dbMs is then null). */
  dbTimedOut: boolean;
  /** CPU use of the machine over the supervisor's last interval, 0-100. */
  cpuPct: number | null;
  freeMemMb: number | null;
  totalMemMb: number | null;
  /** Wi-Fi link of the machine (Windows laptop on Wi-Fi only). */
  wifi: WifiReading | null;
  /** How old the supervisor's reading is, in seconds (null when there is none). */
  hostAgeSec: number | null;
}

export interface ServerInfoAnswer extends ServerIdentity {
  health?: ServerHealth;
}

/**
 * The file the supervisor (laptop-server/netstats.mjs) writes and the app reads. `at` is milliseconds since 1970.
 * Everything but `at` is optional: a machine without Wi-Fi simply has no `wifi`.
 */
export interface HostStatsFile {
  at: number;
  cpuPct?: number | null;
  freeMemMb?: number | null;
  totalMemMb?: number | null;
  wifi?: WifiReading | null;
}

const num = (v: unknown, min: number, max: number): number | null => (typeof v === 'number' && Number.isFinite(v) && v >= min && v <= max ? v : null);

/** Reads the supervisor's file content defensively: anything that is not a plain number in range is dropped. */
export function parseHostStats(raw: string): HostStatsFile | null {
  let o: unknown;
  try {
    o = JSON.parse(raw);
  } catch {
    return null;
  }
  if (!o || typeof o !== 'object') return null;
  const r = o as Record<string, unknown>;
  const at = num(r.at, 1, 9e15);
  if (at === null) return null;
  const w = r.wifi && typeof r.wifi === 'object' ? (r.wifi as Record<string, unknown>) : null;
  const wifi: WifiReading | null = w
    ? { signalPct: num(w.signalPct, 0, 100), txMbps: num(w.txMbps, 0, 100_000), rxMbps: num(w.rxMbps, 0, 100_000) }
    : null;
  return {
    at,
    cpuPct: num(r.cpuPct, 0, 100),
    freeMemMb: num(r.freeMemMb, 0, 10_000_000),
    totalMemMb: num(r.totalMemMb, 0, 10_000_000),
    wifi: wifi && (wifi.signalPct !== null || wifi.txMbps !== null || wifi.rxMbps !== null) ? wifi : null,
  };
}
