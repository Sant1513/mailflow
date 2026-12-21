import { describe, expect, it, vi, beforeEach } from 'vitest';

/**
 * The reply scan (lib/gmail/replyScan.ts): every connected mailbox is read for replies on a schedule, whether or not its history
 * sync works. It moves forward one finished day at a time, never past a window that failed, visits the longest-unscanned mailbox
 * first, and brings a long gap in quietly.
 */
const saved: any[] = [];
const accounts = vi.hoisted(() => [] as any[]);
vi.mock('@/lib/db/client', () => ({
  prisma: {
    emailProviderAccount: {
      update: vi.fn(async (a: any) => { saved.push(a); return {}; }),
      findMany: vi.fn(async () => accounts.slice()),
      findFirst: vi.fn(async () => null),
    },
  },
}));
vi.mock('@/lib/gmail/sync', () => ({ gmailSourceFor: vi.fn(), syncAccount: vi.fn() }));

const { scanMailboxReplies, runReplyScan, WINDOW_MS, OVERLAP_MS } = await import('@/lib/gmail/replyScan');

const HOUR = 3_600_000;
const NOW = Date.parse('2026-12-01T12:00:00Z');
const mk = (n: number) => Array.from({ length: n }, (_, i) => ({ messageId: `m${i}`, threadId: `t${i}`, labelIds: null }));
const syncOk = (over: Record<string, unknown> = {}) => ({ listed: 0, fetched: 0, stored: 2, duplicates: 0, ignored: 0, outbound: 0, remaining: 0, errors: [], ...over });

function deps(listing: (start: number, end?: number) => any[], sync = vi.fn(async (..._args: any[]) => syncOk())) {
  const source = { listInboxSince: vi.fn(async (start: number, _max: number, end?: number, _opts?: { skipReports?: boolean }) => listing(start, end)) };
  return { source, sync, d: { source: () => source as any, sync: sync as any } };
}
const acct = (replyScanAt: Date | null, over: Record<string, unknown> = {}) => ({ id: 'a1', emailAddress: 'a@x.com', replyScanAt, ...over }) as any;

beforeEach(() => { saved.length = 0; accounts.length = 0; });

describe('scanMailboxReplies', () => {
  it('reads from just before where it stopped (2 h overlap) up to now and saves the new mark', async () => {
    const { source, d } = deps(() => mk(3));
    const prev = new Date(NOW - 15 * 60_000);
    const r = await scanMailboxReplies(acct(prev), { deadline: NOW + 60_000, clock: () => NOW, deps: d });
    expect(source.listInboxSince).toHaveBeenCalledTimes(1);
    expect(source.listInboxSince.mock.calls[0]![0]).toBe(prev.getTime() - OVERLAP_MS);
    expect(source.listInboxSince.mock.calls[0]![2]).toBe(NOW);
    expect(r.more).toBe(false);
    expect(saved[0].data.replyScanAt).toEqual(new Date(NOW));
    expect(saved[0].data.replyScanError).toBeNull();
  });

  it('stores a short gap normally (notifies) and a long gap or a first run quietly', async () => {
    const a = deps(() => mk(1));
    await scanMailboxReplies(acct(new Date(NOW - 15 * 60_000)), { deadline: NOW + 60_000, clock: () => NOW, deps: a.d });
    expect(a.sync.mock.calls[0]![2]).toMatchObject({ quiet: false });
    const b = deps(() => mk(1));
    await scanMailboxReplies(acct(new Date(NOW - 20 * HOUR)), { deadline: NOW + 60_000, clock: () => NOW, deps: b.d });
    expect(b.sync.mock.calls[0]![2]).toMatchObject({ quiet: true });
    const c = deps(() => mk(1));
    await scanMailboxReplies(acct(null), { deadline: NOW + 60_000, clock: () => NOW, deps: c.d });
    expect(c.sync.mock.calls[0]![2]).toMatchObject({ quiet: true });
    expect(c.source.listInboxSince.mock.calls[0]![0]).toBe(NOW - 3 * 86_400_000); // a first run looks back 3 days
  });

  it('reads a long gap one day at a time, oldest first', async () => {
    const { source, d } = deps(() => mk(1));
    const prev = new Date(NOW - 3 * 86_400_000 - OVERLAP_MS + 1000);
    await scanMailboxReplies(acct(prev), { deadline: NOW + 60_000, clock: () => NOW, deps: d });
    const starts = source.listInboxSince.mock.calls.map((c) => c[0]);
    expect(starts.length).toBeGreaterThanOrEqual(3);
    for (let i = 1; i < starts.length; i++) expect(starts[i]! - starts[i - 1]!).toBe(WINDOW_MS);
    expect(saved[0].data.replyScanAt).toEqual(new Date(NOW));
  });

  it('never moves the mark past a window that failed, and keeps the reason', async () => {
    let n = 0;
    const sync = vi.fn(async () => (++n === 2 ? syncOk({ errors: ['m1: Backend Error'] }) : syncOk()));
    const { source, d } = deps(() => mk(2), sync);
    const prev = new Date(NOW - 3 * 86_400_000);
    const r = await scanMailboxReplies(acct(prev), { deadline: NOW + 60_000, clock: () => NOW, deps: d });
    expect(source.listInboxSince).toHaveBeenCalledTimes(2); // stops at the failed window
    expect(r.more).toBe(true);
    expect(r.errors).toBe(1);
    const firstWindowEnd = prev.getTime() + WINDOW_MS; // after a long gap the mark is exact: no 2 h margin is read again
    expect(saved[0].data.replyScanAt).toEqual(new Date(firstWindowEnd)); // only the finished window counts
    expect(saved[0].data.replyScanError).toContain('Backend Error');
  });

  it('leaves delivery reports to the bounce scan (a big send brings thousands of notices; they are not read twice)', async () => {
    const { source, d } = deps(() => mk(1));
    await scanMailboxReplies(acct(new Date(NOW - 15 * 60_000)), { deadline: NOW + 60_000, clock: () => NOW, deps: d });
    expect(source.listInboxSince.mock.calls[0]![3]).toEqual({ skipReports: true });
  });

  it('a day too busy for one run is read in smaller slices, each finished slice moves the mark, and it is not an error', async () => {
    let n = 0;
    const sync = vi.fn(async (..._a: any[]) => (++n === 1 ? syncOk({ remaining: 50 }) : syncOk()));
    const { source, d } = deps(() => mk(2), sync);
    const prev = new Date(NOW - 2 * 86_400_000);
    const r = await scanMailboxReplies(acct(prev), { deadline: NOW + 60_000, clock: () => NOW, deps: d });
    const [first, second, third] = source.listInboxSince.mock.calls;
    expect(first![2]! - first![0]!).toBe(WINDOW_MS);
    expect(second![0]).toBe(first![0]); // the same period again...
    expect(second![2]! - second![0]!).toBe(WINDOW_MS / 4); // ...in a quarter of the size
    expect(third![0]).toBe(second![2]); // and on from where the slice ended
    expect(r.more).toBe(false);
    expect(saved[0].data.replyScanAt).toEqual(new Date(NOW));
    expect(saved[0].data.replyScanError).toBeNull();
  });

  it('a window with more messages than the time left can read is cut from the count alone, before anything is fetched (2026-12-21: the whole day was tried first, the run ran out, the mark never moved)', async () => {
    // 20 messages a minute: a 5 h window lists 6,000.
    const { sync, d } = deps((start, end) => mk(Math.round(((end ?? NOW) - start) / 60_000 * 20)));
    const prev = new Date(NOW - 3 * HOUR);
    const r = await scanMailboxReplies(acct(prev), { deadline: NOW + 60_000, clock: () => NOW, deps: d });
    expect(sync.mock.calls.length).toBeGreaterThan(5); // many small slices
    for (const call of sync.mock.calls) expect(call[2].entries.length).toBeLessThan(400); // none of the thousands in one go
    expect(r.more).toBe(false);
    expect(saved[0].data.replyScanAt).toEqual(new Date(NOW)); // every finished slice moved the mark, so the whole gap got read
  });

  it('a quiet stretch after a busy one is read in big slices again (a 3-week gap is not thousands of calls)', async () => {
    const { source, d } = deps(() => mk(1));
    const prev = new Date(NOW - 21 * 86_400_000);
    await scanMailboxReplies(acct(prev), { deadline: NOW + 60_000, clock: () => NOW, deps: d });
    expect(source.listInboxSince.mock.calls.length).toBeLessThan(30);
  });

  it('after a long gap it starts at the mark itself, not two hours before it (2026-12-21: the margin was read again on every call and the mark crept forward 9 minutes in ten calls)', async () => {
    const { source, d } = deps(() => mk(1));
    const prev = new Date(NOW - 2 * 86_400_000);
    await scanMailboxReplies(acct(prev), { deadline: NOW + 60_000, clock: () => NOW, deps: d });
    expect(source.listInboxSince.mock.calls[0]![0]).toBe(prev.getTime());
  });

  it('a dense margin before the mark is left out, so a busy mailbox moves on instead of reading the same two hours every run, and the mark never goes back', async () => {
    // 50 messages a minute everywhere: the 2 h margin alone is 6,000, far more than one run can read.
    const { source, sync, d } = deps((start, end) => mk(Math.round(((end ?? NOW) - start) / 60_000 * 50)));
    const prev = new Date(NOW - 4 * HOUR); // a gap short enough to keep the margin
    const r = await scanMailboxReplies(acct(prev), { deadline: NOW + 60_000, clock: () => NOW, deps: d });
    const starts = source.listInboxSince.mock.calls.map((c) => c[0] as number);
    expect(starts[0]).toBe(prev.getTime() - OVERLAP_MS); // first look includes the margin...
    expect(starts.slice(1).some((s) => s >= prev.getTime())).toBe(true); // ...then it goes on from the mark
    for (const call of sync.mock.calls) {
      const e = call[2].entries as { messageId: string }[];
      expect(e.length).toBeLessThan(400);
    }
    expect(saved[0].data.replyScanAt.getTime()).toBeGreaterThanOrEqual(prev.getTime());
    expect(r.errors).toBe(0);
  });

  it('a burst of auto-replies that is more than a run can read in 5 minutes is read in slices of seconds, and the mark gets past it (2026-12-21: abhishesh.kumar stood still at 12 Dec 14:29)', async () => {
    const burstStart = NOW - 20 * 60_000;
    const burstEnd = burstStart + 120_000;
    // 30 a second for two minutes (3,600 messages), one a minute otherwise.
    const count = (s: number, e: number) => Math.round(Math.max(0, Math.min(e, burstEnd) - Math.max(s, burstStart)) / 1000 * 30) + Math.round((e - s) / 60_000);
    // A run reads at most ~340 messages; a slice with more comes back with the rest left over, like the real time limit.
    const sync = vi.fn(async (_a: any, _s: any, o: any) => syncOk({ remaining: Math.max(0, o.entries.length - 340) }));
    const { d } = deps((start, end) => mk(count(start, end ?? NOW)), sync);
    const prev = new Date(NOW - 30 * 60_000);
    const r = await scanMailboxReplies(acct(prev), { deadline: NOW + 60_000, clock: () => NOW, deps: d });
    expect(r.more).toBe(false);
    expect(r.errors).toBe(0);
    expect(saved[0].data.replyScanAt).toEqual(new Date(NOW));
    for (const call of sync.mock.calls) expect(call[2].entries.length).toBeLessThanOrEqual(340);
  });

  it('a run that only got through the margin does not lower the mark', async () => {
    const sync = vi.fn(async (..._a: any[]) => syncOk());
    const { d } = deps(() => mk(2), sync);
    const prev = new Date(NOW - 15 * 60_000);
    let t = NOW;
    // The clock jumps past the deadline after the first slice: only the (quiet) margin slice was finished.
    await scanMailboxReplies(acct(prev), { deadline: NOW + 10_000, clock: () => { t += 6_000; return t; }, deps: d });
    expect(saved[0].data.replyScanAt.getTime()).toBeGreaterThanOrEqual(prev.getTime());
  });

  it('when even the smallest slice is too much for the time left it stops without an error, keeping the mark', async () => {
    const sync = vi.fn(async (..._a: any[]) => syncOk({ remaining: 10 }));
    const { d } = deps(() => mk(2), sync);
    const prev = new Date(NOW - 3 * HOUR);
    const r = await scanMailboxReplies(acct(prev), { deadline: NOW + 60_000, clock: () => NOW, deps: d });
    expect(r.more).toBe(true);
    expect(r.errors).toBe(0);
    expect(saved[0].data.replyScanAt).toEqual(prev);
    expect(saved[0].data.replyScanError).toBeNull();
  });

  it('a mailbox that cannot be listed keeps its old mark and records the error', async () => {
    const source = { listInboxSince: vi.fn(async () => { throw new Error('invalid_grant'); }) };
    const prev = new Date(NOW - HOUR);
    const r = await scanMailboxReplies(acct(prev), { deadline: NOW + 60_000, clock: () => NOW, deps: { source: () => source as any, sync: vi.fn() as any } });
    expect(r.ok).toBe(false);
    expect(saved[0].data.replyScanAt).toEqual(prev);
    expect(saved[0].data.replyScanError).toContain('invalid_grant');
  });

  it('stops when time runs out and resumes from the last finished day next run', async () => {
    let t = NOW;
    const { source, d } = deps(() => mk(1));
    const prev = new Date(NOW - 3 * 86_400_000);
    const r = await scanMailboxReplies(acct(prev), { deadline: NOW + 10_000, clock: () => { t += 4_000; return t; }, deps: d });
    expect(r.more).toBe(true);
    expect(source.listInboxSince.mock.calls.length).toBeLessThan(4);
    expect(saved[0].data.replyScanAt.getTime()).toBeGreaterThan(prev.getTime() - OVERLAP_MS);
  });
});

describe('runReplyScan', () => {
  it('visits never-scanned mailboxes first, then the longest-unscanned, and reaches all of them', async () => {
    for (let i = 0; i < 12; i++) accounts.push({ id: `a${i}`, emailAddress: `m${i}@x.com`, replyScanAt: i % 4 === 0 ? null : new Date(NOW - i * 600_000) });
    const order: string[] = [];
    const d = { source: () => ({ listInboxSince: async () => [] }) as any, sync: vi.fn() as any };
    const spy = vi.fn((a: any) => { order.push(a.emailAddress); return d.source(); });
    const summary = await runReplyScan({ budgetMs: 60_000, clock: () => NOW, deps: { source: spy as any, sync: d.sync }, concurrency: 1 });
    expect(order).toHaveLength(12);
    expect(order.slice(0, 3).sort()).toEqual(['m0@x.com', 'm4@x.com', 'm8@x.com']);
    expect(order.indexOf('m11@x.com')).toBeLessThan(order.indexOf('m1@x.com')); // 11 is older than 1
    expect(summary.mailboxes).toHaveLength(12);
    expect(summary.notReached).toEqual([]);
  });

  it('a mailbox with a big backlog cannot use up the run: every mailbox is reached (the three oldest took all of it, every run, for six days)', async () => {
    for (let i = 0; i < 6; i++) accounts.push({ id: `a${i}`, emailAddress: `m${i}@x.com`, replyScanAt: new Date(NOW - (10 - i) * 86_400_000) });
    let t = NOW;
    // The oldest mailbox is slow: every call to it takes 30 s of a 50 s run.
    const spy = vi.fn((a: any) => ({ listInboxSince: async () => { if (a.emailAddress === 'm0@x.com') t += 30_000; return []; } }) as any);
    const summary = await runReplyScan({ budgetMs: 50_000, clock: () => t, deps: { source: spy as any, sync: vi.fn() as any }, concurrency: 1 });
    expect(summary.notReached).toEqual([]);
    expect(summary.mailboxes.map((m) => m.email).sort()).toEqual(['m0@x.com', 'm1@x.com', 'm2@x.com', 'm3@x.com', 'm4@x.com', 'm5@x.com']);
  });

  it('asked for one mailbox by name, it gets the whole run', async () => {
    accounts.push({ id: 'a1', emailAddress: 'only@x.com', replyScanAt: new Date(NOW - 5 * 86_400_000) });
    let t = NOW;
    const calls: number[] = [];
    const src = { listInboxSince: async (start: number) => { calls.push(start); t += 8_000; return []; } };
    await runReplyScan({ budgetMs: 50_000, clock: () => t, onlyMailbox: 'only@x.com', deps: { source: () => src as any, sync: vi.fn() as any }, concurrency: 1 });
    expect(calls.length).toBeGreaterThan(3); // not cut off after one share
  });

  it('lists the mailboxes it ran out of time for, so they go first next run', async () => {
    for (let i = 0; i < 5; i++) accounts.push({ id: `a${i}`, emailAddress: `m${i}@x.com`, replyScanAt: null });
    let t = NOW;
    const d = { source: () => ({ listInboxSince: async () => [] }) as any, sync: vi.fn() as any };
    const summary = await runReplyScan({ budgetMs: 12_000, clock: () => { t += 3_000; return t; }, deps: d, concurrency: 1 });
    expect(summary.notReached.length).toBeGreaterThan(0);
    expect(summary.mailboxes.length + summary.notReached.length).toBe(5);
  });
});
