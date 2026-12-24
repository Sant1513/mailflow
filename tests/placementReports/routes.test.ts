import { beforeEach, describe, expect, it, vi } from 'vitest';

/** The routes behind the Data page and the schedule: who may connect a sheet, who may refresh, what a history import accepts, who may run the cron. */
const db = {
  placementReportAccess: { findUnique: vi.fn(), findMany: vi.fn(async () => []) },
  placementReportSource: { findUnique: vi.fn(), upsert: vi.fn(), deleteMany: vi.fn() },
  emailProviderAccount: { findMany: vi.fn(async (): Promise<unknown[]> => []), findUnique: vi.fn() },
};
vi.mock('@/lib/db/client', () => ({ prisma: db }));
const auditMock = vi.fn(async () => undefined);
vi.mock('@/lib/audit/log', () => ({ audit: auditMock }));
const refresh = { refreshReport: vi.fn(async () => ({ ok: true, asOf: '2026-12-24', students: 5 })), importHistoryDays: vi.fn(async (_o: string, _s: string, d: Record<string, unknown>) => Object.keys(d).length), refreshAllReports: vi.fn(async () => [{ report: 'etl-rca', organizationId: 'o1', result: { ok: true } }]), refreshIfStale: vi.fn(async () => undefined) };
vi.mock('@/lib/placementReports/refresh', () => refresh);
vi.mock('@/lib/sheets/sync', () => ({
  hasSheetsScope: (s: string | null) => (s ?? '').includes('spreadsheets'),
  inspectSpreadsheet: vi.fn(async () => ({ title: 'Placement sheet', tabs: ['ETL RCA', 'Raw Sheet', 'ETL - IIT', 'Tickets Dump'] })),
  explainSheetsError: (e: unknown) => (e as Error).message,
}));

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

const source = await import('@/app/api/placement-reports/[slug]/source/route');
const refreshRoute = await import('@/app/api/placement-reports/[slug]/refresh/route');
const history = await import('@/app/api/placement-reports/[slug]/history/route');
const cron = await import('@/app/api/cron/placement-reports/route');

const person = (role: string): Sess => ({ userId: `u-${role}`, organizationId: 'o1', workspaceId: 'w1', role, status: 'ACTIVE', name: role, email: `${role}@x.test` });
const ctx = { params: { slug: 'etl-rca' } };
const post = (body: unknown) => new Request('http://localhost/x', { method: 'POST', headers: { 'content-type': 'application/json' }, body: typeof body === 'string' ? body : JSON.stringify(body) });
const LINK = 'https://docs.google.com/spreadsheets/d/1AbCdEfGhIjKlMnOpQrStUvWxYz0123456789abcdefg/edit';

beforeEach(() => {
  vi.clearAllMocks();
  who.s = null;
  db.placementReportAccess.findUnique.mockResolvedValue(null);
  db.placementReportSource.findUnique.mockResolvedValue(null);
  db.emailProviderAccount.findUnique.mockResolvedValue({ id: 'acc1', organizationId: 'o1', scope: 'gmail https://www.googleapis.com/auth/spreadsheets', status: 'CONNECTED', emailAddress: 'a@x.test' });
});

describe('connecting a sheet', () => {
  it('only a Super Admin: everyone else, even with Placement Reports switched on, gets 403', async () => {
    who.s = person('ADMIN');
    db.placementReportAccess.findUnique.mockResolvedValue({ id: 'x' });
    expect((await source.GET(new Request('http://localhost/x'), ctx)).status).toBe(403);
    expect((await source.POST(post({ url: LINK, accountId: 'acc1' }), ctx)).status).toBe(403);
    expect((await source.DELETE(new Request('http://localhost/x', { method: 'DELETE' }), ctx)).status).toBe(403);
    expect(db.placementReportSource.upsert).not.toHaveBeenCalled();
  });
  it('a Super Admin connects a sheet with a connected Google account; it is read once and audited', async () => {
    who.s = person('SUPER_ADMIN');
    const res = await source.POST(post({ url: LINK, accountId: 'acc1' }), ctx);
    expect(res.status).toBe(200);
    expect(db.placementReportSource.upsert).toHaveBeenCalledWith(expect.objectContaining({ create: expect.objectContaining({ organizationId: 'o1', report: 'etl-rca', spreadsheetId: '1AbCdEfGhIjKlMnOpQrStUvWxYz0123456789abcdefg', accountId: 'acc1' }) }));
    expect(refresh.refreshReport).toHaveBeenCalledWith('o1', 'etl-rca', { force: true });
    expect(auditMock).toHaveBeenCalledWith(who.s, 'PLACEMENT_REPORT_SOURCE_CONNECTED', expect.anything());
  });
  it('refuses a link that is not a sheet, another company\'s account, an account without Sheets access, and a sheet missing a tab', async () => {
    who.s = person('SUPER_ADMIN');
    expect((await source.POST(post({ url: 'https://example.com/x', accountId: 'acc1' }), ctx)).status).toBe(400);
    db.emailProviderAccount.findUnique.mockResolvedValueOnce({ id: 'acc1', organizationId: 'o2', scope: 'spreadsheets', status: 'CONNECTED' });
    expect((await source.POST(post({ url: LINK, accountId: 'acc1' }), ctx)).status).toBe(404);
    db.emailProviderAccount.findUnique.mockResolvedValueOnce({ id: 'acc1', organizationId: 'o1', scope: 'gmail only', status: 'CONNECTED' });
    expect((await source.POST(post({ url: LINK, accountId: 'acc1' }), ctx)).status).toBe(409);
    const sync = await import('@/lib/sheets/sync');
    vi.mocked(sync.inspectSpreadsheet).mockResolvedValueOnce({ title: 'x', tabs: ['ETL RCA'], tab: '', headers: [], rowCount: 0 });
    const res = await source.POST(post({ url: LINK, accountId: 'acc1' }), ctx);
    expect(res.status).toBe(400);
    expect((await res.json()).error).toMatch(/no tab named "Raw Sheet"/);
    expect(db.placementReportSource.upsert).not.toHaveBeenCalled();
  });
  it('lists only the Google accounts that have Sheets access', async () => {
    who.s = person('SUPER_ADMIN');
    db.emailProviderAccount.findMany.mockResolvedValue([
      { id: 'a1', emailAddress: 'with@x.test', scope: 'spreadsheets', user: { name: 'Ann', email: 'ann@x.test' } },
      { id: 'a2', emailAddress: 'without@x.test', scope: 'gmail', user: { name: 'Bo', email: 'bo@x.test' } },
    ]);
    const body = await (await source.GET(new Request('http://localhost/x'), ctx)).json();
    expect(body.accounts).toEqual([{ id: 'a1', email: 'with@x.test', owner: 'Ann' }]);
  });
});

describe('refreshing on demand', () => {
  it('signed out 401; no access 403; with access it runs the refresh for their own company', async () => {
    expect((await refreshRoute.POST(post({}), ctx)).status).toBe(401);
    who.s = person('OPERATOR');
    expect((await refreshRoute.POST(post({}), ctx)).status).toBe(403);
    expect(refresh.refreshReport).not.toHaveBeenCalled();
    db.placementReportAccess.findUnique.mockResolvedValue({ id: 'x' });
    expect((await refreshRoute.POST(post({}), ctx)).status).toBe(200);
    expect(refresh.refreshReport).toHaveBeenCalledWith('o1', 'etl-rca');
  });
});

describe('importing history', () => {
  const day = { a: [1, 2, 3, 4, 1] };
  it('only a Super Admin', async () => {
    who.s = person('ADMIN');
    db.placementReportAccess.findUnique.mockResolvedValue({ id: 'x' });
    expect((await history.POST(post({ days: { '2026-11-11': day } }), ctx)).status).toBe(403);
  });
  it('stores valid days and audits it', async () => {
    who.s = person('SUPER_ADMIN');
    const res = await history.POST(post({ days: { '2026-11-11': day, '2026-11-12': day } }), ctx);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ imported: 2 });
    expect(refresh.importHistoryDays).toHaveBeenCalledWith('o1', 'etl-rca', expect.objectContaining({ '2026-11-11': day }));
    expect(auditMock).toHaveBeenCalledWith(who.s, 'PLACEMENT_REPORT_HISTORY_IMPORTED', expect.anything());
  });
  it('refuses a file that is not history, with words, and stores nothing', async () => {
    who.s = person('SUPER_ADMIN');
    const bad: unknown[] = ['not json', {}, { days: [] }, { days: {} }, { days: { yesterday: day } }, { days: { '2026-11-11': { a: [1, 2, 3] } } }, { days: { '2026-11-11': { a: [1, 2, 3, 4, 9] } } }, { days: { '2026-11-11': { a: [1, 2, 3, 4, -1] } } }, { days: { '2026-11-11': [1] } }];
    for (const b of bad) {
      const res = await history.POST(post(b), ctx);
      expect(res.status, JSON.stringify(b)).toBe(400);
      expect((await res.json()).error).toBeTruthy();
    }
    expect(refresh.importHistoryDays).not.toHaveBeenCalled();
  });
});

describe('the scheduled job', () => {
  it('needs the cron secret in production and refreshes every connected report with it', async () => {
    const env = process.env as Record<string, string | undefined>;
    const saved = { s: env.CRON_SECRET, n: env.NODE_ENV };
    env.CRON_SECRET = 's3cret';
    env.NODE_ENV = 'production';
    try {
      expect((await cron.GET(new Request('http://localhost/x'))).status).toBe(401);
      expect((await cron.GET(new Request('http://localhost/x', { headers: { authorization: 'Bearer wrong' } }))).status).toBe(401);
      expect(refresh.refreshAllReports).not.toHaveBeenCalled();
      const ok = await cron.GET(new Request('http://localhost/x', { headers: { authorization: 'Bearer s3cret' } }));
      expect(ok.status).toBe(200);
      expect(refresh.refreshAllReports).toHaveBeenCalledTimes(1);
    } finally {
      env.CRON_SECRET = saved.s;
      env.NODE_ENV = saved.n;
    }
  });
});
