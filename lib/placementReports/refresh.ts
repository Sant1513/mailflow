import { prisma } from '@/lib/db/client';
import { explainSheetsError, sheetsClientFor } from '@/lib/sheets/sync';
import { buildEtlRca, istDay, TabError, type DayRecord, type HistoryDay } from '@/lib/placementReports/etlRca/build';
import { readEtlRcaTabs } from '@/lib/placementReports/etlRca/read';
import { checkSnapshot, KEEP_SNAPSHOTS } from '@/lib/placementReports/snapshot';
import { placementReport, OUTCOMES_SLUG } from '@/lib/placementReports/reports';
import { buildOutcomes } from '@/lib/placementReports/outcomes/build';
import { metabaseConfig, readEtlPlacementUser } from '@/lib/placementReports/outcomes/metabase';
import { PlacementReportError } from '@/lib/placementReports/errors';

/** A refresh holds the report for at most this long; after that a stuck one is taken over. */
export const REFRESH_LOCK_MS = 5 * 60_000;
/** Pressing Refresh within this long of the last refresh just shows what is already there. */
export const REFRESH_THROTTLE_MS = 2 * 60_000;
/** The daily history of one report keeps this many days. */
export const KEEP_DAYS = 100;
/** Reading the report when its last refresh is older than this refreshes it first (a backstop for a missed schedule). */
export const STALE_MS = 3 * 3600_000;

export interface RefreshResult {
  ok: boolean;
  skipped?: 'busy' | 'fresh' | 'not-connected';
  error?: string;
  asOf?: string;
  students?: number;
  refreshedAt?: string;
}

/** What went wrong, in words for the Upload data page. */
function explain(err: unknown): string {
  if (err instanceof TabError) return err.message;
  return explainSheetsError(err);
}

/** The stored days of a report, oldest first, in the shape the builder reads. */
export async function loadHistory(organizationId: string, slug: string): Promise<HistoryDay[]> {
  const rows = await prisma.placementReportDay.findMany({ where: { organizationId, report: slug }, orderBy: { day: 'asc' }, select: { day: true, data: true } });
  return rows.map((r) => ({ day: r.day, data: r.data as unknown as DayRecord }));
}

/**
 * Reads the report's Google Sheet and stores the result: the report's newest data, and today's record in the daily history. Safe to call from
 * a schedule, a button or a page load: it holds a short lock so two refreshes never run at once, and a failure keeps the data already shown and
 * puts the reason on the source (shown on the Upload data page). Never throws.
 */
export async function refreshReport(organizationId: string, slug: string, opts: { force?: boolean; now?: Date } = {}): Promise<RefreshResult> {
  if (!placementReport(slug)) return { ok: false, error: 'No such report.' };
  if (slug === OUTCOMES_SLUG) return refreshOutcomes(organizationId, opts);
  const now = opts.now ?? new Date();
  const where = { organizationId_report: { organizationId, report: slug } };
  const source = await prisma.placementReportSource.findUnique({ where });
  if (!source) return { ok: false, skipped: 'not-connected', error: 'No Google Sheet is connected to this report.' };
  if (!opts.force && source.lastRefreshAt && now.getTime() - source.lastRefreshAt.getTime() < REFRESH_THROTTLE_MS) return { ok: true, skipped: 'fresh', refreshedAt: source.lastRefreshAt.toISOString() };

  const lock = await prisma.placementReportSource.updateMany({
    where: { organizationId, report: slug, OR: [{ refreshingAt: null }, { refreshingAt: { lt: new Date(now.getTime() - REFRESH_LOCK_MS) } }] },
    data: { refreshingAt: now },
  });
  if (lock.count === 0) return { ok: true, skipped: 'busy' };

  try {
    const sheets = await sheetsClientFor(source.accountId);
    const tabs = await readEtlRcaTabs(sheets, source.spreadsheetId);
    const { data, today } = buildEtlRca(tabs, await loadHistory(organizationId, slug), now);
    if (!data.students.length) throw new TabError('The ETL RCA tab has no students with a username and a tech stack. Nothing was changed.');
    const text = JSON.stringify(data);
    const { rows } = checkSnapshot(JSON.parse(text));
    const sizeBytes = Buffer.byteLength(text, 'utf8');

    // The newest stored file is replaced in place when it came from an earlier refresh (not an upload by a person), so hourly refreshes do not push uploads out.
    const latest = await prisma.placementReportSnapshot.findFirst({ where: { organizationId, report: slug }, orderBy: { createdAt: 'desc' }, select: { id: true, uploadedById: true } });
    if (latest && latest.uploadedById === null) {
      await prisma.placementReportSnapshot.update({ where: { id: latest.id }, data: { asOf: data.asOf, rows, sizeBytes, data: data as object, createdAt: now } });
    } else {
      await prisma.placementReportSnapshot.create({ data: { organizationId, report: slug, asOf: data.asOf, rows, sizeBytes, data: data as object, uploadedById: null, createdAt: now } });
      const old = await prisma.placementReportSnapshot.findMany({ where: { organizationId, report: slug }, orderBy: { createdAt: 'desc' }, skip: KEEP_SNAPSHOTS, select: { id: true } });
      if (old.length) await prisma.placementReportSnapshot.deleteMany({ where: { id: { in: old.map((o) => o.id) } } });
    }

    await prisma.placementReportDay.upsert({
      where: { organizationId_report_day: { organizationId, report: slug, day: data.asOf } },
      update: { data: today as object },
      create: { organizationId, report: slug, day: data.asOf, data: today as object },
    });
    const cutoff = istDay(new Date(now.getTime() - KEEP_DAYS * 86_400_000));
    await prisma.placementReportDay.deleteMany({ where: { organizationId, report: slug, day: { lt: cutoff } } });

    await prisma.placementReportSource.update({ where, data: { lastRefreshAt: now, lastError: null, refreshingAt: null } });
    return { ok: true, asOf: data.asOf, students: rows, refreshedAt: now.toISOString() };
  } catch (err) {
    const message = explain(err);
    await prisma.placementReportSource.update({ where, data: { lastError: message.slice(0, 500), refreshingAt: null } }).catch(() => undefined);
    return { ok: false, error: message };
  }
}

/** The scheduled job: refreshes every connected report, and the Metabase report when the server has Metabase set up. */
export async function refreshAllReports(): Promise<{ report: string; organizationId: string; result: RefreshResult }[]> {
  const sources = await prisma.placementReportSource.findMany({ select: { organizationId: true, report: true } });
  const out: { report: string; organizationId: string; result: RefreshResult }[] = [];
  for (const s of sources) out.push({ report: s.report, organizationId: s.organizationId, result: await refreshReport(s.organizationId, s.report, { force: true }) });
  if (metabaseConfig()) {
    const orgId = await outcomesOrganizationId();
    if (orgId) out.push({ report: OUTCOMES_SLUG, organizationId: orgId, result: await refreshOutcomes(orgId, { force: true }) });
  }
  return out;
}

// ---------- Placement Outcomes (read from Metabase) ----------
let outcomesBusyAt = 0;
/** What the last failed Metabase read said, for the Data page (kept in memory: it is lost on a restart, the data itself is not). */
let outcomesLastError: { at: number; message: string } | null = null;
export const outcomesStatus = () => ({ configured: !!metabaseConfig(), lastError: outcomesLastError });

/** The one company the Metabase data belongs to: METABASE_ORGANIZATION_ID, or the only company in the system. Null when it cannot be told. */
export async function outcomesOrganizationId(): Promise<string | null> {
  const fixed = process.env.METABASE_ORGANIZATION_ID?.trim();
  if (fixed) return fixed;
  const orgs = await prisma.organization.findMany({ select: { id: true }, take: 2 });
  return orgs.length === 1 ? orgs[0]!.id : null;
}

/**
 * Reads the Etl Placement User table from Metabase and stores it as the report's newest data. Like refreshReport it never throws, keeps the data
 * already shown when something fails, runs one read at a time and ignores a press within two minutes of the last read.
 */
export async function refreshOutcomes(organizationId: string, opts: { force?: boolean; now?: Date } = {}): Promise<RefreshResult> {
  const cfg = metabaseConfig();
  if (!cfg) return { ok: false, skipped: 'not-connected', error: 'Metabase is not set up on this server (METABASE_URL and METABASE_API_KEY).' };
  if ((await outcomesOrganizationId()) !== organizationId) return { ok: false, skipped: 'not-connected', error: 'The Metabase data belongs to another company.' };
  const now = opts.now ?? new Date();
  const latest = await prisma.placementReportSnapshot.findFirst({ where: { organizationId, report: OUTCOMES_SLUG }, orderBy: { createdAt: 'desc' }, select: { id: true, uploadedById: true, createdAt: true } });
  if (!opts.force && latest?.uploadedById === null && now.getTime() - latest.createdAt.getTime() < REFRESH_THROTTLE_MS) return { ok: true, skipped: 'fresh', refreshedAt: latest.createdAt.toISOString() };
  if (outcomesBusyAt && now.getTime() - outcomesBusyAt < REFRESH_LOCK_MS) return { ok: true, skipped: 'busy' };
  outcomesBusyAt = now.getTime();
  try {
    const data = buildOutcomes(await readEtlPlacementUser(cfg), now);
    const text = JSON.stringify(data);
    const { rows } = checkSnapshot(JSON.parse(text));
    const sizeBytes = Buffer.byteLength(text, 'utf8');
    if (latest && latest.uploadedById === null) {
      await prisma.placementReportSnapshot.update({ where: { id: latest.id }, data: { asOf: data.asOf, rows, sizeBytes, data: data as object, createdAt: now } });
    } else {
      await prisma.placementReportSnapshot.create({ data: { organizationId, report: OUTCOMES_SLUG, asOf: data.asOf, rows, sizeBytes, data: data as object, uploadedById: null, createdAt: now } });
      const old = await prisma.placementReportSnapshot.findMany({ where: { organizationId, report: OUTCOMES_SLUG }, orderBy: { createdAt: 'desc' }, skip: KEEP_SNAPSHOTS, select: { id: true } });
      if (old.length) await prisma.placementReportSnapshot.deleteMany({ where: { id: { in: old.map((o) => o.id) } } });
    }
    outcomesLastError = null;
    return { ok: true, asOf: data.asOf, students: rows, refreshedAt: now.toISOString() };
  } catch (err) {
    const message = err instanceof PlacementReportError || err instanceof TabError ? err.message : 'The Metabase read failed.';
    outcomesLastError = { at: now.getTime(), message: message.slice(0, 300) };
    return { ok: false, error: message };
  } finally {
    outcomesBusyAt = 0;
  }
}

/** Backstop for a missed schedule: refresh first when the last refresh is old. Quiet on any problem (the stored data is still shown). */
export async function refreshIfStale(organizationId: string, slug: string, now: Date = new Date()): Promise<void> {
  if (slug === OUTCOMES_SLUG) {
    if (!metabaseConfig()) return;
    const latest = await prisma.placementReportSnapshot.findFirst({ where: { organizationId, report: slug }, orderBy: { createdAt: 'desc' }, select: { createdAt: true } });
    if (!latest || now.getTime() - latest.createdAt.getTime() > STALE_MS) await refreshOutcomes(organizationId, { now });
    return;
  }
  const source = await prisma.placementReportSource.findUnique({ where: { organizationId_report: { organizationId, report: slug } }, select: { lastRefreshAt: true } });
  if (source && (!source.lastRefreshAt || now.getTime() - source.lastRefreshAt.getTime() > STALE_MS)) await refreshReport(organizationId, slug, { now });
}

/** Adds past days to the history (the first-time import of what was kept before MailFlow took over). Existing days are replaced. */
export async function importHistoryDays(organizationId: string, slug: string, days: Record<string, DayRecord>): Promise<number> {
  const entries = Object.entries(days);
  for (const [day, data] of entries) {
    await prisma.placementReportDay.upsert({
      where: { organizationId_report_day: { organizationId, report: slug, day } },
      update: { data: data as object },
      create: { organizationId, report: slug, day, data: data as object },
    });
  }
  return entries.length;
}
