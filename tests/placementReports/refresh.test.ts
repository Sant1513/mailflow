import { beforeEach, describe, expect, it, vi } from 'vitest';
import { REQUIRED_HEADERS } from '@/lib/placementReports/etlRca/build';

/** The refresh from the Google Sheet: the lock, the two-minute pause, what is stored, and what a failure leaves alone. */
const db = {
  placementReportSource: { findUnique: vi.fn(), updateMany: vi.fn(), update: vi.fn(async () => ({})), findMany: vi.fn(async () => []) },
  placementReportSnapshot: { findFirst: vi.fn(), update: vi.fn(async () => ({})), create: vi.fn(async () => ({})), findMany: vi.fn(async (): Promise<unknown[]> => []), deleteMany: vi.fn() },
  placementReportDay: { findMany: vi.fn(async (): Promise<unknown[]> => []), upsert: vi.fn(async () => ({})), deleteMany: vi.fn() },
};
vi.mock('@/lib/db/client', () => ({ prisma: db }));
const tabsMock = vi.fn();
vi.mock('@/lib/placementReports/etlRca/read', () => ({ readEtlRcaTabs: tabsMock, ETL_RCA_TABS: [] }));
const sheetsMock = vi.fn(async () => ({}));
vi.mock('@/lib/sheets/sync', () => ({ sheetsClientFor: sheetsMock, explainSheetsError: (e: unknown) => `Google said: ${(e as Error).message}` }));

const { refreshReport, refreshIfStale, importHistoryDays, REFRESH_THROTTLE_MS, STALE_MS } = await import('@/lib/placementReports/refresh');

const NOW = new Date('2026-12-24T06:00:00Z');
const grid = (headers: readonly string[], rows: Record<string, string>[]) => [[...headers], ...rows.map((r) => headers.map((h) => r[h] ?? ''))];
const okTabs = () => ({
  etl: grid(REQUIRED_HEADERS.etl, [{ 'Epu ID': '1', Username: 'a', Course: 'C', 'Date Of Clearance': 'Tue, May 19, 2026', 'Pap Flag': 'Opportunity', Subrole: 'IIT', 'Tech Stack': 'PM', 'Total Recommendations': '10' }]),
  raw: grid(REQUIRED_HEADERS.raw, []), iit: grid(REQUIRED_HEADERS.iit, []), tickets: grid(REQUIRED_HEADERS.tickets, []),
});
const source = (over: Record<string, unknown> = {}) => ({ organizationId: 'o1', report: 'etl-rca', spreadsheetId: 'sheet1', accountId: 'acc1', lastRefreshAt: null, refreshingAt: null, ...over });

beforeEach(() => {
  vi.clearAllMocks();
  db.placementReportSource.findUnique.mockResolvedValue(source());
  db.placementReportSource.updateMany.mockResolvedValue({ count: 1 });
  db.placementReportSnapshot.findFirst.mockResolvedValue(null);
  tabsMock.mockResolvedValue(okTabs());
});

describe('refreshReport', () => {
  it('a report with no sheet connected is not refreshed', async () => {
    db.placementReportSource.findUnique.mockResolvedValue(null);
    expect(await refreshReport('o1', 'etl-rca', { now: NOW })).toMatchObject({ ok: false, skipped: 'not-connected' });
    expect(sheetsMock).not.toHaveBeenCalled();
  });

  it('reads the sheet, stores the data and today in the history, and clears the lock and the error', async () => {
    const res = await refreshReport('o1', 'etl-rca', { now: NOW });
    expect(res).toMatchObject({ ok: true, asOf: '2026-12-24', students: 1 });
    expect(sheetsMock).toHaveBeenCalledWith('acc1');
    expect(tabsMock).toHaveBeenCalledWith(expect.anything(), 'sheet1');
    expect(db.placementReportSnapshot.create).toHaveBeenCalledWith({ data: expect.objectContaining({ organizationId: 'o1', report: 'etl-rca', asOf: '2026-12-24', rows: 1, uploadedById: null }) });
    expect(db.placementReportDay.upsert).toHaveBeenCalledWith(expect.objectContaining({ where: { organizationId_report_day: { organizationId: 'o1', report: 'etl-rca', day: '2026-12-24' } }, create: expect.objectContaining({ data: { a: [10, 0, 0, 0, 0] } }) }));
    expect(db.placementReportSource.update).toHaveBeenCalledWith(expect.objectContaining({ data: { lastRefreshAt: NOW, lastError: null, refreshingAt: null } }));
  });

  it('replaces the newest stored file in place when it came from an earlier refresh, but never an upload by a person', async () => {
    db.placementReportSnapshot.findFirst.mockResolvedValue({ id: 'auto1', uploadedById: null });
    await refreshReport('o1', 'etl-rca', { now: NOW });
    expect(db.placementReportSnapshot.update).toHaveBeenCalledWith(expect.objectContaining({ where: { id: 'auto1' } }));
    expect(db.placementReportSnapshot.create).not.toHaveBeenCalled();
    vi.clearAllMocks();
    db.placementReportSource.findUnique.mockResolvedValue(source());
    db.placementReportSource.updateMany.mockResolvedValue({ count: 1 });
    tabsMock.mockResolvedValue(okTabs());
    db.placementReportSnapshot.findFirst.mockResolvedValue({ id: 'up1', uploadedById: 'u9' });
    await refreshReport('o1', 'etl-rca', { now: NOW });
    expect(db.placementReportSnapshot.create).toHaveBeenCalled();
    expect(db.placementReportSnapshot.update).not.toHaveBeenCalled();
  });

  it('a press within two minutes of the last refresh changes nothing; force overrides', async () => {
    db.placementReportSource.findUnique.mockResolvedValue(source({ lastRefreshAt: new Date(NOW.getTime() - REFRESH_THROTTLE_MS + 5000) }));
    expect(await refreshReport('o1', 'etl-rca', { now: NOW })).toMatchObject({ ok: true, skipped: 'fresh' });
    expect(sheetsMock).not.toHaveBeenCalled();
    expect(await refreshReport('o1', 'etl-rca', { now: NOW, force: true })).toMatchObject({ ok: true, asOf: '2026-12-24' });
  });

  it('two refreshes at once run one: the second finds the lock held', async () => {
    db.placementReportSource.updateMany.mockResolvedValue({ count: 0 });
    expect(await refreshReport('o1', 'etl-rca', { now: NOW })).toMatchObject({ ok: true, skipped: 'busy' });
    expect(sheetsMock).not.toHaveBeenCalled();
  });

  it('a failure keeps the data already shown, says why on the source, and frees the lock', async () => {
    tabsMock.mockRejectedValue(new Error('403'));
    const res = await refreshReport('o1', 'etl-rca', { now: NOW });
    expect(res).toMatchObject({ ok: false, error: 'Google said: 403' });
    expect(db.placementReportSnapshot.create).not.toHaveBeenCalled();
    expect(db.placementReportSnapshot.update).not.toHaveBeenCalled();
    expect(db.placementReportSource.update).toHaveBeenCalledWith(expect.objectContaining({ data: { lastError: 'Google said: 403', refreshingAt: null } }));
  });

  it('a sheet that now has no students stores nothing', async () => {
    tabsMock.mockResolvedValue({ ...okTabs(), etl: grid(REQUIRED_HEADERS.etl, []) });
    const res = await refreshReport('o1', 'etl-rca', { now: NOW });
    expect(res.ok).toBe(false);
    expect(res.error).toMatch(/no students/);
    expect(db.placementReportSnapshot.create).not.toHaveBeenCalled();
  });

  it('a renamed column is reported by name and nothing is stored', async () => {
    const t = okTabs();
    t.etl[0] = t.etl[0]!.map((h) => (h === 'Tech Stack' ? 'Stack' : h));
    tabsMock.mockResolvedValue(t);
    const res = await refreshReport('o1', 'etl-rca', { now: NOW });
    expect(res).toMatchObject({ ok: false });
    expect(res.error).toMatch(/"Tech Stack"/);
    expect(db.placementReportDay.upsert).not.toHaveBeenCalled();
  });
});

describe('refreshIfStale', () => {
  it('refreshes only when the last refresh is older than the backstop', async () => {
    db.placementReportSource.findUnique.mockResolvedValueOnce({ lastRefreshAt: new Date(NOW.getTime() - 60_000) });
    await refreshIfStale('o1', 'etl-rca', NOW);
    expect(sheetsMock).not.toHaveBeenCalled();
    db.placementReportSource.findUnique.mockResolvedValueOnce({ lastRefreshAt: new Date(NOW.getTime() - STALE_MS - 60_000) }).mockResolvedValueOnce(source({ lastRefreshAt: new Date(NOW.getTime() - STALE_MS - 60_000) }));
    await refreshIfStale('o1', 'etl-rca', NOW);
    expect(sheetsMock).toHaveBeenCalled();
  });
  it('does nothing for a report with no sheet connected', async () => {
    db.placementReportSource.findUnique.mockResolvedValueOnce(null);
    await refreshIfStale('o1', 'etl-rca', NOW);
    expect(sheetsMock).not.toHaveBeenCalled();
  });
});

describe('importHistoryDays', () => {
  it('stores each day, replacing one already there', async () => {
    expect(await importHistoryDays('o1', 'etl-rca', { '2026-11-11': { a: [1, 1, 1, 1, 0] }, '2026-11-12': { a: [2, 1, 1, 1, 0] } })).toBe(2);
    expect(db.placementReportDay.upsert).toHaveBeenCalledTimes(2);
  });
});
