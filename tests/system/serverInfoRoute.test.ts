import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const { requireSession, Unauthorized, queryRaw, identity } = vi.hoisted(() => ({
  requireSession: vi.fn(),
  Unauthorized: class extends Error {},
  queryRaw: vi.fn(),
  identity: { value: { kind: 'laptop', label: 'Laptop' } as { kind: string; label: string } },
}));
vi.mock('@/lib/auth/session', () => ({ requireSession, UnauthorizedError: Unauthorized, ForbiddenError: class extends Error {} }));
vi.mock('@/lib/db/client', () => ({ prisma: { $queryRaw: queryRaw } }));
vi.mock('@/lib/system/serverIdentity', () => ({ serverIdentity: () => identity.value }));

import { GET } from '@/app/api/server-info/route';
import { resetHostHealthForTests } from '@/lib/system/hostHealth';

const call = () => GET(new Request('http://x/api/server-info'), {});
let dir: string;

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mf-info-'));
  process.env.MAILFLOW_NETSTATS_FILE = path.join(dir, 'netstats.json');
  requireSession.mockReset().mockResolvedValue({ userId: 'u1' });
  queryRaw.mockReset().mockResolvedValue([{ '?column?': 1 }]);
  identity.value = { kind: 'laptop', label: 'Laptop' };
  resetHostHealthForTests();
});
afterEach(() => {
  delete process.env.MAILFLOW_NETSTATS_FILE;
  fs.rmSync(dir, { recursive: true, force: true });
  resetHostHealthForTests();
});

const writeStats = (over: Record<string, unknown> = {}) =>
  fs.writeFileSync(process.env.MAILFLOW_NETSTATS_FILE!, JSON.stringify({ at: Date.now(), cpuPct: 12.5, freeMemMb: 5000, totalMemMb: 16000, wifi: { signalPct: 81, txMbps: 300, rxMbps: 400 }, ...over }));

describe('GET /api/server-info', () => {
  it('is for signed-in people only, and touches nothing when refused', async () => {
    requireSession.mockRejectedValue(new Unauthorized('no'));
    const res = await call();
    expect(res.status).toBe(401);
    expect(queryRaw).not.toHaveBeenCalled();
  });

  it('answers with the machine and its health on the laptop, never cached', async () => {
    writeStats();
    const res = await call();
    expect(res.status).toBe(200);
    expect(res.headers.get('cache-control')).toBe('no-store');
    const body = await res.json();
    expect(body.kind).toBe('laptop');
    expect(body.label).toBe('Laptop');
    expect(Object.keys(body.health).sort()).toEqual(['cpuPct', 'dbMs', 'dbTimedOut', 'eventLoop', 'freeMemMb', 'handledMs', 'hostAgeSec', 'totalMemMb', 'wifi']);
    expect(body.health).toMatchObject({
      cpuPct: 12.5,
      freeMemMb: 5000,
      totalMemMb: 16000,
      wifi: { signalPct: 81, txMbps: 300, rxMbps: 400 },
      dbTimedOut: false,
    });
    expect(body.health.dbMs).toBeGreaterThanOrEqual(0);
    expect(body.health.handledMs).toBeGreaterThanOrEqual(0);
    expect(body.health.hostAgeSec).toBeLessThan(5);
    expect(body.health.eventLoop).toBeNull(); // the first answer only starts the measuring
    expect(queryRaw).toHaveBeenCalledTimes(1);
  });

  it('has an event-loop reading once it has been measuring for a while', async () => {
    await call();
    vi.useFakeTimers({ toFake: ['Date'] });
    try {
      vi.setSystemTime(Date.now() + 5000);
      await new Promise((r) => setTimeout(r, 120)); // let the histogram collect a few ticks (real timers still run)
      const body = await (await call()).json();
      expect(body.health.eventLoop).toMatchObject({ meanMs: expect.any(Number), p99Ms: expect.any(Number), maxMs: expect.any(Number) });
      expect(body.health.eventLoop.p99Ms).toBeGreaterThanOrEqual(0);
    } finally {
      vi.useRealTimers();
    }
  });

  it('works with no supervisor file: the readings it cannot have are null, memory is read live', async () => {
    const body = await (await call()).json();
    expect(body.health.cpuPct).toBeNull();
    expect(body.health.wifi).toBeNull();
    expect(body.health.hostAgeSec).toBeNull();
    expect(body.health.freeMemMb).toBeGreaterThan(0);
    expect(body.health.totalMemMb).toBeGreaterThan(0);
  });

  it('works with a path that does not exist, or a file that is not ours', async () => {
    fs.writeFileSync(process.env.MAILFLOW_NETSTATS_FILE!, 'not json {{{');
    expect((await call()).status).toBe(200);
    process.env.MAILFLOW_NETSTATS_FILE = path.join(dir, 'missing', 'x.json');
    expect((await (await call()).json()).health.wifi).toBeNull();
  });

  it('does not show a reading the supervisor wrote more than three minutes ago as current', async () => {
    writeStats({ at: Date.now() - 10 * 60_000 });
    const body = await (await call()).json();
    expect(body.health.cpuPct).toBeNull();
    expect(body.health.wifi).toBeNull();
    expect(body.health.hostAgeSec).toBeGreaterThanOrEqual(600);
  });

  it('drops numbers that are not plausible instead of passing them on', async () => {
    writeStats({ cpuPct: 4000, freeMemMb: 'lots', wifi: { signalPct: 250, txMbps: -1, rxMbps: 'fast' } });
    const body = await (await call()).json();
    expect(body.health.cpuPct).toBeNull();
    expect(body.health.wifi).toBeNull();
    expect(body.health.freeMemMb).toBeGreaterThan(0); // fell back to the live reading
  });

  it('never exposes a network name or address even if the file had one', async () => {
    writeStats({ wifi: { signalPct: 70, txMbps: 10, rxMbps: 20, ssid: 'Home', bssid: 'aa:bb:cc:dd:ee:ff' }, ssid: 'Home' });
    const text = JSON.stringify(await (await call()).json());
    expect(text).not.toMatch(/Home|aa:bb/);
  });

  it('says the database did not answer when `select 1` fails, and still answers', async () => {
    queryRaw.mockRejectedValue(new Error('connection refused'));
    const res = await call();
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.health.dbMs).toBeNull();
    expect(body.health.dbTimedOut).toBe(true);
  });

  it('gives up on a database that does not answer within a second and a half', async () => {
    vi.useFakeTimers();
    try {
      queryRaw.mockReturnValue(new Promise(() => {})); // never answers
      const pending = call();
      await vi.advanceTimersByTimeAsync(1600);
      const body = await (await pending).json();
      expect(body.health).toMatchObject({ dbMs: null, dbTimedOut: true });
    } finally {
      vi.useRealTimers();
    }
  });

  it('asks the database once for several people asking within five seconds', async () => {
    await call();
    await call();
    await call();
    expect(queryRaw).toHaveBeenCalledTimes(1);
  });

  it('on the Oracle server it also reports health (the browser leaves out what only the laptop has)', async () => {
    identity.value = { kind: 'oracle', label: 'Oracle server' };
    writeStats({ wifi: null });
    const body = await (await call()).json();
    expect(body.kind).toBe('oracle');
    expect(body.health.wifi).toBeNull();
    expect(body.health.cpuPct).toBe(12.5);
  });

  it('on the cloud it names the machine only and never touches the database', async () => {
    identity.value = { kind: 'cloud', label: 'Cloud' };
    const res = await call();
    expect(await res.json()).toEqual({ kind: 'cloud', label: 'Cloud' });
    expect(queryRaw).not.toHaveBeenCalled();
  });
});
