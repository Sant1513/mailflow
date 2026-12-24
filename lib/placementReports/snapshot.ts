import { prisma } from '@/lib/db/client';
import { audit } from '@/lib/audit/log';
import type { AppSession } from '@/lib/auth/session';
import { PlacementReportError } from '@/lib/placementReports/errors';
import { placementReport } from '@/lib/placementReports/reports';

/** Largest data file accepted (bytes). The ETL RCA file is about 2 MB; the hosting limit on a request body is 4.5 MB. */
export const MAX_SNAPSHOT_BYTES = 4 * 1024 * 1024;
/** How many uploads are kept per report: the newest is shown, the rest are there to compare or roll back by hand. */
export const KEEP_SNAPSHOTS = 5;

export interface SnapshotInfo {
  id: string;
  asOf: string;
  rows: number;
  sizeBytes: number;
  createdAt: Date;
  uploadedBy: string | null;
}

/** Checks an uploaded data file. It must be the JSON the report was built for: an as-of date and a non-empty list of students with usernames. */
export function parseSnapshot(text: string): { asOf: string; rows: number; data: Record<string, unknown> } {
  if (Buffer.byteLength(text, 'utf8') > MAX_SNAPSHOT_BYTES) throw new PlacementReportError('The file is larger than 4 MB.', 413);
  let data: unknown;
  try {
    data = JSON.parse(text);
  } catch {
    throw new PlacementReportError('The file is not valid JSON.');
  }
  return checkSnapshot(data);
}

/** The same checks on data already parsed (a refresh from the sheet builds it in memory). */
export function checkSnapshot(data: unknown): { asOf: string; rows: number; data: Record<string, unknown> } {
  if (!data || typeof data !== 'object' || Array.isArray(data)) throw new PlacementReportError('The file must be a JSON object.');
  const d = data as Record<string, unknown>;
  if (typeof d.asOf !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(d.asOf)) throw new PlacementReportError('The file has no as-of date (asOf, as YYYY-MM-DD).');
  const students = d.students;
  if (!Array.isArray(students) || students.length === 0) throw new PlacementReportError('The file has no students.');
  const bad = students.findIndex((s) => !s || typeof s !== 'object' || typeof (s as Record<string, unknown>).u !== 'string' || typeof (s as Record<string, unknown>).stack !== 'string');
  if (bad !== -1) throw new PlacementReportError(`Student ${bad + 1} has no username or stack.`);
  for (const key of ['placed', 'iit', 'weeks', 'weekly']) {
    if (d[key] !== undefined && !Array.isArray(d[key])) throw new PlacementReportError(`"${key}" must be a list.`);
  }
  return { asOf: d.asOf, rows: students.length, data: d };
}

const known = (slug: string) => {
  if (!placementReport(slug)) throw new PlacementReportError('No such report.', 404);
};

/** The newest data file of a report for this company, or null when none has been uploaded. */
export async function latestSnapshot(organizationId: string, slug: string) {
  known(slug);
  return prisma.placementReportSnapshot.findFirst({ where: { organizationId, report: slug }, orderBy: { createdAt: 'desc' } });
}

/** What the Data page lists: the uploads kept for a report, newest first, without their data. */
export async function snapshotHistory(organizationId: string, slug: string): Promise<SnapshotInfo[]> {
  known(slug);
  const rows = await prisma.placementReportSnapshot.findMany({
    where: { organizationId, report: slug },
    orderBy: { createdAt: 'desc' },
    select: { id: true, asOf: true, rows: true, sizeBytes: true, createdAt: true, uploadedById: true },
    take: KEEP_SNAPSHOTS,
  });
  const ids = [...new Set(rows.map((r) => r.uploadedById).filter((x): x is string => !!x))];
  const people = ids.length ? await prisma.user.findMany({ where: { id: { in: ids } }, select: { id: true, name: true, email: true } }) : [];
  const name = new Map(people.map((p) => [p.id, p.name || p.email]));
  return rows.map((r) => ({ id: r.id, asOf: r.asOf, rows: r.rows, sizeBytes: r.sizeBytes, createdAt: r.createdAt, uploadedBy: r.uploadedById ? name.get(r.uploadedById) ?? null : null }));
}

/** Stores a new data file as the report's newest, drops uploads beyond the ones kept, and records who did it. */
export async function saveSnapshot(session: AppSession, slug: string, text: string): Promise<SnapshotInfo> {
  known(slug);
  const { asOf, rows, data } = parseSnapshot(text);
  const sizeBytes = Buffer.byteLength(text, 'utf8');
  const row = await prisma.placementReportSnapshot.create({
    data: { organizationId: session.organizationId, report: slug, asOf, rows, sizeBytes, data: data as object, uploadedById: session.userId },
    select: { id: true, asOf: true, rows: true, sizeBytes: true, createdAt: true },
  });
  const old = await prisma.placementReportSnapshot.findMany({
    where: { organizationId: session.organizationId, report: slug },
    orderBy: { createdAt: 'desc' },
    skip: KEEP_SNAPSHOTS,
    select: { id: true },
  });
  if (old.length) await prisma.placementReportSnapshot.deleteMany({ where: { id: { in: old.map((o) => o.id) } } });
  await audit(session, 'PLACEMENT_REPORT_UPLOADED', { targetType: 'PlacementReportSnapshot', targetId: row.id, metadata: { report: slug, asOf, rows, sizeBytes } });
  return { ...row, uploadedBy: session.name ?? session.email };
}
