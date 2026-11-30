import { describe, expect, it, vi, beforeEach } from 'vitest';

/**
 * The scheduled sync must reach EVERY connected mailbox, not the same few each time. In a fixed order and a short run,
 * the mailboxes at the front used all the time and 20+ others (the ones Recruiter sends go out from) were never synced,
 * so replies sent to them were never read (found 2026-12-01). And when the laptop's scan runner keeps every mailbox
 * current, the cloud's timer must do nothing but one tiny query.
 */
const accounts = vi.hoisted(() => [] as any[]);
const synced = vi.hoisted(() => [] as string[]);
const stale = vi.hoisted(() => ({ value: true }));
const staleQueries = vi.hoisted(() => [] as any[]);

vi.mock('@/lib/cron/auth', () => ({ cronAuthorised: () => true }));
vi.mock('@/lib/db/client', () => ({
  prisma: {
    emailProviderAccount: {
      findMany: vi.fn(async () => accounts.slice()),
      findFirst: vi.fn(async (q: any) => { staleQueries.push(q); return stale.value ? { id: 'x' } : null; }),
    },
    organization: { findMany: vi.fn(async () => []) },
  },
}));
vi.mock('@/lib/gmail/sync', () => ({
  syncAccountToCompletion: vi.fn(async (a: any) => {
    synced.push(a.emailAddress);
    return { path: 'history', listed: 0, stored: 0, fetched: 0, remaining: 0, elapsedMs: 1, errors: [] };
  }),
}));
vi.mock('@/lib/gmail/watch', () => ({ ensureWatch: vi.fn(), pushEnabled: () => false, watchDue: () => false }));
vi.mock('@/lib/profilePhotos/sync', () => ({ refreshDuePhotos: vi.fn(async () => []) }));
vi.mock('@/lib/contacts/names', () => ({ fillMissingNames: vi.fn(async () => ({ fromLists: 0, fromReplies: 0 })) }));

const { GET } = await import('@/app/api/cron/gmail-sync/route');
const { syncAccountToCompletion } = await import('@/lib/gmail/sync');
const { gmailSyncStale } = await import('@/lib/gmail/syncAll');

const at = (mins: number | null) => (mins === null ? null : new Date(Date.now() - mins * 60_000));
const acc = (email: string, lastSyncMins: number | null) => ({ id: `id-${email}`, emailAddress: email, lastSyncAt: at(lastSyncMins) });
const call = (qs = '') => GET(new Request(`http://x/api/cron/gmail-sync${qs}`));

beforeEach(() => {
  accounts.length = 0;
  synced.length = 0;
  staleQueries.length = 0;
  stale.value = true;
  vi.mocked(syncAccountToCompletion).mockClear();
});

describe('/api/cron/gmail-sync', () => {
  it('syncs the mailboxes that were never synced first, then the longest-unsynced', async () => {
    accounts.push(acc('fresh@x.com', 1), acc('old@x.com', 60 * 24 * 13), acc('never1@x.com', null), acc('mid@x.com', 90), acc('never2@x.com', null));
    const body = await (await call()).json();
    expect(body.accounts).toBe(5);
    expect(synced.slice(0, 2).sort()).toEqual(['never1@x.com', 'never2@x.com']);
    expect(synced.indexOf('old@x.com')).toBeLessThan(synced.indexOf('mid@x.com'));
    expect(synced.indexOf('mid@x.com')).toBeLessThan(synced.indexOf('fresh@x.com'));
    expect(synced).toHaveLength(5);
  });

  it('reaches every one of 40 mailboxes in a single run', async () => {
    for (let i = 0; i < 40; i++) accounts.push(acc(`m${i}@x.com`, i % 3 === 0 ? null : i));
    const body = await (await call()).json();
    expect(synced).toHaveLength(40);
    expect(new Set(synced).size).toBe(40);
    expect(body.results.filter((r: any) => r.error)).toHaveLength(0);
  });

  it('does nothing but one tiny query when every mailbox is current (the laptop is keeping them up to date)', async () => {
    stale.value = false;
    accounts.push(acc('a@x.com', 5), acc('b@x.com', 9));
    const body = await (await call()).json();
    expect(synced).toHaveLength(0);
    expect(body.skipped).toMatch(/nothing to do/);
    expect(staleQueries).toHaveLength(1);
  });

  it('?force=1 syncs anyway', async () => {
    stale.value = false;
    accounts.push(acc('a@x.com', 5));
    await call('?force=1');
    expect(synced).toEqual(['a@x.com']);
  });
});

describe('what counts as stale', () => {
  it('a connected mailbox neither synced nor touched for 40 minutes (a mailbox that keeps failing records its error each attempt, so it is not stale)', async () => {
    const now = Date.parse('2026-12-01T10:00:00Z');
    stale.value = false;
    expect(await gmailSyncStale(40 * 60_000, now)).toBe(false);
    const where = staleQueries[0].where;
    const cutoff = new Date(now - 40 * 60_000);
    expect(where).toMatchObject({ status: 'CONNECTED', updatedAt: { lt: cutoff } });
    expect(where.OR).toEqual([{ lastSyncAt: null }, { lastSyncAt: { lt: cutoff } }]);
  });
});
