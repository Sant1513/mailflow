import { beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * Who may open Placement Reports and who may upload its data. Checked on the server by every page and API route, so this runs through the
 * real route handlers with a mocked database and session: a hidden menu is not protection.
 */
const db = {
  placementReportAccess: { findUnique: vi.fn(), findMany: vi.fn(async () => []), upsert: vi.fn(), deleteMany: vi.fn() },
  placementReportSnapshot: { findFirst: vi.fn(), findMany: vi.fn(async (): Promise<unknown[]> => []), create: vi.fn(), deleteMany: vi.fn() },
  placementReportSource: { findUnique: vi.fn(async () => null) },
  user: { findUnique: vi.fn(), findMany: vi.fn(async () => []) },
};
vi.mock('@/lib/db/client', () => ({ prisma: db }));
const auditMock = vi.fn(async () => undefined);
vi.mock('@/lib/audit/log', () => ({ audit: auditMock }));

type Sess = { userId: string; organizationId: string; workspaceId: string | null; role: string; status: string; name: string; email: string; viewingAs?: object };
const who: { s: Sess | null } = { s: null };
vi.mock('@/lib/auth/session', async () => {
  class UnauthorizedError extends Error { status = 401; }
  class ForbiddenError extends Error { status = 403; }
  class OrgLockedError extends Error { status = 402; }
  const requireSession = async () => { if (!who.s) throw new UnauthorizedError('Not signed in'); return who.s; };
  const requireRole = async (roles: string[]) => { const s = await requireSession(); if (!roles.includes(s.role)) throw new ForbiddenError('Not permitted'); return s; };
  return { requireSession, requireRole, UnauthorizedError, ForbiddenError, OrgLockedError, getOptionalSession: async () => who.s };
});

const access = await import('@/lib/placementReports/access');
const { parseSnapshot } = await import('@/lib/placementReports/snapshot');
const { GET: dataGet, POST: dataPost } = await import('@/app/api/placement-reports/[slug]/data/route');
const { PUT: accessPut } = await import('@/app/api/placement-reports/access/[userId]/route');

const person = (role: string, over: Partial<Sess> = {}): Sess => ({ userId: `u-${role}`, organizationId: 'o1', workspaceId: 'w1', role, status: 'ACTIVE', name: role, email: `${role}@x.test`, ...over });
const req = (method: string, body?: string) => new Request('http://localhost/api/placement-reports/x', { method, headers: { 'content-type': 'application/json' }, ...(body === undefined ? {} : { body }) });
const file = JSON.stringify({ asOf: '2026-12-24', students: [{ u: 'a1', stack: 'PM' }, { u: 'b2', stack: 'MERN' }], placed: [], weeks: [], weekly: [], iit: [] });

beforeEach(() => {
  vi.clearAllMocks();
  who.s = null;
  db.placementReportAccess.findUnique.mockResolvedValue(null);
  db.placementReportSnapshot.findFirst.mockResolvedValue(null);
  db.placementReportSnapshot.findMany.mockResolvedValue([]);
});

describe('hasPlacementReportsAccess', () => {
  it('a Super Admin always has it, with no row needed', async () => {
    expect(await access.hasPlacementReportsAccess({ userId: 'a', role: 'SUPER_ADMIN', status: 'ACTIVE' })).toBe(true);
    expect(db.placementReportAccess.findUnique).not.toHaveBeenCalled();
  });
  it('an Admin, Operator or Viewer only with a row a Super Admin created', async () => {
    for (const role of ['ADMIN', 'OPERATOR', 'VIEWER']) {
      expect(await access.hasPlacementReportsAccess({ userId: 'b', role, status: 'ACTIVE' })).toBe(false);
      db.placementReportAccess.findUnique.mockResolvedValueOnce({ id: 'x' });
      expect(await access.hasPlacementReportsAccess({ userId: 'b', role, status: 'ACTIVE' })).toBe(true);
    }
  });
  it('a disabled or pending person never, whatever the role', async () => {
    for (const status of ['DISABLED', 'PENDING']) expect(await access.hasPlacementReportsAccess({ userId: 'a', role: 'SUPER_ADMIN', status })).toBe(false);
  });
});

describe('the report data', () => {
  it('signed out: 401; switched off: 403, and nothing is read', async () => {
    expect((await dataGet(req('GET'), { params: { slug: 'etl-rca' } })).status).toBe(401);
    who.s = person('ADMIN');
    expect((await dataGet(req('GET'), { params: { slug: 'etl-rca' } })).status).toBe(403);
    expect(db.placementReportSnapshot.findFirst).not.toHaveBeenCalled();
  });
  it('switched on: the newest file of their own company, never cached', async () => {
    who.s = person('VIEWER');
    db.placementReportAccess.findUnique.mockResolvedValue({ id: 'x' });
    db.placementReportSnapshot.findFirst.mockResolvedValue({ data: { asOf: '2026-12-24', students: [] } });
    const res = await dataGet(req('GET'), { params: { slug: 'etl-rca' } });
    expect(res.status).toBe(200);
    expect(res.headers.get('cache-control')).toBe('private, no-store');
    expect(db.placementReportSnapshot.findFirst).toHaveBeenCalledWith(expect.objectContaining({ where: { organizationId: 'o1', report: 'etl-rca' } }));
  });
  it('no upload yet: 404 with words; an unknown report: 404', async () => {
    who.s = person('SUPER_ADMIN');
    const none = await dataGet(req('GET'), { params: { slug: 'etl-rca' } });
    expect(none.status).toBe(404);
    expect((await none.json()).error).toMatch(/No data/);
    expect((await dataGet(req('GET'), { params: { slug: 'nope' } })).status).toBe(404);
  });
});

describe('uploading data', () => {
  it('only a Super Admin, and not while viewing as someone else', async () => {
    who.s = person('ADMIN');
    db.placementReportAccess.findUnique.mockResolvedValue({ id: 'x' });
    expect((await dataPost(req('POST', file), { params: { slug: 'etl-rca' } })).status).toBe(403);
    who.s = person('SUPER_ADMIN', { viewingAs: { workspaceId: 'w2' } });
    expect((await dataPost(req('POST', file), { params: { slug: 'etl-rca' } })).status).toBe(403);
    expect(db.placementReportSnapshot.create).not.toHaveBeenCalled();
  });
  it('a Super Admin stores it for their company, keeps five, and it is audited', async () => {
    who.s = person('SUPER_ADMIN');
    db.placementReportSnapshot.create.mockResolvedValue({ id: 's1', asOf: '2026-12-24', rows: 2, sizeBytes: file.length, createdAt: new Date() });
    db.placementReportSnapshot.findMany.mockResolvedValue([{ id: 'old6' }]);
    const res = await dataPost(req('POST', file), { params: { slug: 'etl-rca' } });
    expect(res.status).toBe(201);
    expect(db.placementReportSnapshot.create).toHaveBeenCalledWith(expect.objectContaining({ data: expect.objectContaining({ organizationId: 'o1', report: 'etl-rca', asOf: '2026-12-24', rows: 2 }) }));
    expect(db.placementReportSnapshot.findMany).toHaveBeenCalledWith(expect.objectContaining({ skip: 5 }));
    expect(db.placementReportSnapshot.deleteMany).toHaveBeenCalledWith({ where: { id: { in: ['old6'] } } });
    expect(auditMock).toHaveBeenCalledWith(who.s, 'PLACEMENT_REPORT_UPLOADED', expect.anything());
  });
  it('a file that is not the report data is refused with words, and nothing is stored', async () => {
    who.s = person('SUPER_ADMIN');
    for (const bad of ['not json', '[]', '{"students":[{"u":"a","stack":"PM"}]}', '{"asOf":"2026-12-24","students":[]}', '{"asOf":"2026-12-24","students":[{"stack":"PM"}]}']) {
      const res = await dataPost(req('POST', bad), { params: { slug: 'etl-rca' } });
      expect(res.status).toBe(400);
      expect((await res.json()).error).toBeTruthy();
    }
    expect(db.placementReportSnapshot.create).not.toHaveBeenCalled();
  });
  it('parseSnapshot counts the students and refuses a list field that is not a list', () => {
    expect(parseSnapshot(file)).toMatchObject({ asOf: '2026-12-24', rows: 2 });
    expect(() => parseSnapshot(JSON.stringify({ asOf: '2026-12-24', students: [{ u: 'a', stack: 'PM' }], placed: 'x' }))).toThrow(/list/);
  });
});

describe('the switch on the Users page', () => {
  it('only a Super Admin can flip it', async () => {
    who.s = person('ADMIN');
    expect((await accessPut(req('PUT', JSON.stringify({ enabled: true })), { params: { userId: 'u2' } })).status).toBe(403);
  });
  it('switches a person on and off in the same company, audited', async () => {
    who.s = person('SUPER_ADMIN');
    db.user.findUnique.mockResolvedValue({ id: 'u2', organizationId: 'o1', role: 'VIEWER' });
    expect((await accessPut(req('PUT', JSON.stringify({ enabled: true })), { params: { userId: 'u2' } })).status).toBe(200);
    expect(db.placementReportAccess.upsert).toHaveBeenCalled();
    expect((await accessPut(req('PUT', JSON.stringify({ enabled: false })), { params: { userId: 'u2' } })).status).toBe(200);
    expect(db.placementReportAccess.deleteMany).toHaveBeenCalledWith({ where: { userId: 'u2' } });
    expect(auditMock).toHaveBeenCalledWith(who.s, 'PLACEMENT_REPORTS_ACCESS_GRANTED', expect.anything());
    expect(auditMock).toHaveBeenCalledWith(who.s, 'PLACEMENT_REPORTS_ACCESS_REVOKED', expect.anything());
  });
  it('refuses another company, a Super Admin target, and a body that is not JSON', async () => {
    who.s = person('SUPER_ADMIN');
    db.user.findUnique.mockResolvedValueOnce({ id: 'u3', organizationId: 'o2', role: 'ADMIN' });
    expect((await accessPut(req('PUT', JSON.stringify({ enabled: true })), { params: { userId: 'u3' } })).status).toBe(404);
    db.user.findUnique.mockResolvedValueOnce({ id: 'u4', organizationId: 'o1', role: 'SUPER_ADMIN' });
    expect((await accessPut(req('PUT', JSON.stringify({ enabled: true })), { params: { userId: 'u4' } })).status).toBe(409);
    expect((await accessPut(req('PUT', 'nope'), { params: { userId: 'u2' } })).status).toBe(400);
  });
});
