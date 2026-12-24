import { NextResponse } from 'next/server';
import { requirePlacementReportsAdmin } from '@/lib/placementReports/access';
import { PlacementReportError, placementReportsRoute } from '@/lib/placementReports/errors';
import { importHistoryDays } from '@/lib/placementReports/refresh';
import { placementReport } from '@/lib/placementReports/reports';
import { audit } from '@/lib/audit/log';
import type { DayRecord } from '@/lib/placementReports/etlRca/build';

export const dynamic = 'force-dynamic';
export const maxDuration = 60;

const MAX_BYTES = 4 * 1024 * 1024;
const MAX_DAYS = 60;

/** Checks one day's record: every student maps to five numbers (recommendations, opt-ins, opportunities, interviews, tier 0 to 2). */
function dayRecord(day: string, v: unknown): DayRecord {
  if (!v || typeof v !== 'object' || Array.isArray(v)) throw new PlacementReportError(`Day ${day} must be an object of students.`);
  for (const [u, t] of Object.entries(v)) {
    if (!Array.isArray(t) || t.length !== 5 || t.some((n) => typeof n !== 'number' || !Number.isFinite(n) || n < 0) || (t[4] as number) > 2) throw new PlacementReportError(`Day ${day}, student ${u}: expected five non-negative numbers.`);
  }
  return v as DayRecord;
}

/**
 * Import past days of history (the first-time load of what was kept before MailFlow took over the refresh). Body: {"days": {"2026-11-11": {"username": [rec, opt, opp, int, tier]}}}.
 * Super Admin only, audited. Days already stored are replaced.
 */
export const POST = placementReportsRoute(async (req, ctx) => {
  const session = await requirePlacementReportsAdmin();
  const slug = ctx.params.slug!;
  if (!placementReport(slug)) throw new PlacementReportError('No such report.', 404);
  const text = await req.text();
  if (Buffer.byteLength(text, 'utf8') > MAX_BYTES) throw new PlacementReportError('The file is larger than 4 MB. Split it into smaller files.', 413);
  let body: unknown;
  try {
    body = JSON.parse(text);
  } catch {
    throw new PlacementReportError('The file is not valid JSON.');
  }
  const days = (body as { days?: unknown } | null)?.days;
  if (!days || typeof days !== 'object' || Array.isArray(days)) throw new PlacementReportError('The file must hold a "days" object.');
  const keys = Object.keys(days);
  if (!keys.length || keys.length > MAX_DAYS) throw new PlacementReportError(`The file must hold between 1 and ${MAX_DAYS} days.`);
  const clean: Record<string, DayRecord> = {};
  for (const k of keys) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(k)) throw new PlacementReportError(`"${k}" is not a date (YYYY-MM-DD).`);
    clean[k] = dayRecord(k, (days as Record<string, unknown>)[k]);
  }
  const n = await importHistoryDays(session.organizationId, slug, clean);
  await audit(session, 'PLACEMENT_REPORT_HISTORY_IMPORTED', { targetType: 'PlacementReportDay', targetId: slug, metadata: { report: slug, days: n, from: keys.sort()[0], to: keys[keys.length - 1] } });
  return NextResponse.json({ imported: n });
});
