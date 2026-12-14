import { describe, expect, it } from 'vitest';
import { RING_SIZE, linkFromPair, pushSamples, sampleFromEntry, type TimingEntryLike } from '@/components/nav/requestSamples';
import type { RequestSample } from '@/lib/system/connectionVerdict';

const ORIGIN = 'https://mailflowbymasai.vercel.app';
const entry = (over: Partial<TimingEntryLike> = {}): TimingEntryLike => ({
  name: `${ORIGIN}/dashboard`,
  entryType: 'resource',
  startTime: 1000,
  requestStart: 1020,
  responseStart: 1420,
  responseEnd: 1500,
  transferSize: 5000,
  serverTiming: [
    { name: 'laptop', duration: 310, description: '' },
    { name: 'tries', duration: 0, description: '1' },
  ],
  ...over,
});

describe('sampleFromEntry', () => {
  it('turns a forwarded request into a sample: time to first byte, total, the cloud\'s wait for the server, and the tries', () => {
    expect(sampleFromEntry(entry(), ORIGIN, 777)).toEqual({ at: 777, startMs: 1000, path: '/dashboard', totalMs: 500, ttfbMs: 400, upstreamMs: 310, tries: 1 });
  });

  it('keeps only the path, never the query string', () => {
    const s = sampleFromEntry(entry({ name: `${ORIGIN}/inbox?thread=abc&token=secret` }), ORIGIN, 1);
    expect(s!.path).toBe('/inbox');
    expect(JSON.stringify(s)).not.toMatch(/secret|thread/);
  });

  it('works for a page load (navigation) too, and reads a request that was retried', () => {
    const s = sampleFromEntry(entry({ entryType: 'navigation', serverTiming: [{ name: 'server', duration: 900, description: '' }, { name: 'tries', duration: 0, description: '2' }] }), ORIGIN, 1);
    expect(s).toMatchObject({ upstreamMs: 900, tries: 2 });
  });

  it('has no server part when the request did not come through the front door (cloud, dev)', () => {
    const s = sampleFromEntry(entry({ serverTiming: [] }), ORIGIN, 1);
    expect(s).toMatchObject({ ttfbMs: 400, upstreamMs: null, tries: null });
    expect(sampleFromEntry(entry({ serverTiming: undefined }), ORIGIN, 1)!.upstreamMs).toBeNull();
  });

  it('ignores another site\'s requests, cache hits, and entries that never got an answer', () => {
    expect(sampleFromEntry(entry({ name: 'https://fonts.example.com/a.woff2' }), ORIGIN, 1)).toBeNull();
    expect(sampleFromEntry(entry({ transferSize: 0 }), ORIGIN, 1)).toBeNull(); // answered from the browser's cache: no trip
    expect(sampleFromEntry(entry({ responseStart: 0 }), ORIGIN, 1)).toBeNull();
    expect(sampleFromEntry(entry({ requestStart: 0 }), ORIGIN, 1)).toBeNull();
    expect(sampleFromEntry(entry({ responseStart: 900, requestStart: 1000 }), ORIGIN, 1)).toBeNull(); // backwards
    expect(sampleFromEntry(entry({ entryType: 'paint' }), ORIGIN, 1)).toBeNull();
    expect(sampleFromEntry(entry({ name: 'not a url' }), ORIGIN, 1)).toBeNull();
  });

  it('keeps an entry from an old browser that does not say the transfer size', () => {
    expect(sampleFromEntry(entry({ transferSize: undefined }), ORIGIN, 1)).not.toBeNull();
  });

  it('ignores odd Server-Timing values instead of trusting them', () => {
    const s = sampleFromEntry(entry({ serverTiming: [{ name: 'laptop', duration: NaN, description: '' }, { name: 'tries', duration: 0, description: 'many' }] }), ORIGIN, 1);
    expect(s).toMatchObject({ upstreamMs: null, tries: null });
  });
});

describe('linkFromPair (the cloud-to-server round trip of the server-info request)', () => {
  const info = (over: Partial<RequestSample> = {}): RequestSample => ({ at: 1, startMs: 5000, path: '/api/server-info', totalMs: 400, ttfbMs: 380, upstreamMs: 300, tries: 1, ...over });

  it('is the server part minus the route\'s own time', () => {
    expect(linkFromPair({ t0: 4990, handledMs: 45 }, info())).toBe(255);
  });
  it('never goes below zero', () => {
    expect(linkFromPair({ t0: 4990, handledMs: 900 }, info())).toBe(0);
  });
  it('is null when the request carried no server timing (not behind the front door)', () => {
    expect(linkFromPair({ t0: 4990, handledMs: 45 }, info({ upstreamMs: null }))).toBeNull();
  });
  it('waits (undefined) until both the answer and the sample are here, whichever comes first', () => {
    expect(linkFromPair(null, info())).toBeUndefined();
    expect(linkFromPair({ t0: 4990, handledMs: 45 }, null)).toBeUndefined();
  });
  it('does not pair an answer with the sample of an earlier poll', () => {
    expect(linkFromPair({ t0: 65_000, handledMs: 45 }, info({ startMs: 5000 }))).toBeUndefined();
    expect(linkFromPair({ t0: 5000, handledMs: 45 }, info({ startMs: 5001 }))).toBe(255); // started right after t0
  });
});

describe('the ring of recent requests', () => {
  const sample = (n: number): RequestSample => ({ at: n, startMs: n, path: '/x', totalMs: 1, ttfbMs: 1, upstreamMs: null, tries: null });

  it('keeps the last 30, oldest out', () => {
    let ring: RequestSample[] = [];
    for (let i = 0; i < 45; i++) ring = pushSamples(ring, [sample(i)]);
    expect(RING_SIZE).toBe(30);
    expect(ring).toHaveLength(30);
    expect(ring[0]!.at).toBe(15);
    expect(ring.at(-1)!.at).toBe(44);
  });

  it('takes a whole batch at once and returns the same array when there is nothing to add', () => {
    const ring = pushSamples([], Array.from({ length: 50 }, (_, i) => sample(i)));
    expect(ring).toHaveLength(30);
    expect(ring[0]!.at).toBe(20);
    expect(pushSamples(ring, [])).toBe(ring);
  });
});
