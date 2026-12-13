import { beforeEach, describe, expect, it, vi } from 'vitest';

const updateMany = vi.hoisted(() => vi.fn());
vi.mock('@/lib/db/client', () => ({ prisma: { user: { updateMany } } }));

import { LAST_SEEN_EVERY_MS, resetLastSeenForTests, touchLastSeen } from '@/lib/auth/lastSeen';

describe('User.lastSeenAt (ADM-09)', () => {
  beforeEach(() => {
    updateMany.mockReset();
    updateMany.mockResolvedValue({ count: 1 });
    resetLastSeenForTests();
  });

  it('writes at most once every 5 minutes per person', () => {
    const t0 = Date.parse('2026-12-14T06:00:00Z');
    touchLastSeen('u1', t0);
    touchLastSeen('u1', t0 + 60_000);
    touchLastSeen('u1', t0 + LAST_SEEN_EVERY_MS - 1);
    expect(updateMany).toHaveBeenCalledTimes(1);
    touchLastSeen('u1', t0 + LAST_SEEN_EVERY_MS);
    expect(updateMany).toHaveBeenCalledTimes(2);
    touchLastSeen('u2', t0 + 61_000);
    expect(updateMany).toHaveBeenCalledTimes(3);
  });

  it('only matches a row that is unset or older than the throttle, so several servers do not stack writes', () => {
    const now = Date.parse('2026-12-14T06:00:00Z');
    touchLastSeen('u1', now);
    const arg = updateMany.mock.calls[0]![0];
    expect(arg.where.id).toBe('u1');
    expect(arg.where.OR).toEqual([{ lastSeenAt: null }, { lastSeenAt: { lt: new Date(now - LAST_SEEN_EVERY_MS) } }]);
    expect(arg.data).toEqual({ lastSeenAt: new Date(now) });
  });

  it('never throws and never rejects, even when the column does not exist yet', async () => {
    const err = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    updateMany.mockRejectedValue(new Error('column "lastSeenAt" does not exist'));
    expect(() => touchLastSeen('u1', 1_000_000)).not.toThrow();
    updateMany.mockImplementation(() => { throw new Error('sync failure'); });
    expect(() => touchLastSeen('u3', 2_000_000)).not.toThrow();
    await new Promise((r) => setTimeout(r, 0));
    expect(err).toHaveBeenCalledTimes(1); // logged once, not on every request
    err.mockRestore();
  });
});
