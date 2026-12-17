import { describe, expect, it, vi } from 'vitest';

vi.mock('@/lib/db/client', () => ({ prisma: {} }));
vi.mock('@vercel/functions', () => ({ waitUntil: () => undefined }));

import { laptopStaggerMs } from '@/lib/recruiterSend/worker';

describe('laptopStaggerMs', () => {
  it('starts the next mailbox 20 to 60 ms later (the cloud default is 150 to 500 ms)', () => {
    const values = Array.from({ length: 2_000 }, () => laptopStaggerMs());
    expect(Math.min(...values)).toBeGreaterThanOrEqual(20);
    expect(Math.max(...values)).toBeLessThan(60);
  });

  it('keeps 17 mailboxes inside about one second instead of about five', () => {
    const spread = Array.from({ length: 16 }, () => laptopStaggerMs()).reduce((a, b) => a + b, 0);
    expect(spread).toBeLessThan(16 * 60);
    expect(16 * 150).toBeGreaterThan(2_000); // what the old minimum spacing alone would have cost
  });
});
