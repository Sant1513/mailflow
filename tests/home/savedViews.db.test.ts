import { afterAll, beforeAll, expect, it } from 'vitest';
import { describeDb } from './db';
import { seedWorld, type World } from './seed';

/** The atomic write of one person's views: other people's views and every other setting stay as they were. */
describeDb('Saved views storage on a scratch database', () => {
  let w: World;
  let prisma: typeof import('@/lib/db/client')['prisma'];
  let sv: typeof import('@/lib/home/savedViews');
  let org: typeof import('@/lib/settings/org');
  const view = (id: string, name: string) => ({ id, name, path: '/home', query: 'days=7', createdAt: '2026-12-14T10:00:00.000Z' });

  beforeAll(async () => {
    ({ prisma } = await import('@/lib/db/client'));
    sv = await import('@/lib/home/savedViews');
    org = await import('@/lib/settings/org');
    w = await seedWorld(prisma);
  }, 60_000);
  afterAll(async () => {
    await w?.cleanup();
    await prisma?.$disconnect();
  }, 60_000);

  it('writes the first view when the organisation has no settings row yet', async () => {
    expect(await sv.getViews(w.orgId, w.users.admin)).toEqual([]);
    await sv.writeViews(w.orgId, w.users.admin, [view('v1', 'Weekly')]);
    expect(await sv.getViews(w.orgId, w.users.admin)).toEqual([view('v1', 'Weekly')]);
  });

  it('keeps each person\'s list apart and leaves the other settings alone', async () => {
    await org.updateOrgSettings(w.orgId, { digest: { unansweredAfterHours: 12 } }, w.users.superAdmin);
    await sv.writeViews(w.orgId, w.users.operator, [view('v2', 'Mine')]);
    const settings = await org.getOrgSettings(w.orgId);
    expect(settings.digest.unansweredAfterHours).toBe(12);
    expect(settings.savedViews[w.users.admin]).toEqual([view('v1', 'Weekly')]);
    expect(settings.savedViews[w.users.operator]).toEqual([view('v2', 'Mine')]);
  });

  it('a settings save afterwards does not drop the views', async () => {
    await org.updateOrgSettings(w.orgId, { digest: { unansweredAfterHours: 6 } }, w.users.superAdmin);
    const settings = await org.getOrgSettings(w.orgId);
    expect(Object.keys(settings.savedViews).sort()).toEqual([w.users.admin, w.users.operator].sort());
    expect(settings.digest.unansweredAfterHours).toBe(6);
  });

  it('deleting empties only that person\'s list', async () => {
    await sv.writeViews(w.orgId, w.users.admin, []);
    expect(await sv.getViews(w.orgId, w.users.admin)).toEqual([]);
    expect(await sv.getViews(w.orgId, w.users.operator)).toEqual([view('v2', 'Mine')]);
  });

  it('two people saving at the same moment both keep their views', async () => {
    await Promise.all([
      sv.writeViews(w.orgId, w.users.admin, [view('a1', 'A')]),
      sv.writeViews(w.orgId, w.users.operator2, [view('b1', 'B')]),
      sv.writeViews(w.orgId, w.users.superAdmin, [view('c1', 'C')]),
    ]);
    expect((await sv.getViews(w.orgId, w.users.admin))[0]?.id).toBe('a1');
    expect((await sv.getViews(w.orgId, w.users.operator2))[0]?.id).toBe('b1');
    expect((await sv.getViews(w.orgId, w.users.superAdmin))[0]?.id).toBe('c1');
    expect((await sv.getViews(w.orgId, w.users.operator))[0]?.id).toBe('v2');
  });
});
