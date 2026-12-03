import { afterEach, describe, expect, it, vi } from 'vitest';

// The laptop running alone (no cloud database): no automatic move, no manual switch.
const updateMany = vi.fn(async () => ({ count: 1 }));
const silentLaptopRow = {
  id: 'main',
  activeServer: 'laptop',
  switchTo: null,
  switchStartedAt: null,
  switchRequestedBy: null,
  lastSyncAt: null,
  lastLaptopSeenAt: new Date('2026-12-01T00:00:00Z'), // days ago: would move to the cloud in the normal mode
  laptopUrl: 'https://laptop.example.ts.net',
  note: null,
  lastDispatchAt: null,
  loadingLines: null,
  loadingLinesTriedAt: null,
  updatedAt: new Date('2026-12-01T00:00:00Z'),
};
vi.mock('@/lib/db/client', () => ({ prisma: { systemState: { findUnique: async () => silentLaptopRow, updateMany } } }));
const { currentState, isStandalone } = await import('@/lib/system/serverState');

afterEach(() => {
  delete process.env.MAILFLOW_STANDALONE;
  updateMany.mockClear();
});

describe('standalone laptop', () => {
  it('is on only when start.mjs says so', () => {
    expect(isStandalone()).toBe(false);
    process.env.MAILFLOW_STANDALONE = '1';
    expect(isStandalone()).toBe(true);
  });

  it('never moves to the cloud by itself, however long the laptop has been silent', async () => {
    process.env.MAILFLOW_STANDALONE = '1';
    const s = await currentState(new Date('2026-12-03T00:00:00Z'));
    expect(s.activeServer).toBe('laptop');
    expect(updateMany).not.toHaveBeenCalled();
  });

  it('still does in the normal two-server mode (unchanged behaviour)', async () => {
    await currentState(new Date('2026-12-03T00:00:00Z'));
    expect(updateMany).toHaveBeenCalledTimes(1);
  });
});
