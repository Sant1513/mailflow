import { beforeEach, describe, expect, it, vi } from 'vitest';

const queryRaw = vi.hoisted(() => vi.fn());
vi.mock('@/lib/db/client', () => ({ prisma: { $queryRaw: queryRaw } }));

import { ledgerOpenedPeople, ledgerOpenTotals } from '@/lib/analytics/sendLedger';

const filter = { organizationId: 'org1', from: new Date('2026-11-01T00:00:00Z'), to: new Date('2026-12-01T00:00:00Z') };
const at = (iso: string) => new Date(iso);

/** The three reads of openedEmails(), in order: campaign + Quick Send opens, opened recruiters, the ledger's Recruiter messages. */
function seed() {
  queryRaw
    .mockResolvedValueOnce([
      { source: 'CAMPAIGN', email: 'ann@x.com', ref_id: 'c1', ref_name: 'Placement drive', subject: 'Hello Ann', account_id: 'm1', sent_at: at('2026-11-10T05:00:00Z'), hits: 2, first_at: at('2026-11-10T06:00:00Z'), last_at: at('2026-11-10T09:00:00Z') },
      { source: 'QUICK_SEND', email: 'ann@x.com', ref_id: 'q1', ref_name: 'Reminder', subject: 'Reminder', account_id: 'm1', sent_at: at('2026-11-12T05:00:00Z'), hits: 1, first_at: at('2026-11-12T06:00:00Z'), last_at: at('2026-11-12T06:00:00Z') },
      { source: 'CAMPAIGN', email: 'bob@x.com', ref_id: 'c1', ref_name: 'Placement drive', subject: 'Hello Bob', account_id: 'm1', sent_at: at('2026-11-10T05:00:00Z'), hits: 1, first_at: at('2026-11-20T06:00:00Z'), last_at: at('2026-11-20T06:00:00Z') },
    ])
    .mockResolvedValueOnce([
      { group_id: 'g1', email: 'ann@x.com', name: 'Ann Rao', hits: 3, first_at: at('2026-11-15T06:00:00Z'), last_at: at('2026-11-15T08:00:00Z') },
      // opened, but its Gmail message is outside the ledger's filters (another window / workspace): not counted
      { group_id: 'gOutside', email: 'carol@x.com', name: 'Carol', hits: 1, first_at: at('2026-11-15T06:00:00Z'), last_at: at('2026-11-15T06:00:00Z') },
    ])
    .mockResolvedValueOnce([{ item_id: 'g1', ref_id: 'b1', ref_name: 'Open roles', subject: 'Roles at Masai', account_id: 'm2', at: at('2026-11-15T05:00:00Z') }]);
}

describe('people who opened (Organization page)', () => {
  beforeEach(() => queryRaw.mockReset());

  it('counts people once and emails separately, and leaves out recruiters the ledger filters exclude', async () => {
    seed();
    expect(await ledgerOpenTotals(filter)).toEqual({ people: 2, emails: 4 });
  });

  it('gives one row per person, newest opener first, with everything they opened', async () => {
    seed();
    const { total, people } = await ledgerOpenedPeople(filter, 0, 10);
    expect(total).toBe(2);
    // Bob opened last (20 Nov), Ann before that
    expect(people.map((p) => p.email)).toEqual(['bob@x.com', 'ann@x.com']);
    const ann = people[1]!;
    expect(ann.emailsOpened).toBe(3);
    expect(ann.name).toBe('Ann Rao'); // the name comes from the recruiter row
    expect(ann.sources.sort()).toEqual(['CAMPAIGN', 'QUICK_SEND', 'RECRUITER']);
    expect(ann.sends).toBe(3);
    expect(ann.firstAt).toEqual(at('2026-11-10T06:00:00Z'));
    expect(ann.lastAt).toEqual(at('2026-11-15T08:00:00Z'));
    expect(ann.opened.map((o) => o.subject)).toEqual(['Roles at Masai', 'Reminder', 'Hello Ann']); // newest first
    expect(ann.opened.find((o) => o.source === 'RECRUITER')).toMatchObject({ refId: 'b1', refName: 'Open roles', accountId: 'm2' });
  });

  it('searches by address, name, subject or send name, and pages', async () => {
    seed();
    expect((await ledgerOpenedPeople(filter, 0, 10, 'roles')).people.map((p) => p.email)).toEqual(['ann@x.com']);
    seed();
    expect((await ledgerOpenedPeople(filter, 0, 10, 'BOB@')).total).toBe(1);
    seed();
    expect((await ledgerOpenedPeople(filter, 0, 10, 'nobody')).total).toBe(0);
    seed();
    const page2 = await ledgerOpenedPeople(filter, 1, 1);
    expect(page2.total).toBe(2);
    expect(page2.people.map((p) => p.email)).toEqual(['ann@x.com']);
  });

  it('skips the second read entirely when no recruiter was opened', async () => {
    queryRaw.mockResolvedValueOnce([]).mockResolvedValueOnce([]);
    expect(await ledgerOpenTotals(filter)).toEqual({ people: 0, emails: 0 });
    expect(queryRaw).toHaveBeenCalledTimes(2);
  });
});
