import { describe, expect, it } from 'vitest';
import { Role } from '@prisma/client';
import { accountScope, laggingMailboxes } from '@/lib/gmail/health';

const NOW = Date.parse('2026-12-01T10:00:00Z');
const ago = (h: number) => new Date(NOW - h * 3_600_000);

describe('laggingMailboxes', () => {
  it('lists the mailboxes never synced or not synced for over 3 hours, longest-waiting first', () => {
    const rows = [
      { emailAddress: 'fresh@x.com', lastSyncAt: ago(0.2) },
      { emailAddress: 'stale@x.com', lastSyncAt: ago(30) },
      { emailAddress: 'never@x.com', lastSyncAt: null },
      { emailAddress: 'edge@x.com', lastSyncAt: ago(2.9) },
      { emailAddress: 'late@x.com', lastSyncAt: ago(3.5) },
    ];
    const out = laggingMailboxes(rows, NOW);
    expect(out.map((r) => r.email)).toEqual(['never@x.com', 'stale@x.com', 'late@x.com']);
    expect(out[0]!.minutes).toBeNull();
    expect(out[1]!.minutes).toBe(30 * 60);
  });

  it('a mailbox read lately by either the history sync or the reply scan is not behind', () => {
    const rows = [
      { emailAddress: 'scan-only@x.com', lastSyncAt: null, replyScanAt: ago(0.1) },
      { emailAddress: 'sync-only@x.com', lastSyncAt: ago(0.5), replyScanAt: null },
      { emailAddress: 'both-old@x.com', lastSyncAt: ago(40), replyScanAt: ago(5) },
    ];
    expect(laggingMailboxes(rows, NOW).map((r) => r.email)).toEqual(['both-old@x.com']);
  });

  it('is empty when every mailbox is current', () => {
    expect(laggingMailboxes([{ emailAddress: 'a@x.com', lastSyncAt: ago(1) }], NOW)).toEqual([]);
  });
});

describe('accountScope', () => {
  it('Super Admin: the whole company; Admin: their organisation unit; anyone else: nothing', () => {
    expect(accountScope({ organizationId: 'o1', role: Role.SUPER_ADMIN })).toEqual({ organizationId: 'o1' });
    expect(accountScope({ organizationId: 'o1', role: Role.ADMIN, orgUnitId: 'u1' })).toEqual({ organizationId: 'o1', workspace: { orgUnitId: 'u1' } });
    expect(accountScope({ organizationId: 'o1', role: Role.ADMIN, orgUnitId: null })).toBeNull();
    expect(accountScope({ organizationId: 'o1', role: Role.OPERATOR, orgUnitId: 'u1' })).toBeNull();
  });
});
