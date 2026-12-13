import { beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * Package A, item 0.8: ADM-14 (suppression add / remove leave a trail), ADM-15 (the ip column is filled),
 * ADM-16 (the audit page's filters narrow each other and use India days).
 */

const db = vi.hoisted(() => ({
  auditLog: { create: vi.fn(async () => ({})), findMany: vi.fn(async () => []), count: vi.fn(async () => 0), groupBy: vi.fn(async () => []) },
  workspaceMember: { findMany: vi.fn(async () => [{ userId: 'u-in-w' }, { userId: 'u2' }]) },
  user: { findMany: vi.fn(async () => []) },
  workspace: { findMany: vi.fn(async () => []) },
  emailSuppression: {
    upsert: vi.fn(async () => ({ id: 'sup1', email: 'x@y.com', reason: 'UNSUBSCRIBED', source: 'MANUAL', detail: null, createdAt: new Date() })),
    findFirst: vi.fn(),
    deleteMany: vi.fn(),
  },
}));
vi.mock('@/lib/db/client', () => ({ prisma: db }));

const hdrs = vi.hoisted(() => ({ value: null as null | Record<string, string> }));
vi.mock('next/headers', () => ({
  headers: () => {
    if (!hdrs.value) throw new Error('headers was called outside a request scope');
    const h = hdrs.value;
    return { get: (n: string) => h[n.toLowerCase()] ?? null };
  },
}));

const session = vi.hoisted(() => ({ userId: 'u1', organizationId: 'o1', workspaceId: 'w1', role: 'SUPER_ADMIN', viewingAs: null }));
vi.mock('@/lib/auth/session', () => ({ requireSession: vi.fn(async () => session), requireRole: vi.fn(async () => session) }));
vi.mock('@/lib/permissions/workspace', () => ({ requireCanWrite: vi.fn(), resolveWorkspaceId: vi.fn(async () => 'w1') }));
vi.mock('@/lib/suppressions/scope', () => ({
  SHARED_REASONS: ['BOUNCED', 'COMPLAINT'],
  orgWorkspaceIds: vi.fn(async () => ['w1', 'w2']),
  visibleToWorkspace: vi.fn(async () => ({})),
}));

import { clientIpFrom } from '@/lib/audit/clientIp';
import { audit } from '@/lib/audit/log';
const logs = await import('@/app/api/admin/audit-logs/route');
const supp = await import('@/app/api/suppressions/route');

beforeEach(() => {
  vi.clearAllMocks();
  hdrs.value = null;
});

describe('clientIpFrom', () => {
  const from = (h: Record<string, string>) => clientIpFrom((n) => h[n] ?? null);
  it('takes the first hop of X-Forwarded-For, then X-Real-IP, and drops a port', () => {
    expect(from({ 'x-forwarded-for': '49.36.1.2, 76.76.21.21' })).toBe('49.36.1.2');
    expect(from({ 'x-real-ip': '49.36.1.2' })).toBe('49.36.1.2');
    expect(from({ 'x-forwarded-for': '49.36.1.2:51234' })).toBe('49.36.1.2');
    expect(from({ 'x-forwarded-for': '2401:4900:1::7' })).toBe('2401:4900:1::7');
  });
  it('returns null for nothing or for text that is not an address', () => {
    expect(from({})).toBeNull();
    expect(from({ 'x-forwarded-for': '<script>alert(1)</script>' })).toBeNull();
  });
});

describe('audit() fills ip (ADM-15)', () => {
  it('records the caller address inside a request', async () => {
    hdrs.value = { 'x-forwarded-for': '49.36.1.2' };
    await audit(session as never, 'TEST_ACTION');
    expect((db.auditLog.create.mock.calls[0] as unknown as [{ data: any }])[0].data.ip).toBe('49.36.1.2');
  });
  it('writes null (and does not fail) from a cron or script with no request', async () => {
    await audit({ organizationId: 'o1' }, 'CRON_ACTION');
    expect((db.auditLog.create.mock.calls[0] as unknown as [{ data: any }])[0].data.ip).toBeNull();
  });
});

describe('Audit logs filters (ADM-16)', () => {
  const get = (qs: string) => logs.GET(new Request(`http://x/api/admin/audit-logs?${qs}`), {} as never);
  const whereOf = () => (db.auditLog.findMany.mock.calls[0] as unknown as [{ where: any }])[0].where;

  it('actor + workspace both apply: the workspace no longer overwrites the actor', async () => {
    await get('actorId=u-in-w&workspaceId=w1');
    const and = whereOf().AND as any[];
    expect(and).toContainEqual({ actorId: 'u-in-w' });
    expect(and).toContainEqual({ actorId: { in: ['u-in-w', 'u2'] } });
    expect(whereOf().organizationId).toBe('o1');
  });
  it('only members of this organisation\'s workspace count', async () => {
    await get('workspaceId=w9');
    expect((db.workspaceMember.findMany.mock.calls[0] as unknown as [{ where: any }])[0].where).toEqual({ workspaceId: 'w9', workspace: { organizationId: 'o1' } });
  });
  it('dates are India days with the To day in full, whatever the server clock', async () => {
    await get('from=2026-12-01&to=2026-12-07');
    const range = (whereOf().AND as any[]).find((c) => c.createdAt).createdAt;
    expect(range.gte.toISOString()).toBe('2026-11-30T18:30:00.000Z'); // 1 Dec 00:00 IST
    expect(range.lt.toISOString()).toBe('2026-12-07T18:30:00.000Z'); // up to 8 Dec 00:00 IST
  });
  it('"system" means no actor, and combines with the other filters', async () => {
    await get('actorId=system&action=SUPPRESSION');
    const and = whereOf().AND as any[];
    expect(and).toContainEqual({ actorId: null });
    expect(and).toContainEqual({ action: { contains: 'SUPPRESSION', mode: 'insensitive' } });
  });
  it('the default view hides housekeeping rows but every other filter still applies, and the hidden count uses the same filters (package F joined)', async () => {
    db.auditLog.count.mockResolvedValue(7);
    const body = await (await get('actorId=u-in-w&workspaceId=w1&page=2&meta=0')).json();
    const where = whereOf();
    expect(where.action).toEqual({ notIn: expect.any(Array) });
    expect(where.AND).toContainEqual({ actorId: 'u-in-w' });
    // the housekeeping count keeps the actor and workspace filters and swaps only the action filter
    const hiddenWhere = (db.auditLog.count.mock.calls[1] as unknown as [{ where: any }])[0].where;
    expect(hiddenWhere.action).toEqual({ in: expect.any(Array) });
    expect(hiddenWhere.AND).toEqual(where.AND);
    // a later page (meta=0) still says how many rows are hidden
    expect(body.hidden).toBe(7);
    expect(body.meta).toBeUndefined();
  });
  it('typing an action shows exactly that action, even a housekeeping one', async () => {
    await get('action=GMAIL_SYNC');
    const where = whereOf();
    expect(where.action).toBeUndefined();
    expect((where.AND as any[])).toContainEqual({ action: { contains: 'GMAIL_SYNC', mode: 'insensitive' } });
  });
  it('the dropdown lists are loaded once, not on every page turn', async () => {
    const first = await (await get('page=1')).json();
    expect(first.meta).toBeDefined();
    db.user.findMany.mockClear();
    const next = await (await get('page=2&meta=0')).json();
    expect(next.meta).toBeUndefined();
    expect(db.user.findMany).not.toHaveBeenCalled();
  });
});

describe('Suppression changes are audited (ADM-14)', () => {
  it('adding one writes SUPPRESSION_ADD with the address and reason', async () => {
    await supp.POST(new Request('http://x/api/suppressions', { method: 'POST', body: JSON.stringify({ email: 'X@y.com', reason: 'UNSUBSCRIBED' }) }), {} as never);
    const data = (db.auditLog.create.mock.calls[0] as unknown as [{ data: any }])[0].data;
    expect(data.action).toBe('SUPPRESSION_ADD');
    expect(data.targetId).toBe('sup1');
    expect(data.metadata).toMatchObject({ email: 'x@y.com', reason: 'UNSUBSCRIBED', workspaceId: 'w1' });
  });
  it('removing an org-wide bounce writes SUPPRESSION_REMOVE saying it was org-wide', async () => {
    db.emailSuppression.findFirst.mockResolvedValue({ id: 'sup2', email: 'gone@x.com', reason: 'BOUNCED' });
    db.emailSuppression.deleteMany.mockResolvedValue({ count: 2 });
    await supp.DELETE(new Request('http://x/api/suppressions?id=sup2', { method: 'DELETE' }), {} as never);
    const data = (db.auditLog.create.mock.calls[0] as unknown as [{ data: any }])[0].data;
    expect(data.action).toBe('SUPPRESSION_REMOVE');
    expect(data.metadata).toMatchObject({ email: 'gone@x.com', reason: 'BOUNCED', rowsRemoved: 2, orgWide: true });
  });
  it('removing an unsubscribe is audited too, and a delete that removed nothing is not', async () => {
    db.emailSuppression.findFirst.mockResolvedValue({ id: 'sup3', email: 'opt@x.com', reason: 'UNSUBSCRIBED' });
    db.emailSuppression.deleteMany.mockResolvedValue({ count: 1 });
    await supp.DELETE(new Request('http://x/api/suppressions?id=sup3', { method: 'DELETE' }), {} as never);
    expect((db.auditLog.create.mock.calls[0] as unknown as [{ data: any }])[0].data.metadata).toMatchObject({ reason: 'UNSUBSCRIBED', orgWide: false });
    db.auditLog.create.mockClear();
    db.emailSuppression.findFirst.mockResolvedValue(null);
    db.emailSuppression.deleteMany.mockResolvedValue({ count: 0 });
    await supp.DELETE(new Request('http://x/api/suppressions?id=nope', { method: 'DELETE' }), {} as never);
    expect(db.auditLog.create).not.toHaveBeenCalled();
  });
});
