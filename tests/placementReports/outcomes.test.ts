import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

/** Placement Outcomes: the builder (names and codes kept, contact details never), the Metabase reader, and the refresh (lock, pause, one company, failures). */
const db = {
  organization: { findMany: vi.fn(async (): Promise<unknown[]> => [{ id: 'o1' }]) },
  placementReportSource: { findMany: vi.fn(async (): Promise<unknown[]> => []), findUnique: vi.fn() },
  placementReportSnapshot: { findFirst: vi.fn(), update: vi.fn(async () => ({})), create: vi.fn(async () => ({})), findMany: vi.fn(async (): Promise<unknown[]> => []), deleteMany: vi.fn() },
};
vi.mock('@/lib/db/client', () => ({ prisma: db }));
vi.mock('@/lib/sheets/sync', () => ({ sheetsClientFor: vi.fn(), explainSheetsError: (e: unknown) => String(e) }));

const { buildOutcomes, missingColumns, OUTCOME_COLUMNS } = await import('@/lib/placementReports/outcomes/build');
const { metabaseConfig, readEtlPlacementUser } = await import('@/lib/placementReports/outcomes/metabase');
const { refreshOutcomes, refreshIfStale, refreshAllReports, outcomesStatus, outcomesFilePath, REFRESH_THROTTLE_MS, STALE_MS } = await import('@/lib/placementReports/refresh');
const { TabError } = await import('@/lib/placementReports/etlRca/build');

const NOW = new Date('2026-12-24T06:00:00Z');
const row = (over: Record<string, unknown> = {}) => ({
  Username: 'fw15_033', Name: 'Asha Rao', 'Placement Status': 'placed', 'Placement Sub Status': 'nan', 'Tech Stack': 'MERN', Subrole: 'MasaiStudent', 'Pap Flag': 'Old PAP',
  'Date Of Clearance': 'Wed, May 20, 2026, 17:45', 'Offer Letter Date': 'Tue, Jun 30, 2026, 06:25', 'Verbal Offer Date': '', 'Date Of Joining': 'Thu, Jul 9, 2026', 'Company Name': 'makemytrip',
  Ctc: '5', 'Ec Name': '', Pod: 'Pod-01', Email: 'asha@example.com', Mobile: '9999999999', 'Resume Link': 'https://x/y', ...over,
});

describe('buildOutcomes', () => {
  it('keeps the name and code and the placement columns, and drops contact details', () => {
    const d = buildOutcomes([row()], NOW);
    expect(d).toMatchObject({ asOf: '2026-12-24', source: 'metabase', episodes: 1 });
    expect(d.students[0]).toEqual({ u: 'fw15_033', n: 'Asha Rao', st: 'placed', stack: 'MERN', sb: 'MasaiStudent', pap: 'Old PAP', c: '2026-05-20', o: '2026-06-30', j: '2026-07-09', co: 'makemytrip', ctc: 5, pod: 'Pod-01' });
    const text = JSON.stringify(d);
    for (const secret of ['asha@example.com', '9999999999', 'https://x/y']) expect(text).not.toContain(secret);
  });
  it('treats "nan" as empty, an empty stack as Unmapped, and skips rows without a code or status', () => {
    const d = buildOutcomes([row({ 'Tech Stack': '' }), row({ Username: '' }), row({ 'Placement Status': '', Username: 'z' })], NOW);
    expect(d.students).toHaveLength(1);
    expect(d.students[0]).toMatchObject({ stack: 'Unmapped' });
    expect(d.students[0]).not.toHaveProperty('ss');
  });
  it('finds columns whatever their case or spacing', () => {
    const d = buildOutcomes([{ username: 'a', 'placement_status': 'available', 'tech stack': 'DA', 'DATE OF CLEARANCE': 'Wed, May 20, 2026, 17:45' }], NOW);
    expect(d.students[0]).toMatchObject({ u: 'a', st: 'available', stack: 'DA', c: '2026-05-20' });
  });
  it('says which column is missing, and refuses a table with no usable rows', () => {
    expect(missingColumns({ Username: 'a' })).toEqual(['Placement Status', 'Tech Stack', 'Date Of Clearance']);
    expect(() => buildOutcomes([{ Username: 'a' }], NOW)).toThrow(/no column named "Placement Status"/);
    expect(() => buildOutcomes([], NOW)).toThrow(TabError);
    expect(() => buildOutcomes([row({ Username: '' })], NOW)).toThrow(/no rows/);
  });
  it('never asks Metabase for a contact column', () => {
    for (const c of OUTCOME_COLUMNS) expect(c).not.toMatch(/email|mobile|link|user id/i);
  });
});

describe('metabaseConfig and readEtlPlacementUser', () => {
  it('needs an https address and a key', () => {
    expect(metabaseConfig({})).toBeNull();
    expect(metabaseConfig({ METABASE_URL: 'http://m.example.com', METABASE_API_KEY: 'k' })).toBeNull();
    expect(metabaseConfig({ METABASE_URL: 'https://m.example.com/', METABASE_API_KEY: ' k ' })).toEqual({ baseUrl: 'https://m.example.com', apiKey: 'k', tableId: 28653, databaseId: 34 });
    expect(metabaseConfig({ METABASE_URL: 'https://m.example.com', METABASE_API_KEY: 'k', METABASE_ETL_USER_TABLE_ID: '5', METABASE_DATABASE_ID: '2' })).toMatchObject({ tableId: 5, databaseId: 2 });
  });
  const cfg = { baseUrl: 'https://m.example.com', apiKey: 'secret-key', tableId: 28653, databaseId: 34 };
  const fields = [
    { id: 1, name: 'username', display_name: 'Username' }, { id: 2, name: 'name', display_name: 'Name' }, { id: 3, name: 'placement_status', display_name: 'Placement Status' },
    { id: 4, name: 'tech_stack', display_name: 'Tech Stack' }, { id: 5, name: 'date_of_clearance', display_name: 'Date Of Clearance' },
    { id: 6, name: 'email', display_name: 'Email' }, { id: 7, name: 'mobile', display_name: 'Mobile' }, { id: 8, name: 'resume_link', display_name: 'Resume Link' },
  ];
  const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

  it('reads the metadata, asks only for the needed columns, and sends the key as a header', async () => {
    const calls: { url: string; init: RequestInit }[] = [];
    const fetchMock = vi.fn(async (url: string, init: RequestInit) => { calls.push({ url, init }); return url.includes('query_metadata') ? json({ fields }) : json([{ Username: 'a' }]); });
    const rows = await readEtlPlacementUser(cfg, fetchMock as unknown as typeof fetch);
    expect(rows).toEqual([{ Username: 'a' }]);
    expect(calls[0]!.url).toBe('https://m.example.com/api/table/28653/query_metadata');
    expect((calls[0]!.init.headers as Record<string, string>)['x-api-key']).toBe('secret-key');
    expect(calls[1]!.url).toBe('https://m.example.com/api/dataset/json');
    const sent = JSON.parse(decodeURIComponent(String(calls[1]!.init.body).replace(/^query=/, '')));
    expect(sent.query.fields).toEqual([['field', 1, null], ['field', 2, null], ['field', 3, null], ['field', 4, null], ['field', 5, null]]);
    expect(sent).toMatchObject({ database: 34, type: 'query' });
  });
  it('explains a refused key, a missing column and a failed query in words', async () => {
    await expect(readEtlPlacementUser(cfg, (async () => json({}, 401)) as unknown as typeof fetch)).rejects.toThrow(/refused the API key/);
    await expect(readEtlPlacementUser(cfg, (async () => json({ fields: fields.filter((f) => f.name !== 'tech_stack') })) as unknown as typeof fetch)).rejects.toThrow(/no column named "Tech Stack"/);
    const failing = vi.fn(async (url: string) => (url.includes('query_metadata') ? json({ fields }) : json({ error: 'boom' })));
    await expect(readEtlPlacementUser(cfg, failing as unknown as typeof fetch)).rejects.toThrow(/could not run the query \(boom\)/);
    await expect(readEtlPlacementUser(cfg, (async () => { throw new Error('net'); }) as unknown as typeof fetch)).rejects.toThrow(/did not answer/);
  });
});

describe('refreshOutcomes', () => {
  const env = { ...process.env };
  let fetchMock: ReturnType<typeof vi.fn>;
  const setup = (rows: unknown) => {
    fetchMock = vi.fn(async (url: string) => (String(url).includes('query_metadata') ? new Response(JSON.stringify({ fields: [
      { id: 1, name: 'username', display_name: 'Username' }, { id: 2, name: 'placement_status', display_name: 'Placement Status' }, { id: 3, name: 'tech_stack', display_name: 'Tech Stack' }, { id: 4, name: 'date_of_clearance', display_name: 'Date Of Clearance' }] })) : new Response(JSON.stringify(rows))));
    vi.stubGlobal('fetch', fetchMock);
  };
  beforeEach(() => {
    vi.clearAllMocks();
    process.env.METABASE_URL = 'https://m.example.com';
    process.env.METABASE_API_KEY = 'k';
    delete process.env.METABASE_ORGANIZATION_ID;
    process.env.PLACEMENT_OUTCOMES_FILE = path.join(os.tmpdir(), 'mf-outcomes-test-none', 'missing.json');
    db.organization.findMany.mockResolvedValue([{ id: 'o1' }]);
    db.placementReportSnapshot.findFirst.mockResolvedValue(null);
  });
  afterEach(() => { vi.unstubAllGlobals(); process.env = { ...env }; });

  const good = [{ Username: 'a', 'Placement Status': 'placed', 'Tech Stack': 'MERN', 'Date Of Clearance': 'Wed, May 20, 2026, 17:45' }];

  it('does nothing without Metabase set up, and for another company', async () => {
    delete process.env.METABASE_API_KEY;
    expect(await refreshOutcomes('o1', { now: NOW })).toMatchObject({ ok: false, skipped: 'not-connected' });
    process.env.METABASE_API_KEY = 'k';
    expect(await refreshOutcomes('o2', { now: NOW })).toMatchObject({ ok: false, skipped: 'not-connected', error: expect.stringMatching(/another company/) });
    db.organization.findMany.mockResolvedValue([{ id: 'o1' }, { id: 'o2' }]);
    expect(await refreshOutcomes('o1', { now: NOW })).toMatchObject({ ok: false, skipped: 'not-connected' }); // two companies and no METABASE_ORGANIZATION_ID: cannot tell
    process.env.METABASE_ORGANIZATION_ID = 'o2';
    expect(await refreshOutcomes('o2', { now: NOW, force: true })).toMatchObject({ ok: false }); // fetch is not stubbed here: the read fails, nothing is stored
    expect(db.placementReportSnapshot.create).not.toHaveBeenCalled();
  });
  it('stores the first read as a new snapshot with no uploader', async () => {
    setup(good);
    const res = await refreshOutcomes('o1', { now: NOW });
    expect(res).toMatchObject({ ok: true, asOf: '2026-12-24', students: 1 });
    expect(db.placementReportSnapshot.create).toHaveBeenCalledWith({ data: expect.objectContaining({ organizationId: 'o1', report: 'placement-outcomes', uploadedById: null, rows: 1 }) });
  });
  it('replaces an earlier automatic snapshot in place, but never one a person uploaded', async () => {
    setup(good);
    db.placementReportSnapshot.findFirst.mockResolvedValue({ id: 's1', uploadedById: null, createdAt: new Date(NOW.getTime() - 3600_000) });
    await refreshOutcomes('o1', { now: NOW });
    expect(db.placementReportSnapshot.update).toHaveBeenCalledWith(expect.objectContaining({ where: { id: 's1' } }));
    expect(db.placementReportSnapshot.create).not.toHaveBeenCalled();
    db.placementReportSnapshot.findFirst.mockResolvedValue({ id: 's2', uploadedById: 'u9', createdAt: new Date(NOW.getTime() - 3600_000) });
    await refreshOutcomes('o1', { now: NOW });
    expect(db.placementReportSnapshot.create).toHaveBeenCalledTimes(1);
  });
  it('ignores a press within two minutes, unless forced', async () => {
    setup(good);
    db.placementReportSnapshot.findFirst.mockResolvedValue({ id: 's1', uploadedById: null, createdAt: new Date(NOW.getTime() - REFRESH_THROTTLE_MS + 5000) });
    expect(await refreshOutcomes('o1', { now: NOW })).toMatchObject({ ok: true, skipped: 'fresh' });
    expect(fetchMock).not.toHaveBeenCalled();
    expect(await refreshOutcomes('o1', { now: NOW, force: true })).toMatchObject({ ok: true, asOf: '2026-12-24' });
  });
  it('keeps what is shown when Metabase fails, and says why', async () => {
    setup({ error: 'nope' });
    const res = await refreshOutcomes('o1', { now: NOW });
    expect(res).toMatchObject({ ok: false, error: expect.stringMatching(/could not run the query/) });
    expect(db.placementReportSnapshot.create).not.toHaveBeenCalled();
    expect(db.placementReportSnapshot.update).not.toHaveBeenCalled();
    setup([{ Username: 'a' }]); // a table that lost its columns
    expect(await refreshOutcomes('o1', { now: NOW })).toMatchObject({ ok: false });
  });
  it('the stale check reads only when there is no data or it is old, and only with Metabase set up', async () => {
    setup(good);
    db.placementReportSnapshot.findFirst.mockResolvedValue({ createdAt: new Date(NOW.getTime() - 3600_000) });
    await refreshIfStale('o1', 'placement-outcomes', NOW);
    expect(fetchMock).not.toHaveBeenCalled();
    db.placementReportSnapshot.findFirst.mockResolvedValue({ createdAt: new Date(NOW.getTime() - STALE_MS - 1000) });
    await refreshIfStale('o1', 'placement-outcomes', NOW);
    expect(fetchMock).toHaveBeenCalled();
    fetchMock.mockClear();
    delete process.env.METABASE_API_KEY;
    await refreshIfStale('o1', 'placement-outcomes', NOW);
    expect(fetchMock).not.toHaveBeenCalled();
  });
  it('the scheduled job includes the report only when Metabase is set up', async () => {
    setup(good);
    const withIt = await refreshAllReports();
    expect(withIt.map((r) => r.report)).toContain('placement-outcomes');
    delete process.env.METABASE_API_KEY;
    expect((await refreshAllReports()).map((r) => r.report)).not.toContain('placement-outcomes');
  });
});

describe('picking up a downloaded file (no API key)', () => {
  const env = { ...process.env };
  let dir: string, file: string;
  const rows = [{ Username: 'a', Name: 'Asha Rao', 'Placement Status': 'available', 'Tech Stack': 'PM', 'Date Of Clearance': 'Wed, May 20, 2026, 17:45', Email: 'x@example.com' }];
  const save = (body: string, at: Date) => { fs.writeFileSync(file, body); fs.utimesSync(file, at, at); };
  beforeEach(() => {
    vi.clearAllMocks();
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mf-outcomes-'));
    file = path.join(dir, 'etl-placement-user.json');
    delete process.env.METABASE_URL; delete process.env.METABASE_API_KEY; delete process.env.METABASE_ORGANIZATION_ID;
    process.env.PLACEMENT_OUTCOMES_FILE = file;
    db.organization.findMany.mockResolvedValue([{ id: 'o1' }]);
    db.placementReportSnapshot.findFirst.mockResolvedValue(null);
  });
  afterEach(() => { fs.rmSync(dir, { recursive: true, force: true }); process.env = { ...env }; });

  it('reads the file, stamps the data with the file\'s save time, and keeps no contact details', async () => {
    const saved = new Date('2026-12-24T01:00:00Z');
    save(JSON.stringify(rows), saved);
    const res = await refreshOutcomes('o1', { now: NOW });
    expect(res).toMatchObject({ ok: true, students: 1 });
    const stored = (db.placementReportSnapshot.create.mock.calls[0] as any)[0].data.data;
    expect(stored).toMatchObject({ source: 'metabase', readAt: saved.toISOString(), students: [{ u: 'a', n: 'Asha Rao', st: 'available', stack: 'PM' }] });
    expect(JSON.stringify(stored)).not.toContain('x@example.com');
  });
  it('does nothing when the file is not newer than what is stored, and reads it again when it is', async () => {
    save(JSON.stringify(rows), new Date(NOW.getTime() - 3600_000));
    db.placementReportSnapshot.findFirst.mockResolvedValue({ id: 's1', uploadedById: null, createdAt: new Date(NOW.getTime() - 60_000) });
    expect(await refreshOutcomes('o1', { now: NOW, force: true })).toMatchObject({ ok: true, skipped: 'fresh' });
    expect(db.placementReportSnapshot.update).not.toHaveBeenCalled();
    save(JSON.stringify(rows), new Date(NOW.getTime() - 10_000));
    expect(await refreshOutcomes('o1', { now: NOW })).toMatchObject({ ok: true });
    expect(db.placementReportSnapshot.update).toHaveBeenCalledWith(expect.objectContaining({ where: { id: 's1' } }));
  });
  it('says in words when the file is not the table download, and keeps the data shown', async () => {
    save('not json', NOW);
    expect(await refreshOutcomes('o1', { now: NOW })).toMatchObject({ ok: false, error: expect.stringMatching(/not valid JSON/) });
    save(JSON.stringify({ rows: [] }), NOW);
    expect(await refreshOutcomes('o1', { now: new Date(NOW.getTime() + 1000) })).toMatchObject({ ok: false, error: expect.stringMatching(/not a list of rows/) });
    save(JSON.stringify([{ Username: 'a' }]), NOW);
    expect(await refreshOutcomes('o1', { now: new Date(NOW.getTime() + 2000) })).toMatchObject({ ok: false, error: expect.stringMatching(/no column named/) });
    expect(db.placementReportSnapshot.create).not.toHaveBeenCalled();
    expect(db.placementReportSnapshot.update).not.toHaveBeenCalled();
  });
  it('is not set up when there is neither a key nor a file, and the status says which', async () => {
    expect(await refreshOutcomes('o1', { now: NOW })).toMatchObject({ ok: false, skipped: 'not-connected' });
    expect(await outcomesStatus()).toMatchObject({ configured: false, file: null, filePath: file });
    save(JSON.stringify(rows), NOW);
    expect(await outcomesStatus()).toMatchObject({ configured: false, file: { bytes: expect.any(Number) } });
  });
  it('the job and the stale check pick the file up; the default place is inside the data folder', async () => {
    save(JSON.stringify(rows), NOW);
    expect((await refreshAllReports()).map((r) => r.report)).toContain('placement-outcomes');
    db.placementReportSnapshot.findFirst.mockResolvedValue(null);
    await refreshIfStale('o1', 'placement-outcomes', NOW);
    expect(db.placementReportSnapshot.create).toHaveBeenCalled();
    delete process.env.PLACEMENT_OUTCOMES_FILE;
    process.env.MAILFLOW_DATA = path.join(dir, 'data');
    expect(outcomesFilePath()).toBe(path.join(dir, 'data', 'inbox', 'etl-placement-user.json'));
  });
});
