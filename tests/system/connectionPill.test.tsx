import { describe, expect, it } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { ConnectionButton, ConnectionDetails, ConnectionPill, formatMem } from '@/components/nav/ConnectionPill';
import { ServerBadgeView } from '@/components/nav/ServerBadge';
import { judge, type HealthSnapshot, type RequestSample } from '@/lib/system/connectionVerdict';

const NOW = Date.now();
const req = (ttfb: number, upstream: number | null): RequestSample => ({ at: NOW - 500, startMs: 0, path: '/dashboard', totalMs: ttfb + 40, ttfbMs: ttfb, upstreamMs: upstream, tries: upstream === null ? null : 1 });
const many = (n: number, ttfb: number, upstream: number | null) => Array.from({ length: n }, () => req(ttfb, upstream));
const health = (over: Partial<HealthSnapshot> = {}): HealthSnapshot => ({
  handledMs: 20,
  eventLoop: { meanMs: 3, p99Ms: 12, maxMs: 30 },
  dbMs: 6,
  dbTimedOut: false,
  cpuPct: 23,
  freeMemMb: 5300,
  totalMemMb: 16000,
  wifi: { signalPct: 78, txMbps: 243.7, rxMbps: 286.7 },
  hostAgeSec: 12,
  receivedAt: NOW,
  linkMs: 250,
  ...over,
});
const verdict = (samples: RequestSample[], h: HealthSnapshot | null, kind: 'laptop' | 'oracle' | 'cloud' = 'laptop', offline = false) => judge({ samples, health: h, kind, offline });

describe('the connection pill (the button in the top bar)', () => {
  it('shows the typical response time in green with bars, and says it for screen readers', () => {
    const html = renderToStaticMarkup(<ConnectionButton verdict={verdict(many(10, 350, 250), health())} />);
    expect(html).toContain('350 ms');
    expect(html).toContain('text-success');
    expect(html).toContain('aria-label="Connection: good, 350 ms. All fine. Press for details."');
    expect(html).toContain('aria-haspopup="dialog"');
    expect(html).toContain('aria-expanded="false"');
    // 4 bars filled, none dimmed
    expect(html.match(/opacity="1"/g)).toHaveLength(4);
    // a status line for screen readers that only changes with the level or the cause
    expect(html).toMatch(/<span role="status" class="sr-only">Connection good: All fine<\/span>/);
  });

  it('turns amber when slow and red when bad, and names the cause in its hover text', () => {
    const slow = renderToStaticMarkup(<ConnectionButton verdict={verdict(many(10, 1800, 1600), health({ linkMs: 250 }))} />);
    expect(slow).toContain('text-warning');
    expect(slow).toContain('1.8 s');
    expect(slow).toContain('title="The laptop is slow to build pages"');
    const bad = renderToStaticMarkup(<ConnectionButton verdict={verdict(many(10, 2400, 2100), health({ linkMs: 2000, wifi: { signalPct: 31, txMbps: 24, rxMbps: 65 } }))} />);
    expect(bad).toContain('text-destructive');
    expect(bad).toContain('title="Laptop Wi-Fi is weak (signal 31%)"');
    expect(bad.match(/opacity="1"/g)).toHaveLength(1);
  });

  it('says it is measuring until there are requests, and "Offline" when the server cannot be reached', () => {
    const measuring = renderToStaticMarkup(<ConnectionButton verdict={verdict([], null)} />);
    expect(measuring).toContain('…');
    expect(measuring).toContain('being measured');
    expect(measuring).not.toContain('opacity="1"');
    const off = renderToStaticMarkup(<ConnectionButton verdict={verdict(many(10, 350, 250), health(), 'laptop', true)} />);
    expect(off).toContain('Offline');
    expect(off).toContain('Connection: offline');
  });

  it('is the same height and shape as the server badge next to it', () => {
    const pill = renderToStaticMarkup(<ConnectionButton verdict={verdict(many(10, 350, 250), health())} />);
    const badge = renderToStaticMarkup(<ServerBadgeView info={{ kind: 'laptop', label: 'Laptop' }} offline={false} />);
    for (const cls of ['h-9', 'rounded-full', 'border-border-subtle', 'bg-muted', 'text-xs', 'font-medium']) {
      expect(pill).toContain(cls);
      expect(badge).toContain(cls);
    }
  });

  it('shows nothing before the first server answer, like the server badge', () => {
    expect(renderToStaticMarkup(<ConnectionPill info={null} offline={false} samples={many(5, 300, 200)} health={null} />)).toBe('');
  });

  it('renders closed to start with (no popover until it is pressed)', () => {
    const html = renderToStaticMarkup(<ConnectionPill info={{ kind: 'laptop', label: 'Laptop' }} offline={false} samples={many(5, 300, 200)} health={health()} />);
    expect(html).toContain('300 ms');
    expect(html).not.toContain('role="dialog"');
  });
});

describe('the details panel', () => {
  const panel = (kind: 'laptop' | 'oracle' | 'cloud', h: HealthSnapshot | null, samples: RequestSample[], label = kind === 'laptop' ? 'Laptop' : kind === 'oracle' ? 'Oracle server' : 'Cloud') =>
    renderToStaticMarkup(<ConnectionDetails verdict={verdict(samples, h, kind)} health={h} kind={kind} label={label} />);

  it('on the laptop lists the round trip, the parts, the database, the app lag, Wi-Fi, CPU and memory, and the verdict', () => {
    const html = panel('laptop', health(), many(12, 600, 450));
    for (const text of ['All fine', 'Round trip (typical)', 'Your connection', 'Cloud to laptop', 'Laptop work', 'Laptop database', 'App lag', 'Laptop Wi-Fi', 'Laptop CPU', 'Free memory']) {
      expect(html, text).toContain(text);
    }
    expect(html).toContain('600 ms'); // round trip
    expect(html).toContain('150 ms'); // your connection: 600 - 450
    expect(html).toContain('250 ms'); // cloud to laptop
    expect(html).toContain('200 ms'); // laptop work: 450 - 250
    expect(html).toContain('6 ms'); // database
    expect(html).toContain('78%'); // Wi-Fi signal
    expect(html).toContain('up 244 · down 287 Mbps');
    expect(html).toContain('23%'); // CPU
    expect(html).toContain('5.2 GB of 15.6 GB');
    expect(html).toContain('Based on the last 12 requests to Laptop.');
  });

  it('on the Oracle server shows the latency part only: no Wi-Fi, CPU, memory or database rows', () => {
    const html = panel('oracle', health({ wifi: null }), many(12, 600, 450));
    for (const text of ['Round trip (typical)', 'Your connection', 'Cloud to server', 'Server work']) expect(html, text).toContain(text);
    for (const text of ['Wi-Fi', 'CPU', 'memory', 'Laptop database', 'App lag']) expect(html, text).not.toContain(text);
  });

  it('on the cloud shows only the round trip', () => {
    const html = panel('cloud', null, many(12, 300, null));
    expect(html).toContain('Round trip (typical)');
    expect(html).not.toContain('Your connection');
    expect(html).not.toContain('Cloud to');
  });

  it('says so when a reading could not be taken, instead of showing a made-up number', () => {
    const html = panel('laptop', health({ wifi: null, cpuPct: null, dbMs: null, dbTimedOut: true, eventLoop: null, freeMemMb: null }), many(12, 600, 450));
    expect(html).toContain('not measured'); // Wi-Fi (wired, or the supervisor has no reading)
    expect(html).toContain('no answer'); // database
    expect(html.match(/—/g)!.length).toBeGreaterThanOrEqual(3);
  });

  it('colours each part by how it is doing', () => {
    const html = panel('laptop', health({ wifi: { signalPct: 22, txMbps: 10, rxMbps: 12 }, cpuPct: 95 }), many(12, 600, 450));
    expect(html).toContain('bg-destructive'); // Wi-Fi and CPU
    expect(html).toContain('bg-success');
  });

  it('formats memory as MB or GB', () => {
    expect(formatMem(512)).toBe('512 MB');
    expect(formatMem(2048)).toBe('2.0 GB');
  });
});
