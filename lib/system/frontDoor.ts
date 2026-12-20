/**
 * Choosing which MailFlow server the Vercel front door forwards to, when two are configured
 * (MAILFLOW_UPSTREAMS="laptop=https://…,server=https://…"). Pure functions, no I/O, safe for the edge runtime.
 *
 * Each server answers /api/ping with {ok, node, role, epoch}; role is 'active' (running MailFlow), 'standby',
 * 'claiming' (about to take over) or 'switching' (handing MailFlow over). The door forwards to the server that
 * answers active; if two do, the higher epoch (the later takeover) wins. Nobody active means "paused" for the
 * team, never a guess. Docs: docs/failover-sync-spec.md, "Phase 2".
 */
export type UpstreamState = 'active' | 'standby' | 'claiming' | 'switching' | 'down';

export interface Upstream {
  label: string;
  /** The address to use first. */
  url: string;
  /**
   * Other addresses of the SAME server, tried when `url` does not answer ("laptop=https://fast|https://funnel"). The fast one
   * (a reverse proxy in Mumbai on the Oracle server) saves about 1.3 s per new connection compared with the Tailscale Funnel's
   * public address (in Paris); the Funnel stays as the way round it, so the proxy is never the only road to a server.
   */
  alt?: string[];
}

export interface Probe extends Upstream {
  state: UpstreamState;
  epoch: number;
}

function cleanUrl(raw: string): string | null {
  const url = raw.trim().replace(/\/+$/, '');
  return /^https?:\/\//.test(url) ? url : null;
}

/** "laptop=https://a.example,server=https://b.example|https://b2.example" → [{label:'laptop',url:'https://a.example'}, {label:'server',url:'https://b.example',alt:['https://b2.example']}] (bad entries dropped). */
export function parseUpstreams(raw: string | undefined | null): Upstream[] {
  const out: Upstream[] = [];
  for (const part of String(raw ?? '').split(',')) {
    const i = part.indexOf('=');
    if (i < 1) continue;
    const label = part.slice(0, i).trim();
    const urls: string[] = [];
    for (const piece of part.slice(i + 1).split('|')) {
      const url = cleanUrl(piece);
      if (url && !urls.includes(url)) urls.push(url);
    }
    const [url, ...alt] = urls;
    if (url && /^[a-z][a-z0-9_-]{0,15}$/.test(label) && !out.some((u) => u.label === label)) out.push(alt.length ? { label, url, alt } : { label, url });
  }
  return out;
}

/** Every address of a server, first choice first. */
export function addressesOf(u: Upstream): string[] {
  return [u.url, ...(u.alt ?? [])];
}

/** What one /api/ping answer means. A server that is up but too old to say its role counts as active if it is the app, standby if it says so. */
export function interpretPing(status: number, body: unknown): { state: UpstreamState; epoch: number } {
  if (status !== 200 || !body || typeof body !== 'object') return { state: 'down', epoch: 0 };
  const b = body as Record<string, unknown>;
  const epoch = Number.isFinite(Number(b.epoch)) ? Number(b.epoch) : 0;
  const role = typeof b.role === 'string' ? b.role : b.standby === true ? 'standby' : 'active';
  return { state: (['active', 'standby', 'claiming', 'switching'] as const).find((r) => r === role) ?? 'down', epoch };
}

/** The server to forward to: the active one with the highest epoch; ties go to the first one configured. */
export function chooseUpstream(probes: Probe[]): Probe | null {
  let best: Probe | null = null;
  for (const p of probes) {
    if (p.state !== 'active') continue;
    if (!best || p.epoch > best.epoch) best = p;
  }
  return best;
}

/** "laptop:active:2,server:standby:2" for the x-mailflow-upstreams header (what the servers read to see the whole picture). */
export function upstreamsHeader(probes: Probe[]): string {
  return probes.map((p) => `${p.label}:${p.state}:${p.epoch}`).join(',');
}

export function parseUpstreamsHeader(value: string | null | undefined): Record<string, { state: UpstreamState; epoch: number }> | null {
  if (!value) return null;
  const out: Record<string, { state: UpstreamState; epoch: number }> = {};
  for (const part of value.split(',')) {
    const [label, state, epoch] = part.split(':');
    if (!label || !state || !['active', 'standby', 'claiming', 'switching', 'down'].includes(state)) continue;
    out[label] = { state: state as UpstreamState, epoch: Number(epoch) || 0 };
  }
  return Object.keys(out).length ? out : null;
}

/** True while some server is handing MailFlow over and none is active: people see "switching servers", not "paused". */
export function isSwitching(probes: Probe[]): boolean {
  return !chooseUpstream(probes) && probes.some((p) => p.state === 'switching');
}

/**
 * The Server-Timing header the front door puts on every read it forwards, so the browser can tell how long the cloud
 * waited for the server: `laptop;dur=412, tries;desc="1"`. `dur` runs from the first try until the server's first byte
 * (failed tries and the pauses between them included), `tries` is how many it took. The entry is named after the server
 * that answered (the label in MAILFLOW_UPSTREAMS, "laptop" when pinned to the laptop). The page's connection pill reads
 * it (components/nav/requestSamples.ts); it costs no extra request.
 */
export function upstreamTiming(label: string, ms: number, tries: number): string {
  const name = /^[a-z][a-z0-9_-]{0,15}$/.test(label) ? label : 'laptop';
  return `${name};dur=${Math.max(0, Math.round(ms))}, tries;desc="${Math.max(1, Math.floor(tries))}"`;
}
