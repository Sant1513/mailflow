import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { hasScratch, resetAll, scratchPrisma, seed } from './scratchDb';

/**
 * Package E 2.7 on the scratch database: Conversation.resolvedAt (INS-16) and User.lastSeenAt (ADM-09).
 * Tile = drill = independent SQL for the two numbers that changed: the daily report's "Closed" and the Organization "Active users".
 */
const session = vi.hoisted(() => ({ current: null as any }));
vi.mock('@/lib/auth/session', async (orig) => ({ ...(await orig<typeof import('@/lib/auth/session')>()), requireSession: async () => session.current }));

const ORG = 'e2e_org71';
const W1 = 'e2e_w71a';
const U = { a: 'e2e_u71a', b: 'e2e_u71b', c: 'e2e_u71c', d: 'e2e_u71d', e: 'e2e_u71e' };
const NOW = new Date('2026-12-14T10:00:00Z');
const ago = (days: number, hours = 0) => new Date(NOW.getTime() - days * 86_400_000 - hours * 3_600_000);

describe.skipIf(!hasScratch)('resolvedAt and lastSeenAt on the scratch database', () => {
  let prisma: Awaited<ReturnType<typeof scratchPrisma>>;

  beforeAll(async () => {
    prisma = await scratchPrisma();
    await clean();
    await seed(prisma, async (tx) => {
      await tx.organization.create({ data: { id: ORG, name: 'E2E 7.1', allowedDomain: 'e2e71.example.com' } });
      const user = (id: string, over: Record<string, unknown> = {}) =>
        tx.user.create({ data: { id, organizationId: ORG, email: `${id}@e2e71.example.com`, name: id, role: 'OPERATOR', status: 'ACTIVE', ...over } });
      await user(U.a, { role: 'SUPER_ADMIN', lastSeenAt: ago(1), lastLoginAt: ago(40) }); // seen yesterday, signed in long ago
      await user(U.b, { lastSeenAt: null, lastLoginAt: ago(3) }); // signed in 3 days ago, no request tracked yet
      await user(U.c, { lastSeenAt: ago(20), lastLoginAt: ago(20) }); // not active in 7 days
      await user(U.d, { status: 'DISABLED', lastSeenAt: ago(1) }); // disabled: never active
      await user(U.e, { lastSeenAt: null, lastLoginAt: null }); // never seen
      await tx.workspace.create({ data: { id: W1, organizationId: ORG, ownerId: U.a, name: 'W71' } });

      // Conversations: [id, status, resolvedAt, assignee]
      const conv = (id: string, status: 'OPEN' | 'RESOLVED' | 'CLOSED', resolvedAt: Date | null, assigneeId: string | null) =>
        tx.conversation.create({
          data: { id, organizationId: ORG, workspaceId: W1, ownerId: U.a, contactId: 'e2e_ct71', recipientEmail: `${id}@x.example.com`, subject: id, emailProviderAccountId: 'e2e_acc71', status, resolvedAt, assigneeId },
        });
      await conv('e2e_c71_1', 'RESOLVED', ago(0, 2), U.b); // resolved in the window, has resolvedAt
      await conv('e2e_c71_2', 'RESOLVED', null, U.c); // resolved before the column existed; audit row in the window
      await conv('e2e_c71_3', 'RESOLVED', null, U.c); // resolved before the column existed; no audit row: unknown, not counted
      await conv('e2e_c71_4', 'CLOSED', ago(0, 3), null); // resolvedAt in the window AND an audit row: counted once; nobody assigned
      await conv('e2e_c71_5', 'RESOLVED', ago(5), U.b); // resolved five days ago
      await conv('e2e_c71_6', 'OPEN', null, null); // resolved in the window, then reopened: counted from its audit row, as before
      const audit = (id: string, target: string, to: string, at: Date, actorId: string | null) =>
        tx.auditLog.create({ data: { id, organizationId: ORG, actorId, action: 'CONVERSATION_STATUS_CHANGE', targetType: 'Conversation', targetId: target, metadata: { from: 'OPEN', to }, createdAt: at } });
      await audit('e2e_a71_1', 'e2e_c71_2', 'RESOLVED', ago(0, 4), U.a);
      await audit('e2e_a71_2', 'e2e_c71_4', 'CLOSED', ago(0, 3), U.a);
      await audit('e2e_a71_3', 'e2e_c71_6', 'RESOLVED', ago(0, 5), U.a);
      await audit('e2e_a71_4', 'e2e_c71_5', 'RESOLVED', ago(5), U.a);
    });
  });

  afterAll(async () => {
    await clean();
  });

  async function clean() {
    prisma ??= await scratchPrisma();
    await resetAll(prisma);
  }

  it('daily report "Closed" = conversations that turned resolved in the window (resolvedAt, else the audit row), equal to an independent count', async () => {
    const { closedConversations } = await import('@/lib/digest/dailyActivity');
    const from = ago(0, 10);
    const to = NOW;
    const rows = await closedConversations(ORG, from, to);
    const byUser = new Map(rows.map((r) => [r.uid ?? '', Number(r.n)]));

    // Independent oracle (Prisma query builder, not the report's SQL): by resolvedAt, plus the audit-only ones.
    const stamped = await prisma.conversation.findMany({ where: { organizationId: ORG, resolvedAt: { gte: from, lt: to } }, select: { id: true, assigneeId: true } });
    const stampedIds = new Set(stamped.map((c) => c.id));
    const audits = await prisma.auditLog.findMany({ where: { organizationId: ORG, action: 'CONVERSATION_STATUS_CHANGE', createdAt: { gte: from, lt: to } } });
    const auditOnly = new Map<string, string | null>();
    for (const a of audits) {
      if ((a.metadata as { to?: string } | null)?.to === undefined || !['RESOLVED', 'CLOSED'].includes((a.metadata as { to: string }).to)) continue;
      const c = await prisma.conversation.findUnique({ where: { id: a.targetId! } });
      if (c && c.resolvedAt === null && !stampedIds.has(c.id)) auditOnly.set(c.id, c.assigneeId ?? a.actorId);
    }
    const expected = new Map<string, number>();
    for (const c of stamped) expected.set(c.assigneeId ?? '', (expected.get(c.assigneeId ?? '') ?? 0) + 1);
    for (const uid of auditOnly.values()) expected.set(uid ?? '', (expected.get(uid ?? '') ?? 0) + 1);

    expect(Object.fromEntries(byUser)).toEqual(Object.fromEntries(expected));
    // And by hand: c1 -> b, c4 -> nobody, c2 -> c (assignee wins over the actor), c6 -> actor a (no assignee). c3 and c5 are outside.
    expect(Object.fromEntries(byUser)).toEqual({ [U.b]: 1, '': 1, [U.c]: 1, [U.a]: 1 });
    expect([...byUser.values()].reduce((a, b) => a + b, 0)).toBe(4);
  });

  it('Active users: the Organization tile, its drill-down and an independent SQL count agree', async () => {
    const { orgCounts } = await import('@/lib/analytics/metrics');
    const { loadDrill } = await import('@/lib/analytics/drill');
    const tile = (await orgCounts(ORG, 7, NOW)).activeUsers;
    const since = new Date(NOW.getTime() - 7 * 86_400_000);

    const drill = await loadDrill({
      kind: 'users', scope: { organizationId: ORG }, organizationId: ORG, isSuperAdmin: true, isAdmin: true, view: 'active', since: since.toISOString(),
      page: 1, skip: 0, take: 50, withBody: false, params: new URLSearchParams(),
    });
    const [sql] = await prisma.$queryRaw<{ n: bigint }[]>`
      SELECT COUNT(*) AS n FROM "User" u WHERE u."organizationId" = ${ORG} AND u."status" = 'ACTIVE'
        AND (u."lastSeenAt" >= ${since}::timestamptz AT TIME ZONE 'UTC' OR u."lastLoginAt" >= ${since}::timestamptz AT TIME ZONE 'UTC')`;

    expect(tile).toBe(Number(sql!.n));
    expect(drill.total).toBe(Number(sql!.n));
    expect(drill.rows.map((r) => r.id).sort()).toEqual([U.a, U.b].sort()); // a: seen yesterday, b: signed in 3 days ago. Not c (20 days), not d (disabled), not e (never)
    // The drill search is ANDed with the active rule, never replacing it.
    const searched = await loadDrill({ kind: 'users', scope: { organizationId: ORG }, organizationId: ORG, isSuperAdmin: true, isAdmin: true, view: 'active', since: since.toISOString(), q: 'e2e_u71c', page: 1, skip: 0, take: 50, withBody: false, params: new URLSearchParams() });
    expect(searched.total).toBe(0);
  });

  it('lastSeenAt is written once per throttle window and never moves backwards', async () => {
    const { touchLastSeen, resetLastSeenForTests } = await import('@/lib/auth/lastSeen');
    resetLastSeenForTests();
    const recent = new Date(Date.now() - 60_000);
    await prisma.user.update({ where: { id: U.e }, data: { lastSeenAt: recent } });
    touchLastSeen(U.e); // the row is newer than 5 minutes: the UPDATE matches nothing
    await new Promise((r) => setTimeout(r, 400));
    expect((await prisma.user.findUnique({ where: { id: U.e } }))!.lastSeenAt!.getTime()).toBe(recent.getTime());

    await prisma.user.update({ where: { id: U.e }, data: { lastSeenAt: new Date(Date.now() - 3_600_000) } });
    resetLastSeenForTests();
    touchLastSeen(U.e);
    await new Promise((r) => setTimeout(r, 400));
    expect(Date.now() - (await prisma.user.findUnique({ where: { id: U.e } }))!.lastSeenAt!.getTime()).toBeLessThan(10_000);
  });

  it('Performance "Avg resolution time" is created → resolvedAt (INS-16): the sample, the tile and the drill list agree, and an unrecorded one is left out, not guessed', async () => {
    session.current = { userId: U.a, organizationId: ORG, orgUnitId: null, workspaceId: W1, homeWorkspaceId: W1, role: 'SUPER_ADMIN', status: 'ACTIVE', email: 'a@e2e71.example.com', name: 'a' };
    const at = (hhmm: string) => new Date(`2026-11-10T${hhmm}:00Z`);
    const ids = ['e2e_p71_1', 'e2e_p71_2', 'e2e_p71_3', 'e2e_p71_4'];
    await seed(prisma, async (tx) => {
      // the drill list shows the mailbox and the person, so those rows must exist
      await tx.emailProviderAccount.create({ data: { id: 'e2e_acc71', organizationId: ORG, workspaceId: W1, userId: U.a, emailAddress: 'sender71@e2e71.example.com' } });
      await tx.contact.create({ data: { id: 'e2e_ct71', organizationId: ORG, workspaceId: W1, name: 'Contact 71', primaryEmail: 'contact71@x.example.com' } });
      const c = (id: string, status: 'OPEN' | 'RESOLVED' | 'CLOSED', createdAt: Date, resolvedAt: Date | null) =>
        tx.conversation.create({ data: { id, organizationId: ORG, workspaceId: W1, ownerId: U.a, contactId: 'e2e_ct71', recipientEmail: `${id}@x.example.com`, subject: id, emailProviderAccountId: 'e2e_acc71', status, createdAt, resolvedAt, assigneeId: U.e } });
      await c(ids[0]!, 'RESOLVED', at('04:00'), at('04:30')); // 30 min
      await c(ids[1]!, 'CLOSED', at('05:00'), at('07:00')); // 120 min
      await c(ids[2]!, 'RESOLVED', at('06:00'), null); // resolved before resolvedAt was recorded: its last edit is today, which would make it weeks long
      await c(ids[3]!, 'OPEN', at('06:30'), null);
    });
    try {
      const { GET } = await import('@/app/api/performance/route');
      const res = await GET(new Request(`http://x/api/performance?from=2026-11-10&to=2026-11-10&assigneeId=${U.e}`), {});
      const { kpis } = await res.json();
      expect(kpis.total).toBe(4);
      expect(kpis.resolvedCount).toBe(3);
      expect(kpis.resolutionSample).toBe(2);
      expect(kpis.resolutionMinutes).toBe(75); // (30 + 120) / 2

      const { loadDrill } = await import('@/lib/analytics/drill');
      const list = (view: string) => loadDrill({
        kind: 'performance', scope: { workspaceId: W1 }, organizationId: ORG, isSuperAdmin: true, isAdmin: true, view, since: '2026-11-10', until: '2026-11-10',
        page: 1, skip: 0, take: 50, withBody: false, params: new URLSearchParams({ assigneeId: U.e }),
      });
      const timed = await list('resolution-timed');
      expect(timed.total).toBe(kpis.resolutionSample);
      expect(timed.rows.map((r) => r.id).sort()).toEqual([ids[0], ids[1]]);
      expect((await list('resolved')).total).toBe(kpis.resolvedCount);

      // an independent SQL of a different shape
      const [sql] = await prisma.$queryRaw<{ n: bigint; avg: number }[]>`
        SELECT COUNT(*) AS n, ROUND(AVG(EXTRACT(EPOCH FROM (c."resolvedAt" - c."createdAt")) / 60))::float AS avg
        FROM "Conversation" c WHERE c."assigneeId" = ${U.e} AND c."status" IN ('RESOLVED','CLOSED') AND c."resolvedAt" IS NOT NULL`;
      expect(Number(sql!.n)).toBe(kpis.resolutionSample);
      expect(Number(sql!.avg)).toBe(kpis.resolutionMinutes);
    } finally {
      await prisma.conversation.deleteMany({ where: { id: { in: ids } } });
    }
  });

  it('resolving and reopening through the inbox API stamps and clears resolvedAt', async () => {
    session.current = { userId: U.a, organizationId: ORG, orgUnitId: null, workspaceId: W1, homeWorkspaceId: W1, role: 'SUPER_ADMIN', status: 'ACTIVE', email: 'a@e2e71.example.com', name: 'a' };
    const { POST } = await import('@/app/api/inbox/bulk/route');
    const call = (action: string, ids: string[]) =>
      POST(new Request('http://x/api/inbox/bulk', { method: 'POST', body: JSON.stringify({ action, ids }), headers: { 'content-type': 'application/json' } }), {});
    // ids must be cuids for the route's schema: make two real conversations
    const ids = ['cmkz71aaaaaaaaaaaaaaaaaaa', 'cmkz71bbbbbbbbbbbbbbbbbbb'];
    await seed(prisma, async (tx) => {
      for (const [i, id] of ids.entries()) {
        await tx.conversation.create({ data: { id, organizationId: ORG, workspaceId: W1, ownerId: U.a, contactId: 'e2e_ct71', recipientEmail: `r${i}@x.example.com`, subject: `r${i}`, emailProviderAccountId: 'e2e_acc71', status: i === 0 ? 'OPEN' : 'CLOSED', resolvedAt: i === 0 ? null : ago(2) } });
      }
    });
    try {
      const before = Date.now();
      expect((await call('resolve', ids)).status).toBe(200);
      const [open, closed] = await Promise.all(ids.map((id) => prisma.conversation.findUniqueOrThrow({ where: { id } })));
      expect(open!.status).toBe('RESOLVED');
      expect(open!.resolvedAt!.getTime()).toBeGreaterThanOrEqual(before - 1000);
      expect(closed!.status).toBe('CLOSED'); // already closed: untouched, keeps its own time
      expect(closed!.resolvedAt!.getTime()).toBe(ago(2).getTime());

      expect((await call('reopen', ids)).status).toBe(200);
      const after = await prisma.conversation.findMany({ where: { id: { in: ids } } });
      expect(after.every((c) => c.status === 'OPEN' && c.resolvedAt === null)).toBe(true);
    } finally {
      await prisma.conversation.deleteMany({ where: { id: { in: ids } } });
    }
  });
});
