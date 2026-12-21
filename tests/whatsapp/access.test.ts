import { beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * Who may use WhatsApp Sender (docs/whatsapp-sender/DESIGN.md, 7.5). The rule is checked on the server by every page and API route, so this
 * runs through the real route handlers with a mocked database and session: a hidden menu is not protection.
 */
const db = {
  whatsAppAccess: { findUnique: vi.fn(), findMany: vi.fn(async () => []), upsert: vi.fn(), deleteMany: vi.fn() },
  user: { findUnique: vi.fn() },
  whatsAppProvider: { upsert: vi.fn(), findUnique: vi.fn() },
};
vi.mock('@/lib/db/client', () => ({ prisma: db }));
const auditMock = vi.fn(async () => undefined);
vi.mock('@/lib/audit/log', () => ({ audit: auditMock }));

type Sess = { userId: string; organizationId: string; workspaceId: string | null; role: string; status: string; viewingAs?: object };
const who: { s: Sess | null } = { s: null };
vi.mock('@/lib/auth/session', async () => {
  class UnauthorizedError extends Error { status = 401; }
  class ForbiddenError extends Error { status = 403; }
  class OrgLockedError extends Error { status = 402; }
  const requireSession = async () => { if (!who.s) throw new UnauthorizedError('Not signed in'); return who.s; };
  const requireRole = async (roles: string[]) => { const s = await requireSession(); if (!roles.includes(s.role)) throw new ForbiddenError('Not permitted'); return s; };
  return { requireSession, requireRole, UnauthorizedError, ForbiddenError, OrgLockedError, getOptionalSession: async () => who.s };
});

const access = await import('@/lib/whatsapp/access');
const { GET: campaignsGet, POST: campaignsPost } = await import('@/app/api/whatsapp/campaigns/route');
const { GET: setupGet } = await import('@/app/api/whatsapp/setup/route');
const { POST: keyPost } = await import('@/app/api/whatsapp/setup/key/route');
const { PUT: accessPut } = await import('@/app/api/whatsapp/access/[userId]/route');

const person = (role: string, over: Partial<Sess> = {}): Sess => ({ userId: `u-${role}`, organizationId: 'o1', workspaceId: 'w1', role, status: 'ACTIVE', ...over });
const call = (handler: (req: Request, ctx: { params: Record<string, string> }) => Promise<Response>, body?: unknown, params: Record<string, string> = {}) =>
  handler(new Request('http://localhost/api/whatsapp/x', { method: body === undefined ? 'GET' : 'POST', headers: { 'content-type': 'application/json' }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) }), { params });

beforeEach(() => {
  vi.clearAllMocks();
  who.s = null;
  db.whatsAppAccess.findUnique.mockResolvedValue(null);
});

describe('hasWhatsAppAccess', () => {
  it('a Super Admin always has it, with no row needed', async () => {
    expect(await access.hasWhatsAppAccess({ userId: 'a', role: 'SUPER_ADMIN', status: 'ACTIVE' })).toBe(true);
    expect(db.whatsAppAccess.findUnique).not.toHaveBeenCalled();
  });
  it('an Admin or Operator only with a row a Super Admin created', async () => {
    for (const role of ['ADMIN', 'OPERATOR']) {
      expect(await access.hasWhatsAppAccess({ userId: 'b', role, status: 'ACTIVE' })).toBe(false);
      db.whatsAppAccess.findUnique.mockResolvedValueOnce({ id: 'x' });
      expect(await access.hasWhatsAppAccess({ userId: 'b', role, status: 'ACTIVE' })).toBe(true);
    }
  });
  it('a Viewer never, even with a row', async () => {
    db.whatsAppAccess.findUnique.mockResolvedValue({ id: 'x' });
    expect(await access.hasWhatsAppAccess({ userId: 'c', role: 'VIEWER', status: 'ACTIVE' })).toBe(false);
  });
  it('a disabled or pending person never, whatever the role', async () => {
    for (const status of ['DISABLED', 'PENDING']) expect(await access.hasWhatsAppAccess({ userId: 'a', role: 'SUPER_ADMIN', status })).toBe(false);
  });
});

describe('the routes refuse people it is not switched on for', () => {
  it('signed out: 401', async () => {
    expect((await call(campaignsGet)).status).toBe(401);
  });
  it('an Admin with no switch: 403 on reading and on creating', async () => {
    who.s = person('ADMIN');
    expect((await call(campaignsGet)).status).toBe(403);
    expect((await call(campaignsPost, { name: 'x' })).status).toBe(403);
  });
  it('a Viewer: 403', async () => {
    who.s = person('VIEWER');
    db.whatsAppAccess.findUnique.mockResolvedValue({ id: 'x' });
    expect((await call(campaignsGet)).status).toBe(403);
  });
  it('viewing as another user is read-only: writing is 403', async () => {
    who.s = person('SUPER_ADMIN', { viewingAs: { workspaceId: 'w2' } });
    expect((await call(campaignsPost, { name: 'x' })).status).toBe(403);
  });
  it('Setup is Super Admin only: an Admin who HAS the switch still gets 403 (the key can spend money)', async () => {
    who.s = person('ADMIN');
    db.whatsAppAccess.findUnique.mockResolvedValue({ id: 'x' });
    expect((await call(setupGet)).status).toBe(403);
    expect((await call(keyPost, { key: 'eyJfakeHeader123.fakePayload4567.fakeSig89' })).status).toBe(403);
    expect(db.whatsAppProvider.upsert).not.toHaveBeenCalled();
  });
});

describe('the Users-page switch', () => {
  beforeEach(() => {
    who.s = person('SUPER_ADMIN');
  });
  it('only a Super Admin can use it', async () => {
    who.s = person('ADMIN');
    expect((await call(accessPut, { enabled: true }, { userId: 'u9' })).status).toBe(403);
    expect(db.whatsAppAccess.upsert).not.toHaveBeenCalled();
  });
  it('switches an Operator on, audited, and off again', async () => {
    db.user.findUnique.mockResolvedValue({ id: 'u9', organizationId: 'o1', role: 'OPERATOR', email: 'p@example.com' });
    expect((await call(accessPut, { enabled: true }, { userId: 'u9' })).status).toBe(200);
    expect(db.whatsAppAccess.upsert).toHaveBeenCalledWith(expect.objectContaining({ where: { userId: 'u9' } }));
    expect(auditMock).toHaveBeenCalledWith(expect.anything(), 'WHATSAPP_ACCESS_GRANTED', expect.objectContaining({ targetId: 'u9' }));
    expect((await call(accessPut, { enabled: false }, { userId: 'u9' })).status).toBe(200);
    expect(db.whatsAppAccess.deleteMany).toHaveBeenCalledWith({ where: { userId: 'u9' } });
    expect(auditMock).toHaveBeenCalledWith(expect.anything(), 'WHATSAPP_ACCESS_REVOKED', expect.objectContaining({ targetId: 'u9' }));
  });
  it('a Super Admin and a Viewer are not switchable, and another company is 404', async () => {
    db.user.findUnique.mockResolvedValueOnce({ id: 'a', organizationId: 'o1', role: 'SUPER_ADMIN' });
    expect((await call(accessPut, { enabled: false }, { userId: 'a' })).status).toBe(409);
    db.user.findUnique.mockResolvedValueOnce({ id: 'v', organizationId: 'o1', role: 'VIEWER' });
    expect((await call(accessPut, { enabled: true }, { userId: 'v' })).status).toBe(409);
    db.user.findUnique.mockResolvedValueOnce({ id: 'z', organizationId: 'other', role: 'OPERATOR' });
    expect((await call(accessPut, { enabled: true }, { userId: 'z' })).status).toBe(404);
    expect(db.whatsAppAccess.upsert).not.toHaveBeenCalled();
  });
});

describe('sendScope', () => {
  const base = { userId: 'u', organizationId: 'o1', workspaceId: 'w1', homeWorkspaceId: 'w1', status: 'ACTIVE', email: 'e', name: 'n' } as const;
  it('a workspace sees its own sends; a Super Admin the whole company, unless viewing as one workspace', () => {
    expect(access.sendScope({ ...base, role: 'ADMIN' } as never)).toEqual({ organizationId: 'o1', workspaceId: 'w1' });
    expect(access.sendScope({ ...base, role: 'SUPER_ADMIN' } as never)).toEqual({ organizationId: 'o1' });
    expect(access.sendScope({ ...base, role: 'SUPER_ADMIN', workspaceId: 'w2', viewingAs: { workspaceId: 'w2' } } as never)).toEqual({ organizationId: 'o1', workspaceId: 'w2' });
  });
});
