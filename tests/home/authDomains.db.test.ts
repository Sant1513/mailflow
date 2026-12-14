import { afterAll, beforeAll, expect, it } from 'vitest';
import { describeDb } from './db';
import { seedWorld, type World } from './seed';

/** Which sending domains the SPF / DKIM / DMARC card (and its "check again" route) may look up: only those of the mailboxes in view. */
describeDb('sending domains in scope', () => {
  let w: World;
  let prisma: typeof import('@/lib/db/client')['prisma'];
  let authDomains: typeof import('@/lib/home/authDomains');
  const scopeOf = (role: 'SUPER_ADMIN' | 'ADMIN' | 'OPERATOR', workspaceId: string | null, userId: string) => ({ organizationId: w.orgId, workspaceId, userId, role: role as any });

  beforeAll(async () => {
    ({ prisma } = await import('@/lib/db/client'));
    authDomains = await import('@/lib/home/authDomains');
    w = await seedWorld(prisma);
    // The world's own domain has an underscore (a test tag): give the mailboxes real-looking domains.
    const set = (id: string, address: string) => prisma.emailProviderAccount.update({ where: { id }, data: { emailAddress: address } });
    await set(w.acc.a1, 'a1@one.example.com');
    await set(w.acc.a2, 'a2@ONE.example.com');
    await set(w.acc.expired, 'e@one.example.com');
    await set(w.acc.unread, 'u@bad_domain.example.com');
    await set(w.acc.b1, 'b1@two.example.com');
  });
  afterAll(async () => {
    await w.cleanup();
    await prisma.$disconnect();
  });

  it('the organisation sees every valid domain, most mailboxes first, lower-cased; an invalid one is left out', async () => {
    const d = await authDomains.sendingDomains(scopeOf('SUPER_ADMIN', null, w.users.superAdmin));
    expect(d).toEqual([
      { domain: 'one.example.com', mailboxes: 3 },
      { domain: 'two.example.com', mailboxes: 1 },
    ]);
  });

  it("an admin sees only their workspace's domains", async () => {
    const d = await authDomains.sendingDomains(scopeOf('ADMIN', w.ws1, w.users.admin));
    expect(d).toEqual([{ domain: 'one.example.com', mailboxes: 3 }]);
  });

  it('an operator sees only the domain of their own mailbox', async () => {
    const d = await authDomains.sendingDomains(scopeOf('OPERATOR', w.ws1, w.users.operator));
    expect(d).toEqual([{ domain: 'one.example.com', mailboxes: 1 }]);
    const none = await authDomains.sendingDomains(scopeOf('OPERATOR', w.ws1, w.users.operator2));
    expect(none).toEqual([]);
  });
});
