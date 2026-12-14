import { prisma } from '@/lib/db/client';
import { HEALTHY, NOT_DELIVERED, REPORT_KINDS, REPORT_KIND_LIST, type ReportKind, type RunStatus } from '@/lib/scheduled/kinds';

/**
 * Run history of the scheduled reports and alerts (dashboard audit INS-10, INS-11, INS-28): one row per report and period, written
 * by every run. A report that could not go out is tried again every 15 minutes; the retries update the same row (attempts + 1) so
 * the history shows what happened per day, not a row per try.
 *
 * Writing is best effort: a failed write is logged and never stops a report (and the table may not exist yet on a database where the
 * migration has not been applied).
 */
export interface RunInput {
  organizationId: string;
  kind: ReportKind;
  /** What the run is about: an IST day (2026-12-14). */
  period: string;
  status: RunStatus;
  /** How many things the report listed, when it counts them. */
  items?: number | null;
  email?: string | null;
  slack?: string | null;
  error?: string | null;
  now?: Date;
}

export interface RecordedRun {
  id: string;
  attempts: number;
  status: RunStatus;
  /** A failure notice has not gone out for this run yet. */
  noticeDue: boolean;
}

const clip = (v: string | null | undefined, max = 1000): string | null => (v ? v.slice(0, max) : null);

export async function recordRun(input: RunInput): Promise<RecordedRun | null> {
  const now = input.now ?? new Date();
  const where = { organizationId_kind_period: { organizationId: input.organizationId, kind: input.kind, period: input.period } };
  const data = { status: input.status, finishedAt: now, items: input.items ?? null, emailOutcome: clip(input.email), slackOutcome: clip(input.slack), error: clip(input.error) };
  try {
    const existing = await prisma.reportRun.findUnique({ where, select: { id: true, attempts: true, noticeAt: true } });
    let row: { id: string; attempts: number; noticeAt: Date | null };
    if (!existing) {
      try {
        row = await prisma.reportRun.create({ data: { organizationId: input.organizationId, kind: input.kind, period: input.period, startedAt: now, ...data }, select: { id: true, attempts: true, noticeAt: true } });
      } catch {
        // Two runs recorded the same period at once: the other one created it first, so this one updates.
        row = await prisma.reportRun.update({ where, data: { ...data, attempts: { increment: 1 } }, select: { id: true, attempts: true, noticeAt: true } });
      }
    } else {
      row = await prisma.reportRun.update({ where, data: { ...data, attempts: { increment: 1 } }, select: { id: true, attempts: true, noticeAt: true } });
    }
    return { id: row.id, attempts: row.attempts, status: input.status, noticeDue: NOT_DELIVERED.includes(input.status) && !row.noticeAt };
  } catch (err) {
    console.error('[scheduled] could not record the run', input.kind, input.period, err instanceof Error ? err.message : err);
    return null;
  }
}

export async function markNoticed(id: string, now: Date = new Date()): Promise<void> {
  await prisma.reportRun.update({ where: { id }, data: { noticeAt: now } }).catch((err) => console.error('[scheduled] could not mark the notice', err));
}

export interface RunRow {
  id: string;
  kind: ReportKind;
  period: string;
  status: RunStatus;
  attempts: number;
  startedAt: string;
  finishedAt: string | null;
  items: number | null;
  emailOutcome: string | null;
  slackOutcome: string | null;
  error: string | null;
  noticed: boolean;
}

const toRow = (r: { id: string; kind: string; period: string; status: string; attempts: number; startedAt: Date; finishedAt: Date | null; items: number | null; emailOutcome: string | null; slackOutcome: string | null; error: string | null; noticeAt: Date | null }): RunRow => ({
  id: r.id, kind: r.kind as ReportKind, period: r.period, status: r.status as RunStatus, attempts: r.attempts, startedAt: r.startedAt.toISOString(),
  finishedAt: r.finishedAt?.toISOString() ?? null, items: r.items, emailOutcome: r.emailOutcome, slackOutcome: r.slackOutcome, error: r.error, noticed: !!r.noticeAt,
});

export async function listRuns(organizationId: string, opts: { kind?: ReportKind; limit?: number } = {}): Promise<RunRow[]> {
  const rows = await prisma.reportRun.findMany({ where: { organizationId, ...(opts.kind ? { kind: opts.kind } : {}) }, orderBy: { startedAt: 'desc' }, take: Math.min(200, opts.limit ?? 50) });
  return rows.map(toRow);
}

export type KindState = 'ok' | 'failing' | 'overdue' | 'never';
export interface KindHealth {
  kind: ReportKind;
  label: string;
  schedule: string;
  about: string;
  state: KindState;
  /** One sentence for a person. */
  summary: string;
  lastRun: RunRow | null;
  lastHealthy: RunRow | null;
}

const DAY = 86_400_000;

/** Is each report doing its job? Failing = the latest run did not deliver. Overdue = no healthy run for longer than its cadence allows. */
export async function runHealth(organizationId: string, now: Date = new Date()): Promise<KindHealth[]> {
  return Promise.all(
    REPORT_KIND_LIST.map(async (kind) => {
      const info = REPORT_KINDS[kind];
      const [last, healthy] = await Promise.all([
        prisma.reportRun.findFirst({ where: { organizationId, kind }, orderBy: { startedAt: 'desc' } }),
        prisma.reportRun.findFirst({ where: { organizationId, kind, status: { in: HEALTHY } }, orderBy: { startedAt: 'desc' } }),
      ]);
      const lastRun = last ? toRow(last) : null;
      const lastHealthy = healthy ? toRow(healthy) : null;
      let state: KindState = 'ok';
      let summary = '';
      if (!lastRun) {
        state = 'never';
        summary = 'No run recorded yet.';
      } else if (NOT_DELIVERED.includes(lastRun.status)) {
        state = 'failing';
        summary = `The latest run (${lastRun.period}) did not go out: ${lastRun.error ?? lastRun.emailOutcome ?? lastRun.slackOutcome ?? lastRun.status.toLowerCase()}.`;
      } else if (!lastHealthy || now.getTime() - new Date(lastHealthy.startedAt).getTime() > info.overdueAfterDays * DAY) {
        state = 'overdue';
        summary = `No successful run for over ${info.overdueAfterDays} days.`;
      } else {
        summary = lastRun.status === 'CLEAR' ? `Ran for ${lastRun.period}; nothing to report.` : `Went out for ${lastRun.period}.`;
      }
      return { kind, label: info.label, schedule: info.schedule, about: info.about, state, summary, lastRun, lastHealthy };
    }),
  );
}
