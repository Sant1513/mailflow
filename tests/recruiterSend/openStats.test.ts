import { beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * A send with bounced and normal recruiters, read through the shared open rule
 * (lib/recruiterSend/opens.ts via openStats.ts): the totals, the sorted page the table shows, and the
 * Emails table all agree, and a bounced email or a scanner's hit never shows up as an open.
 */
const T = new Date('2026-12-04T01:17:00Z');
const at = (s: number) => new Date(T.getTime() + s * 1000);

interface R { id: string; email: string; name: string | null; status: string; skipReason: string | null; sentAt: Date; openedAt: Date | null; openCount: number; repliedAt: Date | null; groupId: string; last: Date | null }
const recruiters: R[] = [
  { id: 'rA', email: 'real@acme.com', name: 'Real', status: 'SENT', skipReason: null, sentAt: T, openedAt: at(600), openCount: 3, repliedAt: null, groupId: 'gA', last: at(3 * 3600) },
  { id: 'rB', email: 'gone@lionbridge.com', name: null, status: 'BOUNCED', skipReason: "Bounced: Address doesn't exist (5.1.10)", sentAt: T, openedAt: at(8), openCount: 4, repliedAt: null, groupId: 'gB', last: at(763) },
  { id: 'rC', email: 'scan@corp.com', name: null, status: 'SENT', skipReason: null, sentAt: T, openedAt: at(7), openCount: 5, repliedAt: null, groupId: 'gC', last: at(12) },
  { id: 'rD', email: 'replied@x.com', name: null, status: 'SENT', skipReason: null, sentAt: T, openedAt: null, openCount: 0, repliedAt: at(5000), groupId: 'gD', last: null },
  { id: 'rE', email: 'once@y.com', name: null, status: 'SENT', skipReason: null, sentAt: T, openedAt: at(400), openCount: 1, repliedAt: null, groupId: 'gE', last: at(400) },
  { id: 'rF', email: 'quiet@z.com', name: null, status: 'SENT', skipReason: null, sentAt: T, openedAt: null, openCount: 0, repliedAt: null, groupId: 'gF', last: null },
];
const withGroup = (r: R) => ({ ...r, group: { sentAt: r.sentAt, lastOpenedAt: r.last } });

const db = {
  recruiterBlastRecipient: { findMany: vi.fn() },
  recruiterBlastGroup: { findMany: vi.fn() },
  $queryRaw: vi.fn(),
};
vi.mock('@/lib/db/client', () => ({ prisma: db }));

const { blastOpenTotals, blastsOpenTotals, recipientsPage, withGroupOpens, lastOpenedByGroup } = await import('@/lib/recruiterSend/openStats');
const blast = { id: 'b1', mode: 'INDIVIDUAL' };

beforeEach(() => {
  vi.clearAllMocks();
  // The first query of recipientsPage asks for replied-or-hit rows (with their group); the second, for everyone else by address.
  db.recruiterBlastRecipient.findMany.mockImplementation(async (args: any) => {
    if (args.where.OR) return recruiters.filter((r) => r.repliedAt || r.openCount > 0).map(withGroup);
    const skip = args.skip ?? 0;
    return recruiters.filter((r) => !args.where.id.notIn.includes(r.id)).sort((a, b) => a.email.localeCompare(b.email)).slice(skip, skip + args.take);
  });
  db.$queryRaw.mockResolvedValue(
    recruiters.filter((r) => r.openCount > 0).map((r) => ({ blastId: 'b1', status: r.status, sentAt: r.sentAt, openCount: r.openCount, openedAt: r.openedAt, groupSentAt: r.sentAt, lastOpenedAt: r.last })),
  );
});

describe('totals', () => {
  it('count readings of delivered emails only: the bounced and scanner-only recruiters are not openers', async () => {
    // real@acme 3 readings (3 hits hours apart) + once@y 1; gone@lionbridge bounced (4 hits) and scan@corp (5 hits within 12 s) count nothing
    expect(await blastOpenTotals(blast)).toEqual({ opens: 4, openedRecruiters: 2 });
  });
  it('a list of sends is read with one query, and each send gets its own totals', async () => {
    db.$queryRaw.mockResolvedValue([
      { blastId: 'b1', status: 'SENT', sentAt: T, openCount: 1, openedAt: at(300), groupSentAt: T, lastOpenedAt: at(300) },
      { blastId: 'b2', status: 'BOUNCED', sentAt: T, openCount: 2, openedAt: at(300), groupSentAt: T, lastOpenedAt: at(300) },
    ]);
    const totals = await blastsOpenTotals([{ id: 'b1', mode: 'INDIVIDUAL' }, { id: 'b2', mode: 'INDIVIDUAL' }, { id: 'b3', mode: 'INDIVIDUAL' }]);
    expect(db.$queryRaw).toHaveBeenCalledTimes(1);
    expect(totals.get('b1')).toEqual({ opens: 1, openedRecruiters: 1 });
    expect(totals.get('b2')).toEqual({ opens: 0, openedRecruiters: 0 });
    expect(totals.get('b3')).toEqual({ opens: 0, openedRecruiters: 0 });
  });
  it('a BCC message has readings but no recruiter openers', async () => {
    db.recruiterBlastGroup.findMany.mockResolvedValue([{ blastId: 'bb', status: 'SENT', sentAt: T, openCount: 6, firstOpenedAt: at(10), lastOpenedAt: at(4 * 3600) }]);
    const t = (await blastsOpenTotals([{ id: 'bb', mode: 'BCC' }])).get('bb')!;
    expect(t.openedRecruiters).toBe(0);
    expect(t.opens).toBeGreaterThan(0);
    expect(t.opens).toBeLessThan(6);
  });
});

describe('the Recruiters table', () => {
  it('replied first, then most counted opens, then by address; bounced and scanner-only rows show no open', async () => {
    const rows = await recipientsPage(blast, 1);
    expect(rows.map((r) => r.email)).toEqual(['replied@x.com', 'real@acme.com', 'once@y.com', 'gone@lionbridge.com', 'quiet@z.com', 'scan@corp.com']);
    const byEmail = Object.fromEntries(rows.map((r) => [r.email, r]));
    expect(byEmail['real@acme.com']).toMatchObject({ openCount: 3, openedAt: at(600), opensIgnored: 0 });
    expect(byEmail['once@y.com']).toMatchObject({ openCount: 1, openedAt: at(400) });
    // the screenshot's s@lionbridge.com: bounced, yet 4 stored hits → no open, and the page can say why
    expect(byEmail['gone@lionbridge.com']).toMatchObject({ status: 'BOUNCED', openCount: 0, openedAt: null, opensIgnored: 4 });
    expect(byEmail['scan@corp.com']).toMatchObject({ status: 'SENT', openCount: 0, openedAt: null, opensIgnored: 5 });
    expect(byEmail['quiet@z.com']).toMatchObject({ openCount: 0, opensIgnored: 0 });
  });
  it('pages hold the same order: a bounced email with 4 stored hits does not sit at the top of page 1', async () => {
    const pages = [await recipientsPage(blast, 1, 2), await recipientsPage(blast, 2, 2), await recipientsPage(blast, 3, 2)];
    expect(pages.map((p) => p.map((r) => r.email))).toEqual([
      ['replied@x.com', 'real@acme.com'],
      ['once@y.com', 'gone@lionbridge.com'],
      ['quiet@z.com', 'scan@corp.com'],
    ]);
  });
  it('a BCC send keeps its plain order (replied first, then address) and shows no opens per person', async () => {
    db.recruiterBlastRecipient.findMany.mockResolvedValue(recruiters.slice(0, 2));
    const rows = await recipientsPage({ id: 'bb', mode: 'BCC' }, 1);
    expect(rows.every((r) => r.openCount === 0 && r.openedAt === null)).toBe(true);
    expect((db.recruiterBlastRecipient.findMany.mock.calls[0] as any[])[0].orderBy).toEqual([{ repliedAt: { sort: 'desc', nulls: 'last' } }, { email: 'asc' }]);
  });
});

describe('the Emails table (one row per Gmail message)', () => {
  const group = (id: string, o: Partial<{ status: string; sentAt: Date | null; openCount: number; firstOpenedAt: Date | null; lastOpenedAt: Date | null }>) => ({ id, seq: 1, status: 'SENT', sentAt: T, openCount: 0, firstOpenedAt: null, lastOpenedAt: null, ...o });
  it('uses the recruiter’s status: the bounced email shows 0 opens and no "first opened" time', async () => {
    db.recruiterBlastRecipient.findMany.mockResolvedValue([{ groupId: 'gB', status: 'BOUNCED' }, { groupId: 'gE', status: 'SENT' }]);
    const out = await withGroupOpens(
      [group('gB', { openCount: 4, firstOpenedAt: at(8), lastOpenedAt: at(763) }), group('gE', { openCount: 1, firstOpenedAt: at(400), lastOpenedAt: at(400) }), group('gF', {})],
      'INDIVIDUAL',
    );
    expect(out.map((g) => [g.id, g.openCount, g.firstOpenedAt])).toEqual([['gB', 0, null], ['gE', 1, at(400)], ['gF', 0, null]]);
    expect((db.recruiterBlastRecipient.findMany.mock.calls[0] as any[])[0].where).toEqual({ groupId: { in: ['gB', 'gE'] } }); // only groups with a stored hit are looked up
  });
  it('last hit per message, for readers that hold only the recruiter rows', async () => {
    db.recruiterBlastGroup.findMany.mockResolvedValue([{ id: 'gA', lastOpenedAt: at(5) }]);
    expect((await lastOpenedByGroup(['gA', 'gA'])).get('gA')).toEqual(at(5));
    expect(await lastOpenedByGroup([])).toEqual(new Map());
  });
});
