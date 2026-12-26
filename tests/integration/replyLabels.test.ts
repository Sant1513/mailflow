import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { hasScratch, resetAll, scratchPrisma } from './scratchDb';
import { seedConversation, seedWorld, type World } from '../metrics/seed';

/**
 * A person's check of the AI's reply label, and the accuracy page that counts the checks, on a real (scratch) Postgres.
 * The session is faked (the tests never mint a session for anybody real); the database and the routes are the real ones.
 *
 *   c1  NOT_INTERESTED 90%   rare, high-stakes: listed for a look
 *   c2  QUESTION 40%         unsure: listed for a look
 *   c3  QUESTION 95%         confident, common: not listed
 *   c4  QUESTION 95%         in the other workspace of the same organisation
 */
const session = vi.hoisted(() => ({ value: { userId: 'u', organizationId: 'o', workspaceId: 'w', role: 'ADMIN', orgUnitId: null as string | null, viewingAs: null as unknown } }));
vi.mock('@/lib/auth/session', async (orig) => ({
  ...(await orig<typeof import('@/lib/auth/session')>()),
  requireSession: vi.fn(async () => session.value),
  requireRole: vi.fn(async (allowed: string[]) => {
    const { ForbiddenError } = await import('@/lib/auth/session');
    if (!allowed.includes(session.value.role)) throw new ForbiddenError('no');
    return session.value;
  }),
}));
const auditCalls = vi.hoisted(() => ({ list: [] as { action: string; opts: any }[] }));
vi.mock('@/lib/audit/log', () => ({ audit: vi.fn(async (_s: unknown, action: string, opts: unknown) => { auditCalls.list.push({ action, opts }); }) }));

describe.skipIf(!hasScratch)('Reply label checks and accuracy (scratch database)', () => {
  let prisma: Awaited<ReturnType<typeof scratchPrisma>>;
  let w: World;
  let c1 = '';
  let c2 = '';
  let c3 = '';
  let c4 = '';
  let intent: typeof import('@/app/api/conversations/[id]/intent/route');
  let labels: typeof import('@/app/api/reply-labels/route');

  const post = (conversationId: string, body: unknown) =>
    intent.POST(new Request('http://x/api/conversations/x/intent', { method: 'POST', body: JSON.stringify(body), headers: { 'content-type': 'application/json' } }), { params: { id: conversationId } });
  const get = async () => (await labels.GET(new Request('http://x/api/reply-labels?days=90'), {})).json();
  const msg = (id: string) => prisma.conversationMessage.findUniqueOrThrow({ where: { id: `${id}_i1` } });

  beforeAll(async () => {
    prisma = await scratchPrisma();
    await resetAll(prisma);
    intent = await import('@/app/api/conversations/[id]/intent/route');
    labels = await import('@/app/api/reply-labels/route');
    w = await seedWorld(prisma);
    c1 = await seedConversation(prisma, w, { key: 'c1', status: 'OPEN', kind: 'human' });
    c2 = await seedConversation(prisma, w, { key: 'c2', status: 'OPEN', kind: 'human' });
    c3 = await seedConversation(prisma, w, { key: 'c3', status: 'OPEN', kind: 'human' });
    c4 = await seedConversation(prisma, w, { key: 'c4', status: 'OPEN', kind: 'human', workspaceId: w.ws2 });
    for (const [id, aiIntent, aiIntentConfidence] of [[c1, 'NOT_INTERESTED', 0.9], [c2, 'QUESTION', 0.4], [c3, 'QUESTION', 0.95], [c4, 'QUESTION', 0.95]] as const) {
      await prisma.conversationMessage.update({ where: { id: `${id}_i1` }, data: { aiIntent, aiIntentConfidence } });
    }
  }, 120_000);

  afterAll(async () => {
    await w?.cleanup();
    await prisma?.$disconnect();
  });

  beforeEach(() => {
    auditCalls.list.length = 0;
    session.value = { userId: w.userId, organizationId: w.orgId, workspaceId: w.ws, role: 'ADMIN', orgUnitId: null, viewingAs: null };
  });

  it('counts every labelled reply and lists the high-stakes and unsure ones nobody has checked (a Super Admin sees the whole organisation)', async () => {
    session.value = { ...session.value, role: 'SUPER_ADMIN' };
    const j = await get();
    expect(Object.fromEntries(j.rows.map((r: any) => [r.label, [r.total, r.reviewed, r.unsure]]))).toEqual({ QUESTION: [3, 0, 1], NOT_INTERESTED: [1, 0, 0] });
    expect(j.check.map((m: any) => m.id).sort()).toEqual([`${c1}_i1`, `${c2}_i1`].sort());
  });

  it('refuses the accuracy page to someone who is not an admin, and to an admin without a team', async () => {
    session.value = { ...session.value, role: 'OPERATOR' };
    expect((await labels.GET(new Request('http://x/api/reply-labels'), {})).status).toBe(403);
    session.value = { ...session.value, role: 'ADMIN', orgUnitId: null };
    expect((await labels.GET(new Request('http://x/api/reply-labels'), {})).status).toBe(403);
  });

  it('stores a "wrong" check beside the AI label, never over it, and audits it', async () => {
    const res = await post(c1, { messageId: `${c1}_i1`, intent: 'INTERESTED' });
    expect(res.status).toBe(200);
    const m = await msg(c1);
    expect([m.aiIntent, m.aiIntentFixed, m.aiIntentFixedById]).toEqual(['NOT_INTERESTED', 'INTERESTED', w.userId]);
    expect(m.aiIntentFixedAt).toBeInstanceOf(Date);
    expect(auditCalls.list).toHaveLength(1);
    expect(auditCalls.list[0]).toMatchObject({ action: 'REPLY_LABEL_CHECK', opts: { targetId: `${c1}_i1`, metadata: { ai: 'NOT_INTERESTED', now: 'INTERESTED', verdict: 'wrong' } } });
  });

  it('counts the check: that label was wrong once in one check, and the reply leaves the "worth a look" list', async () => {
    session.value = { ...session.value, role: 'SUPER_ADMIN' };
    const j = await get();
    const row = j.rows.find((r: any) => r.label === 'NOT_INTERESTED');
    expect(row).toMatchObject({ total: 1, reviewed: 1, wrong: 1, wrongPct: 100 });
    expect(j.check.map((m: any) => m.id)).toEqual([`${c2}_i1`]);
  });

  it('records "right" as the same label, and takes a check back with null', async () => {
    expect((await post(c2, { messageId: `${c2}_i1`, intent: 'QUESTION' })).status).toBe(200);
    expect((await msg(c2)).aiIntentFixed).toBe('QUESTION');
    expect(auditCalls.list.at(-1)!.opts.metadata.verdict).toBe('right');
    expect((await post(c2, { messageId: `${c2}_i1`, intent: null })).status).toBe(200);
    const m = await msg(c2);
    expect([m.aiIntentFixed, m.aiIntentFixedById, m.aiIntentFixedAt]).toEqual([null, null, null]);
    expect(auditCalls.list.at(-1)!.opts.metadata.verdict).toBe('cleared');
  });

  it('refuses a label that does not exist, a message from another conversation, and a conversation the person has no access to', async () => {
    expect((await post(c3, { messageId: `${c3}_i1`, intent: 'MAYBE' })).status).toBe(400);
    expect((await post(c3, { messageId: `${c1}_i1`, intent: 'QUESTION' })).status).toBe(404);
    expect((await post(c3, { messageId: `${c3}_o1`, intent: 'QUESTION' })).status).toBe(404); // our own outbound message
    expect((await post(c4, { messageId: `${c4}_i1`, intent: 'QUESTION' })).status).toBe(403); // another workspace, not shared with this admin
    expect((await msg(c3)).aiIntentFixed).toBeNull();
    expect((await msg(c4)).aiIntentFixed).toBeNull();
  });

  it('does not let a Viewer check labels', async () => {
    session.value = { ...session.value, role: 'VIEWER' };
    expect((await post(c3, { messageId: `${c3}_i1`, intent: 'QUESTION' })).status).toBe(403);
    expect((await msg(c3)).aiIntentFixed).toBeNull();
  });
});
