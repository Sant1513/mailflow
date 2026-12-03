/**
 * What the Vercel front door (middleware.ts) answers for links inside emails that were already
 * sent, while the laptop server is off and MailFlow is therefore paused. Runs on the edge, so it
 * uses Web Crypto, and needs no database: the signatures are the ones lib/email/tracking.ts makes
 * (HMAC-SHA256 with ENCRYPTION_KEY, first 16 hex characters).
 *
 *   click link   → straight to the real destination, but only when the link's own signature
 *                  proves the destination was in the email (never an open redirect). The click is
 *                  not counted.
 *   open pixel   → an empty 1×1 image, so the email shows no broken picture. The open is not counted.
 *
 * Anything else (the app's pages, unsubscribe and RSVP links) returns null and the caller shows
 * the "paused" page: those need the database, so they work again once the laptop is back.
 */

// 1×1 transparent GIF.
const PIXEL = Uint8Array.from(atob('R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7'), (c) => c.charCodeAt(0));

const CLICK = /^\/api\/track\/click\/([^/]+)$/;
const OPEN = /^\/api\/track\/(open|rb)\/[^/]+$/;

async function sign(data: string, key: string): Promise<string> {
  const enc = new TextEncoder();
  const k = await crypto.subtle.importKey('raw', enc.encode(key), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const mac = new Uint8Array(await crypto.subtle.sign('HMAC', k, enc.encode(data)));
  return Array.from(mac, (b) => b.toString(16).padStart(2, '0')).join('').slice(0, 16);
}

/** Same result as lib/email/tracking.ts isValidClickDestination(), on the edge. */
export async function clickLinkIsSigned(token: string, destination: string, signature: string | null, key: string): Promise<boolean> {
  if (!signature) return false;
  const dot = token.lastIndexOf('.');
  if (dot < 0) return false;
  // The token itself must be one we made, and the destination must be the one signed into the link.
  if ((await sign(token.slice(0, dot), key)) !== token.slice(dot + 1)) return false;
  return (await sign(`${token}|${destination}`, key)) === signature;
}

export async function offlineFallback(req: { method: string; nextUrl: { pathname: string; searchParams: URLSearchParams } }): Promise<Response | null> {
  if (req.method !== 'GET' && req.method !== 'HEAD') return null;
  const { pathname, searchParams } = req.nextUrl;

  if (OPEN.test(pathname)) {
    return new Response(req.method === 'HEAD' ? null : PIXEL, {
      status: 200,
      headers: { 'content-type': 'image/gif', 'cache-control': 'no-store, no-cache, must-revalidate', pragma: 'no-cache', expires: '0' },
    });
  }

  const click = CLICK.exec(pathname);
  if (click) {
    const destination = searchParams.get('u');
    const key = process.env.ENCRYPTION_KEY ?? 'dev-tracking-key-32chars-padding!!';
    try {
      const target = new URL(destination ?? '');
      if ((target.protocol === 'http:' || target.protocol === 'https:') && (await clickLinkIsSigned(decodeURIComponent(click[1]!), destination!, searchParams.get('s'), key))) {
        return new Response(null, { status: 302, headers: { location: target.toString(), 'cache-control': 'no-store' } });
      }
    } catch {
      /* not a usable link: fall through to the paused page */
    }
  }
  return null;
}
