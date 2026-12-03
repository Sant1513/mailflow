import { describe, expect, it, vi } from 'vitest';

vi.mock('@/lib/app-url', () => ({ appBaseUrl: () => 'https://mailflowbymasai.vercel.app' }));
const { encodeTrackingToken, signClickDestination, isValidClickDestination } = await import('@/lib/email/tracking');
const { offlineFallback, clickLinkIsSigned } = await import('@/lib/system/offlineFallback');

const KEY = process.env.ENCRYPTION_KEY ?? 'dev-tracking-key-32chars-padding!!';
const token = encodeTrackingToken({ campaignId: 'c1', emailJobId: 'j1', email: 'a@b.com' });
const DEST = 'https://www.masaischool.com/apply?x=1&y=2';

function req(path: string, method = 'GET') {
  const url = new URL(`https://mailflowbymasai.vercel.app${path}`);
  return { method, nextUrl: { pathname: url.pathname, searchParams: url.searchParams } };
}
const clickPath = (t: string, u: string, s: string) => `/api/track/click/${t}?${new URLSearchParams({ u, s }).toString()}`;

describe('links in sent emails while the laptop is off', () => {
  it('the edge signature check agrees with the one that made the link', async () => {
    const s = signClickDestination(token, DEST);
    expect(isValidClickDestination(token, DEST, s)).toBe(true);
    expect(await clickLinkIsSigned(token, DEST, s, KEY)).toBe(true);
    expect(await clickLinkIsSigned(token, `${DEST}&z=3`, s, KEY)).toBe(false);
    expect(await clickLinkIsSigned(token, DEST, null, KEY)).toBe(false);
    expect(await clickLinkIsSigned(token, DEST, s, 'another-key')).toBe(false);
  });

  it('a signed click link goes straight to its destination (and counts nothing)', async () => {
    const res = await offlineFallback(req(clickPath(token, DEST, signClickDestination(token, DEST))));
    expect(res?.status).toBe(302);
    expect(res?.headers.get('location')).toBe(DEST);
  });

  it('never redirects anywhere the email did not contain', async () => {
    const s = signClickDestination(token, DEST);
    expect(await offlineFallback(req(clickPath(token, 'https://evil.example/', s)))).toBeNull(); // another destination, same signature
    expect(await offlineFallback(req(clickPath(token, DEST, 'deadbeefdeadbeef')))).toBeNull(); // forged signature
    expect(await offlineFallback(req(clickPath(`${token.slice(0, -2)}xx`, DEST, s)))).toBeNull(); // forged token
    const js = 'javascript:alert(1)';
    expect(await offlineFallback(req(clickPath(token, js, signClickDestination(token, js))))).toBeNull(); // signed, but not http(s)
    expect(await offlineFallback(req(`/api/track/click/${token}`))).toBeNull(); // no destination at all
  });

  it('open pixels answer with an empty image', async () => {
    for (const p of [`/api/track/open/${token}`, '/api/track/rb/abc.def']) {
      const res = await offlineFallback(req(p));
      expect(res?.status).toBe(200);
      expect(res?.headers.get('content-type')).toBe('image/gif');
      expect((await res!.arrayBuffer()).byteLength).toBeGreaterThan(20);
    }
    expect((await offlineFallback(req(`/api/track/open/${token}`, 'HEAD')))?.status).toBe(200);
  });

  it('everything else (pages, unsubscribe, writes) is left to the paused page', async () => {
    expect(await offlineFallback(req('/dashboard'))).toBeNull();
    expect(await offlineFallback(req('/unsubscribe/abc'))).toBeNull();
    expect(await offlineFallback(req('/api/unsubscribe/abc'))).toBeNull();
    expect(await offlineFallback(req(`/api/track/open/${token}`, 'POST'))).toBeNull();
  });
});
