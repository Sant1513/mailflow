import { NextResponse, type NextFetchEvent, type NextRequest } from 'next/server';
import { offlineFallback } from '@/lib/system/offlineFallback';
import { addressesOf, chooseUpstream, interpretPing, isSwitching, parseUpstreams, upstreamTiming, upstreamsHeader, type Probe, type Upstream } from '@/lib/system/frontDoor';

/**
 * Front door for the server switch (lib/system/serverState.ts). MailFlow runs on the cloud
 * (this Vercel deployment + Supabase) unless the switch says "laptop", in which case every
 * request — pages, API calls, unsubscribe and tracking links in sent emails — is forwarded to
 * the laptop server's public address. During a handover everyone sees a short "switching
 * servers" page, so nothing is written to either database while it is being copied.
 *
 * The switch is read from /api/system/state (answered by this deployment, never forwarded)
 * and remembered for 10 seconds per edge instance.
 */
const STATE_PATH = '/api/system/state';
const ATTEMPTS = 3;

type EdgeState = { activeServer: 'cloud' | 'laptop'; switching: 'cloud' | 'laptop' | null; laptopUrl: string | null };
const CLOUD: EdgeState = { activeServer: 'cloud', switching: null, laptopUrl: null };
let cached: { at: number; state: EdgeState } | null = null;

/**
 * MAILFLOW_LAPTOP_URL pins MailFlow to the laptop for good: the switch is not read at all (so a
 * paused or over-quota Supabase can't take the front door down) and there is no automatic move
 * to the cloud. If the laptop is off, MailFlow is simply paused until it is back. Unset it (and
 * redeploy) to go back to the normal switch.
 */
function pinnedLaptop(): string | null {
  const url = process.env.MAILFLOW_LAPTOP_URL?.trim();
  return url && /^https?:\/\//.test(url) ? url : null;
}

/**
 * MAILFLOW_UPSTREAMS="laptop=https://…,server=https://…" is the two-server mode (automatic take-over, see
 * docs/failover-sync-spec.md "Phase 2"): each server's /api/ping says whether it is the one running MailFlow, and
 * everything is forwarded to that one. Probed in parallel, remembered 15 s per edge instance; a /api/ping that carries
 * ?watchdog= forces a fresh look (at most once per 5 s). Takes the place of MAILFLOW_LAPTOP_URL when set.
 */
const PROBE_TTL_MS = 15_000;
/**
 * A page or data READ may be answered from a look that is older than PROBE_TTL_MS but younger than this, while a fresh look
 * is taken in the background. Looking is slow (each look is a new connection to each server's public address, 1.5 s or
 * more), and a person who clicks every 20 seconds used to wait for it on almost every click. Writes, pings and a picture
 * that says "nobody is active" always wait for a fresh look; if the old picture points at a server that no longer answers,
 * the door looks again at once and tries the server that is active now.
 */
const PROBE_STALE_MS = 120_000;
let probeCache: { at: number; key: string; probes: Probe[] } | null = null;
let probing: Promise<Probe[]> | null = null;

function upstreamList(): Upstream[] {
  return parseUpstreams(process.env.MAILFLOW_UPSTREAMS);
}

/**
 * A server can have more than one address (lib/system/frontDoor.ts, "laptop=https://fast|https://funnel"). An address that
 * has not answered lately is tried last for a minute, so a dead fast road costs one slow look and not one per look.
 */
const BAD_FOR_MS = 60_000;
const badUntil = new Map<string, number>();

function addressesInOrder(u: Upstream): string[] {
  const now = Date.now();
  const all = addressesOf(u);
  return [...all.filter((a) => (badUntil.get(a) ?? 0) <= now), ...all.filter((a) => (badUntil.get(a) ?? 0) > now)];
}

async function pingAddress(url: string, tries: number): Promise<{ state: Probe['state']; epoch: number }> {
  for (let attempt = 1; attempt <= tries; attempt++) {
    try {
      const res = await fetch(`${url}/api/ping`, { cache: 'no-store', signal: AbortSignal.timeout(3500), headers: { 'accept-encoding': 'identity' } });
      // 502/504 come from the tunnel, not the server: nobody answered. One more try, a clean answer needs none.
      if ((res.status === 502 || res.status === 504) && attempt < tries) continue;
      const body = await res.json().catch(() => null);
      return interpretPing(res.status, body);
    } catch {
      /* try again once, then call it down */
    }
  }
  return { state: 'down', epoch: 0 };
}

/** Looks at one server through its addresses in turn; the picture names the address that answered, which is the one to forward to. */
async function probeOne(u: Upstream): Promise<Probe> {
  const addresses = addressesInOrder(u);
  for (let i = 0; i < addresses.length; i++) {
    const address = addresses[i]!;
    const answer = await pingAddress(address, i === addresses.length - 1 ? 2 : 1);
    if (answer.state !== 'down') {
      badUntil.delete(address);
      return { label: u.label, url: address, ...(addresses.length > 1 ? { alt: addresses.filter((a) => a !== address) } : {}), ...answer };
    }
    badUntil.set(address, Date.now() + BAD_FOR_MS);
  }
  return { ...u, state: 'down', epoch: 0 };
}

/**
 * Forwards a read to a server through its addresses in turn. With one address it is the usual number of tries; with more, an
 * address that is not the last gets one try (a refused or failed connection answers at once) and the last gets two, so the
 * whole thing stays within Vercel's 25 s.
 */
async function forwardToServer(req: NextRequest, p: Upstream, attempts: number): Promise<Response | null> {
  const addresses = addressesInOrder(p);
  for (let i = 0; i < addresses.length; i++) {
    const address = addresses[i]!;
    const tries = addresses.length === 1 ? attempts : i === addresses.length - 1 ? Math.min(attempts, 2) : 1;
    const res = await forwardRead(req, address, p.label, tries, addresses);
    if (res) {
      badUntil.delete(address);
      return res;
    }
    if (addresses.length > 1) badUntil.set(address, Date.now() + BAD_FOR_MS);
  }
  return null;
}

function refreshProbes(list: Upstream[], key: string): Promise<Probe[]> {
  if (probing) return probing;
  probing = Promise.all(list.map(probeOne))
    .then((probes) => {
      probeCache = { at: Date.now(), key, probes };
      return probes;
    })
    .finally(() => {
      probing = null;
    });
  return probing;
}

type Picture = { probes: Probe[]; stale: boolean };

/** What the servers look like now. `stale` means the picture is older than the TTL and a fresh look is running in the background. */
async function probeUpstreams(list: Upstream[], force: boolean, opts: { allowStale?: boolean; waitUntil?: (p: Promise<unknown>) => void } = {}): Promise<Picture> {
  const key = list.map((u) => `${u.label}=${addressesOf(u).join('|')}`).join(',');
  const cache = probeCache && probeCache.key === key ? probeCache : null;
  const age = cache ? Date.now() - cache.at : Infinity;
  if (cache && age < (force ? 5_000 : PROBE_TTL_MS)) return { probes: cache.probes, stale: false };
  if (cache && !force && opts.allowStale && age < PROBE_STALE_MS) {
    const look = refreshProbes(list, key);
    opts.waitUntil?.(look.catch(() => undefined)); // keeps the edge instance alive until the look is done
    return { probes: cache.probes, stale: true };
  }
  return { probes: await refreshProbes(list, key), stale: false };
}

function withHeaders(res: Response, extra: Record<string, string>): Response {
  try {
    for (const [k, v] of Object.entries(extra)) res.headers.set(k, v);
    return res;
  } catch {
    const headers = new Headers(res.headers);
    for (const [k, v] of Object.entries(extra)) headers.set(k, v);
    return new Response(res.body, { status: res.status, statusText: res.statusText, headers });
  }
}

async function twoServerDoor(req: NextRequest, list: Upstream[], event?: NextFetchEvent): Promise<Response> {
  const { pathname } = req.nextUrl;
  const isRead = req.method === 'GET' || req.method === 'HEAD';
  const isPing = pathname === '/api/ping' && isRead;
  const waitUntil = event ? (p: Promise<unknown>) => event.waitUntil(p) : undefined;
  let { probes, stale } = await probeUpstreams(list, isPing && req.nextUrl.searchParams.has('watchdog'), { allowStale: isRead && !isPing && !pathname.startsWith('/api/cron/'), waitUntil });
  // An old picture is only good for sending a read to a server it says is active: with nobody active, wait for the fresh look.
  if (stale && !chooseUpstream(probes)) {
    ({ probes, stale } = await probeUpstreams(list, true));
  }
  // The servers read this to see what Vercel sees of each of them (the picture they decide a take-over from).
  const seen: Record<string, string> = isPing ? { 'x-mailflow-upstreams': upstreamsHeader(probes) } : {};
  const chosen = chooseUpstream(probes);

  if (!chosen) {
    if (isPing) return withHeaders(NextResponse.json({ ok: false, paused: true }, { status: 503, headers: { 'cache-control': 'no-store' } }), { ...seen, 'x-mailflow-paused': '1' });
    if (isSwitching(probes)) {
      return unavailable(req, 'MailFlow is switching servers', ['MailFlow is moving to the other server. This takes a minute or two, and nothing is lost: your work and sign-in carry over.', 'This page reloads by itself.']);
    }
    const fallback = await offlineFallback(req);
    if (fallback) return fallback;
    return unavailable(req, 'MailFlow is paused for now', [
      'No MailFlow server is answering right now. Nothing is lost: everything is kept, and emails that were waiting will go out as soon as a server is back.',
      'If the main server stays off, the backup server takes over by itself after about 5 minutes. This page reloads by itself.',
    ]);
  }

  // The laptop and the server each run their own schedule; Vercel's and GitHub's triggers would run every job twice.
  if (pathname.startsWith('/api/cron/')) return NextResponse.json({ skipped: 'MailFlow runs on its own server, which has its own schedule.' });
  // Writes are forwarded once: retrying them could repeat an action.
  if (req.method !== 'GET' && req.method !== 'HEAD') return NextResponse.rewrite(new URL(pathname + req.nextUrl.search, chosen.url));
  // With an old picture one try is enough: if that server is gone, look again right away instead of waiting out three tries.
  let res = await forwardToServer(req, chosen, stale ? 1 : ATTEMPTS);
  if (!res && stale) {
    probeCache = null;
    const again = chooseUpstream((await probeUpstreams(list, true)).probes);
    if (again && again.label !== chosen.label) res = await forwardToServer(req, again, ATTEMPTS);
  }
  if (res) return isPing ? withHeaders(res, seen) : res;
  probeCache = null; // the chosen server stopped answering: look again at the next request
  if (isPing) return withHeaders(NextResponse.json({ ok: false, paused: true }, { status: 503, headers: { 'cache-control': 'no-store' } }), { ...seen, 'x-mailflow-paused': '1' });
  const fallback = await offlineFallback(req);
  if (fallback) return fallback;
  return unavailable(req, 'MailFlow is paused for now', [
    'The MailFlow server is not reachable right now. Nothing is lost: everything is kept, and emails that were waiting will go out as soon as it is back.',
    'If it stays off, the backup server takes over by itself after about 5 minutes. This page reloads by itself.',
  ]);
}

async function serverState(req: NextRequest): Promise<EdgeState> {
  const pinned = pinnedLaptop();
  if (pinned) return { activeServer: 'laptop', switching: null, laptopUrl: pinned };
  if (cached && Date.now() - cached.at < 10_000) return cached.state;
  try {
    const res = await fetch(new URL(STATE_PATH, req.nextUrl.origin), {
      headers: { 'x-mailflow-internal': process.env.CRON_SECRET ?? '' },
      cache: 'no-store',
      signal: AbortSignal.timeout(4000),
    });
    if (res.ok) {
      cached = { at: Date.now(), state: (await res.json()) as EdgeState };
      return cached.state;
    }
  } catch {}
  // Can't read the switch: keep the last known answer. With none, the cloud — which can only
  // write anything if its own database (where the switch lives) is reachable.
  return cached?.state ?? CLOUD;
}

function page(title: string, lines: string[], status: number) {
  const html = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<meta http-equiv="refresh" content="30"><title>${title}</title>
<style>body{margin:0;font-family:system-ui,-apple-system,Segoe UI,Arial,sans-serif;background:#f6f7f9;color:#1f2937;display:grid;place-items:center;min-height:100vh;padding:16px;box-sizing:border-box}
main{max-width:440px;background:#fff;border:1px solid #e5e7eb;border-radius:12px;padding:28px}h1{font-size:20px;margin:0 0 8px}p{margin:8px 0;line-height:1.5;color:#4b5563}
@media (prefers-color-scheme:dark){body{background:#111827;color:#f3f4f6}main{background:#1f2937;border-color:#374151}p{color:#d1d5db}}</style></head>
<body><main><h1>${title}</h1>${lines.map((l) => `<p>${l}</p>`).join('')}</main></body></html>`;
  return new NextResponse(html, { status, headers: { 'content-type': 'text/html; charset=utf-8', 'retry-after': '30', 'cache-control': 'no-store' } });
}

function unavailable(req: NextRequest, title: string, lines: string[]) {
  const isPageVisit = req.method === 'GET' && (req.headers.get('accept') ?? '').includes('text/html');
  return isPageVisit
    ? page(title, lines, 503)
    : new NextResponse(title, { status: 503, headers: { 'retry-after': '30', 'cache-control': 'no-store' } });
}

/**
 * Forwards a read to the laptop, retrying when the connection fails. Null if every try failed. The reply carries
 * `Server-Timing: <label>;dur=<ms>, tries;desc="<n>"` (the wait for the server's first byte over all tries, and how many
 * it took; lib/system/frontDoor.ts upstreamTiming), which the top bar's connection pill uses to tell a slow link between
 * the cloud and the laptop from a slow connection of the person's own. `label` names the server (the two-server door
 * passes the label it was configured with).
 */
async function forwardRead(req: NextRequest, upstream: string, label: string = 'laptop', attempts: number = ATTEMPTS, aliases: string[] = [upstream]): Promise<Response | null> {
  const publicOrigin = req.nextUrl.origin;
  const headers = new Headers(req.headers);
  headers.delete('host');
  headers.set('x-forwarded-host', req.nextUrl.host);
  headers.set('x-forwarded-proto', 'https');
  headers.set('accept-encoding', 'identity'); // Vercel compresses the reply to the browser itself
  // Next removed the RSC header from what a middleware sees (see restoreRouterHeader): Next-Url, which stays, marks an in-page navigation.
  if (req.headers.has('next-url')) headers.set('rsc', '1');

  // Vercel stops middleware at 25 s. Each try gets 7 s to *start* answering (the timer is
  // cleared once headers arrive, so a large download is never cut off), and no new try
  // starts after 18 s.
  const started = Date.now();
  for (let attempt = 1; attempt <= attempts && Date.now() - started < 18_000; attempt++) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), Math.min(7_000, 22_000 - (Date.now() - started)));
    try {
      const res = await fetch(`${upstream}${req.nextUrl.pathname}${req.nextUrl.search}`, {
        method: req.method,
        headers,
        redirect: 'manual',
        cache: 'no-store',
        signal: controller.signal,
      });
      clearTimeout(timer);
      // 502/504 here come from the tunnel, not the app: the laptop side didn't answer.
      // After the last try it counts as unreachable too, so people get the "offline" page, not a bare 502.
      if (res.status === 502 || res.status === 504) {
        if (attempt < attempts) continue;
        return null;
      }
      // A server that is on standby (its supervisor answers instead of the app) is not serving MailFlow: no retry.
      if (res.headers.get('x-mailflow-standby')) {
        res.body?.cancel().catch(() => {});
        return null;
      }
      const out = new Headers(res.headers);
      out.delete('content-encoding');
      out.delete('content-length');
      out.delete('transfer-encoding');
      out.append('server-timing', upstreamTiming(label, Date.now() - started, attempt)); // headers are in: all tries so far
      // Redirects must be absolute here, and must point at the public address, not the laptop.
      const location = out.get('location');
      if (location) {
        const own = aliases.find((a) => location.startsWith(a)); // any address of this server counts as "the server itself"
        const abs = new URL(own ? location.slice(own.length) || '/' : location, publicOrigin);
        out.set('location', abs.toString());
      }
      return new Response(req.method === 'HEAD' ? null : res.body, { status: res.status, statusText: res.statusText, headers: out });
    } catch {
      clearTimeout(timer);
      if (attempt < attempts) await new Promise((r) => setTimeout(r, 300 * attempt));
    }
  }
  return null;
}

/**
 * Next.js removes its "flight" headers (RSC, Next-Router-State-Tree, Next-Router-Prefetch) from the request a middleware
 * sees, so the Vercel front door, which builds its own request to this server from those headers, could never pass the RSC
 * header on. Without it this server answered every in-page navigation (a click on a link) with a whole HTML page, the
 * browser saw "not an in-page answer" and reloaded the entire page on EVERY click (measured 2026-12-20: 40 requests and
 * 3 to 5 s per click through the public address). `Next-Url` is NOT removed and only the App Router's own fetches send it, so
 * a read that carries it is put back to what it was: an RSC request. The state tree stays missing (the server then renders
 * the whole page instead of only what changed, which the browser accepts). A request that came straight to this server
 * already had the header, which Next puts back after this runs, so nothing changes for it.
 */
function restoreRouterHeader(req: NextRequest) {
  if ((req.method === 'GET' || req.method === 'HEAD') && req.headers.has('next-url')) {
    const headers = new Headers(req.headers);
    headers.set('rsc', '1');
    return NextResponse.next({ request: { headers } });
  }
  return NextResponse.next();
}

export async function middleware(req: NextRequest, event?: NextFetchEvent) {
  const { pathname } = req.nextUrl;
  // The laptop's own copy of the app (laptop-server/start.mjs sets MAILFLOW_SERVER) is where
  // everything is forwarded to: it must never forward again, skip its own timers, or show the
  // "switching servers" page, which would also block its own health check during a handover.
  if (process.env.MAILFLOW_SERVER === 'laptop') return restoreRouterHeader(req);
  if (pathname === STATE_PATH) return NextResponse.next();

  // Two servers configured: forward to whichever one says it is running MailFlow.
  const servers = upstreamList();
  if (servers.length) return twoServerDoor(req, servers, event);

  const state = await serverState(req);

  if (state.switching) {
    return unavailable(req, 'MailFlow is switching servers', [
      `MailFlow is moving to the ${state.switching}. This takes a few minutes, and nothing is lost: your work and sign-in carry over.`,
      'This page reloads by itself.',
    ]);
  }

  if (state.activeServer !== 'laptop' || !state.laptopUrl) return NextResponse.next();

  const upstream = state.laptopUrl.replace(/\/+$/, '');
  // The laptop runs its own schedule; Vercel's and GitHub's triggers would run every job twice.
  if (pathname.startsWith('/api/cron/')) {
    return NextResponse.json({ skipped: 'MailFlow is on the laptop, which runs its own schedule.' });
  }
  // Writes are forwarded once: retrying them could repeat an action.
  if (req.method !== 'GET' && req.method !== 'HEAD') {
    return NextResponse.rewrite(new URL(pathname + req.nextUrl.search, upstream));
  }
  const res = await forwardRead(req, upstream);
  if (res) return res;
  // The laptop didn't answer. Links in emails already sent still behave (see offlineFallback.ts).
  const fallback = await offlineFallback(req);
  if (fallback) return fallback;
  return pinnedLaptop()
    ? unavailable(req, 'MailFlow is paused for now', [
        'The MailFlow server is not reachable right now. Nothing is lost: everything is kept, and emails that were waiting will go out as soon as it is back.',
        'Please try again in a little while. This page reloads by itself.',
      ])
    : unavailable(req, 'MailFlow is offline for a moment', [
        'The MailFlow server (on the laptop) is not reachable right now. Nothing is lost: emails that were waiting will go out as soon as it is back.',
        'If it stays offline, MailFlow moves to the cloud by itself after 10 minutes.',
      ]);
}

/**
 * Everything except the fixed files in public/ (logo, icons, manifest, PDF worker): they are the
 * same on the laptop and the cloud for a given commit, and the logo is fetched by every email
 * that is opened, so skipping the front door for them saves an invocation each time.
 * _next/static stays matched on purpose: the laptop and Vercel are separate builds (different
 * build ids, and the laptop can be on another commit), so while the laptop is active its pages
 * must load their own script chunks through the forward, not Vercel's.
 */
export const config = { matcher: '/((?!brand/|icons/|manifest.json|pdf.worker.min.mjs).*)' };
