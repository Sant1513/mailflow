import { describe, expect, it } from 'vitest';
import { FRESH_MS, formatMs, judge, median, rate, rateCpu, rateWifi, summarize, type HealthSnapshot, type RequestSample } from '@/lib/system/connectionVerdict';

const NOW = 1_800_000_000_000;

/** A request that took `ttfb` ms to first byte, of which the cloud waited `upstream` ms for the server (null = not forwarded). */
const req = (ttfb: number, upstream: number | null, extra: Partial<RequestSample> = {}): RequestSample => ({
  at: NOW - 1000,
  startMs: 0,
  path: '/dashboard',
  totalMs: ttfb + 50,
  ttfbMs: ttfb,
  upstreamMs: upstream,
  tries: upstream === null ? null : 1,
  ...extra,
});
const many = (n: number, ttfb: number, upstream: number | null, extra: Partial<RequestSample> = {}) => Array.from({ length: n }, () => req(ttfb, upstream, extra));

const health = (over: Partial<HealthSnapshot> = {}): HealthSnapshot => ({
  handledMs: 20,
  eventLoop: { meanMs: 3, p99Ms: 12, maxMs: 30 },
  dbMs: 6,
  dbTimedOut: false,
  cpuPct: 20,
  freeMemMb: 6000,
  totalMemMb: 16000,
  wifi: { signalPct: 88, txMbps: 300, rxMbps: 300 },
  hostAgeSec: 10,
  receivedAt: NOW - 500,
  linkMs: 250,
  ...over,
});

const verdict = (samples: RequestSample[], h: HealthSnapshot | null, kind: 'laptop' | 'oracle' | 'cloud' | 'server' | null = 'laptop', offline = false) => judge({ samples, health: h, kind, offline, now: NOW });

describe('connection verdict', () => {
  it('says all is fine when pages answer quickly', () => {
    const v = verdict(many(10, 350, 250), health());
    expect(v).toMatchObject({ level: 'good', cause: 'none', message: 'All fine', bars: 4 });
    expect(v.summary.ttfbMs).toBe(350);
  });

  it('shows three bars when it is good but not quick', () => {
    expect(verdict(many(10, 700, 500), health()).bars).toBe(3);
  });

  it('blames the laptop Wi-Fi when the cloud-to-laptop part is the slow one and the signal is weak', () => {
    // 2400 ms to first byte; 2100 of it was the cloud waiting for the laptop, and the laptop itself needs about 100.
    const v = verdict(many(10, 2400, 2100), health({ linkMs: 2000, wifi: { signalPct: 31, txMbps: 24, rxMbps: 65 } }));
    expect(v.level).toBe('bad');
    expect(v.cause).toBe('wifi');
    expect(v.message).toBe('Laptop Wi-Fi is weak (signal 31%)');
    expect(v.detail).toContain('Upload link speed 24 Mbps');
    expect(v.bars).toBe(1);
  });

  it('blames the link between the cloud and the laptop when the Wi-Fi is fine', () => {
    const v = verdict(many(10, 2400, 2100), health({ linkMs: 2000 }));
    expect(v).toMatchObject({ level: 'bad', cause: 'link', message: 'The link between the cloud and the laptop is slow' });
  });

  it('mentions retries when the door had to try again', () => {
    const samples = [...many(6, 2400, 2100, { tries: 2 }), ...many(4, 2400, 2100)];
    const v = verdict(samples, health({ linkMs: 2000 }));
    expect(v.cause).toBe('link');
    expect(v.detail).toContain('60% of requests had to be retried');
  });

  it("blames the person's own connection when the time before the cloud reaches the laptop is the long one", () => {
    // 2500 ms to first byte but the cloud only waited 400 ms for the laptop: 2100 ms is the person's own connection.
    const v = verdict(many(10, 2500, 400), health({ linkMs: 250 }));
    expect(v).toMatchObject({ level: 'bad', cause: 'yours', message: 'Your connection to the server is slow' });
    expect(v.summary.yourMs).toBe(2100);
  });

  it('says the laptop is busy, with the CPU, when its own work is the long part', () => {
    const v = verdict(many(10, 3000, 2800), health({ linkMs: 250, cpuPct: 92 }));
    expect(v).toMatchObject({ level: 'bad', cause: 'busy', message: 'The laptop is busy (CPU 92%)' });
    expect(v.summary.workMs).toBe(2550);
  });

  it('says the app lags when the CPU is fine but the event loop is stalled', () => {
    const v = verdict(many(10, 1500, 1300), health({ linkMs: 250, cpuPct: 30, eventLoop: { meanMs: 80, p99Ms: 480, maxMs: 900 } }));
    expect(v.cause).toBe('busy');
    expect(v.message).toBe('The laptop is busy (the app lags by 480 ms)');
    expect(v.level).toBe('slow');
  });

  it('blames the database when it is the slow reading behind a long laptop part', () => {
    const v = verdict(many(10, 1500, 1300), health({ linkMs: 250, dbMs: 420 }));
    expect(v).toMatchObject({ cause: 'database', message: "The laptop's database is slow (420 ms)" });
  });

  it('falls back to a plain "slow to build pages" when the laptop looks healthy but the work is long', () => {
    const v = verdict(many(10, 1800, 1600), health({ linkMs: 250 }));
    expect(v).toMatchObject({ level: 'slow', cause: 'server', message: 'The laptop is slow to build pages' });
  });

  it('uses "server" instead of "laptop" on the Oracle server', () => {
    const busy = verdict(many(10, 3000, 2800), health({ linkMs: 250, cpuPct: 95, wifi: null }), 'oracle');
    expect(busy.message).toBe('The server is busy (CPU 95%)');
    const link = verdict(many(10, 2400, 2100), health({ linkMs: 2000, wifi: null }), 'oracle');
    expect(link.message).toBe('The link between the cloud and the server is slow');
  });

  it('never talks about Wi-Fi on a server that is not the laptop', () => {
    const v = verdict(many(10, 2400, 2100), health({ linkMs: 2000, wifi: { signalPct: 10, txMbps: 5, rxMbps: 5 } }), 'oracle');
    expect(v.cause).toBe('link');
    expect(v.message).not.toMatch(/Wi-Fi/);
  });

  it('turns amber on a severe reading even while pages are still quick', () => {
    const wifi = verdict(many(10, 450, 300), health({ wifi: { signalPct: 22, txMbps: 20, rxMbps: 20 } }));
    expect(wifi).toMatchObject({ level: 'slow', cause: 'wifi', message: 'Laptop Wi-Fi is weak (signal 22%)' });
    const cpu = verdict(many(10, 450, 300), health({ cpuPct: 97 }));
    expect(cpu).toMatchObject({ level: 'slow', cause: 'busy', message: 'The laptop is busy (CPU 97%)' });
    // but an ordinary busy moment is not a warning
    expect(verdict(many(10, 450, 300), health({ cpuPct: 70 })).level).toBe('good');
    // and a weak (not severe) Wi-Fi signal alone is not either
    expect(verdict(many(10, 450, 300), health({ wifi: { signalPct: 40, txMbps: 40, rxMbps: 40 } })).level).toBe('good');
  });

  it('reports "not reachable" when the last check failed', () => {
    const v = verdict(many(10, 450, 300), health(), 'laptop', true);
    expect(v).toMatchObject({ level: 'bad', cause: 'offline', bars: 0 });
    expect(v.message).toBe('The server is not reachable right now');
  });

  it('says it is measuring until there are a few requests', () => {
    expect(verdict([], null)).toMatchObject({ level: 'unknown', cause: 'none', message: 'Measuring…', bars: 0 });
    expect(verdict(many(2, 450, 300), health()).level).toBe('unknown');
  });

  it('cannot split a slow response when no server timing came with it (cloud, dev)', () => {
    const v = verdict(many(10, 2600, null), null, 'cloud');
    expect(v).toMatchObject({ level: 'bad', cause: 'unknown' });
    expect(v.message).toMatch(/cause cannot be told/);
    expect(verdict(many(10, 300, null), null, 'cloud').level).toBe('good');
  });

  it('says there is no single cause when every part is only a little over', () => {
    // 850 ms in all: your connection 170, cloud to laptop 270, laptop work 410: each is under its own limit.
    const v = verdict(many(10, 850, 680), health({ linkMs: 270 }));
    expect(v).toMatchObject({ level: 'slow', cause: 'unknown', message: 'Responses are a little slow, with no single cause' });
  });

  it('picks the part furthest over its own limit, not simply the biggest number', () => {
    // your connection 300 ms (1.2x its limit of 250) beats laptop work 500 ms (0.8x of 600)
    const v = verdict(many(10, 850, 550), health({ linkMs: 50 }));
    expect(v.cause).toBe('yours');
  });

  it('judges forwarded requests only: files the front door serves itself must not hide a slow link', () => {
    // 10 forwarded requests that took 2400 ms, and 30 static files the door answered in 40 ms
    const v = verdict([...many(10, 2400, 2100), ...many(30, 40, null)], health({ linkMs: 2000 }));
    expect(v.summary.ttfbMs).toBe(2400);
    expect(v.summary.count).toBe(10);
    expect(v.level).toBe('bad');
    expect(v.cause).toBe('link');
  });

  it('uses every request when none of them was forwarded (cloud, dev)', () => {
    const v = verdict(many(10, 300, null), null, 'cloud');
    expect(v.summary.count).toBe(10);
    expect(v.summary.viaDoor).toBe(0);
  });

  it('ignores requests older than ten minutes', () => {
    const old = many(10, 5000, 4000, { at: NOW - FRESH_MS - 1 });
    const v = verdict([...old, ...many(5, 400, 250)], health());
    expect(v.summary.count).toBe(5);
    expect(v.level).toBe('good');
  });

  it('uses the quickest recent request as the link time when the server-info pairing is missing', () => {
    const samples = [req(600, 350), req(700, 300), req(900, 520)];
    const s = summarize(samples, health({ linkMs: null }), NOW);
    expect(s.linkMs).toBe(300);
    expect(s.workMs).toBe(50); // median upstream 350 minus 300
  });

  it('takes the median, so one odd request does not move it', () => {
    const samples = [...many(9, 450, 300), req(30_000, 29_000)];
    expect(summarize(samples, health(), NOW).ttfbMs).toBe(450);
  });
});

describe('small helpers', () => {
  it('median', () => {
    expect(median([])).toBeNull();
    expect(median([5])).toBe(5);
    expect(median([1, 9, 3])).toBe(3);
    expect(median([1, 2, 3, 10])).toBe(2.5);
  });

  it('formats milliseconds for people', () => {
    expect(formatMs(420.4)).toBe('420 ms');
    expect(formatMs(1400)).toBe('1.4 s');
    expect(formatMs(12_300)).toBe('12 s');
  });

  it('rates each part against its own limits', () => {
    expect(rate('ttfb', 799)).toBe('good');
    expect(rate('ttfb', 800)).toBe('slow');
    expect(rate('ttfb', 2000)).toBe('bad');
    expect(rateWifi(80)).toBe('good');
    expect(rateWifi(45)).toBe('slow');
    expect(rateWifi(29)).toBe('bad');
    expect(rateCpu(40)).toBe('good');
    expect(rateCpu(88)).toBe('slow');
    expect(rateCpu(95)).toBe('bad');
  });
});
