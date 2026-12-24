import { prisma } from '@/lib/db/client';
import { explainSheetsError, sheetsClientFor } from '@/lib/sheets/sync';
import { buildEtlRca, istDay, TabError, type DayRecord, type HistoryDay } from '@/lib/placementReports/etlRca/build';
import { readEtlRcaTabs } from '@/lib/placementReports/etlRca/read';
import { checkSnapshot, KEEP_SNAPSHOTS } from '@/lib/placementReports/snapshot';
import { placementReport } from '@/lib/placementReports/reports';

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

/** The scheduled job: refreshes every connected report. */
export async function refreshAllReports(): Promise<{ report: string; organizationId: string; result: RefreshResult }[]> {
  const sources = await prisma.placementReportSource.findMany({ select: { organizationId: true, report: true } });
  const out: { report: string; organizationId: string; result: RefreshResult }[] = [];
  for (const s of sources) out.push({ report: s.report, organizationId: s.organizationId, result: await refreshReport(s.organizationId, s.report, { force: true }) });
  return out;
}

/** Backstop for a missed schedule: refresh first when the last refresh is old. Quiet on any problem (the stored data is still shown). */
export async function refreshIfStale(organizationId: string, slug: string, now: Date = new Date()): Promise<void> {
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
