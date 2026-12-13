import { dueReportDay } from '@/lib/digest/dailyActivity';
import { dispatchDailyReport, dispatchWeeklyReport, istDate, type DispatchResult } from '@/lib/digest/dispatch';
import { sendFailureNotice } from '@/lib/scheduled/failureNotice';
import type { ReportKind, RunStatus } from '@/lib/scheduled/kinds';
import { recordRun } from '@/lib/scheduled/runHistory';

/**
 * The live daily and weekly report (lib/digest/dispatch.ts) with a run history and a failure notice around it, so every attempt
 * is on record and one that did not go out says so (INS-10, INS-11). dispatch.ts itself is not changed: the three callers
 * (the daily-digest, weekly-report and dispatch cron routes) call these instead.
 *
 * Only real attempts are recorded: the 15-minute check calls the daily report all evening and most of those calls answer "already
 * sent" or "turned off", which are not runs. An attempt is a call that tried to send (it has an email or Slack outcome) or threw.
 * Test sends (testTo) are never recorded. Recording never stops a report: it is best effort and its errors are only logged.
 */

/** What happened, from the report's own result; null = nothing was attempted (already sent, not due, turned off). */
export function runStatusOf(result: DispatchResult): RunStatus | null {
  const outcomes = [result.email, result.slack].filter((o): o is NonNullable<typeof o> => o !== undefined);
  if (!outcomes.length) return null;
  const anyFailed = outcomes.some((o) => o.startsWith('FAILED'));
  if (result.sent) return anyFailed ? 'PARTIAL' : 'SENT';
  return anyFailed ? 'FAILED' : 'SKIPPED';
}

type Dispatch = (organizationId: string, opts: { testTo?: string; now?: Date; day?: string }) => Promise<DispatchResult>;

async function recorded(
  kind: ReportKind,
  organizationId: string,
  opts: { testTo?: string; now?: Date; day?: string },
  dispatch: Dispatch,
  periodOf: (result: DispatchResult | null, now: Date) => string,
): Promise<DispatchResult> {
  const now = opts.now ?? new Date();
  let result: DispatchResult;
  try {
    result = await dispatch(organizationId, opts);
  } catch (err) {
    if (!opts.testTo) await track({ kind, organizationId, period: periodOf(null, now), status: 'FAILED', error: err instanceof Error ? err.message : String(err), now });
    throw err;
  }
  if (opts.testTo) return result;
  const status = runStatusOf(result);
  if (status) await track({ kind, organizationId, period: periodOf(result, now), status, items: result.items ?? null, email: result.email ?? null, slack: result.slack ?? null, now });
  return result;
}

async function track(r: { kind: ReportKind; organizationId: string; period: string; status: RunStatus; items?: number | null; email?: string | null; slack?: string | null; error?: string | null; now: Date }): Promise<void> {
  const run = await recordRun(r);
  if (run?.noticeDue) await sendFailureNotice(run, { ...r, attempts: run.attempts });
}

export function dispatchDailyReportRecorded(organizationId: string, opts: { testTo?: string; now?: Date; day?: string } = {}, dispatch: Dispatch = dispatchDailyReport): Promise<DispatchResult> {
  return recorded('DAILY_REPORT', organizationId, opts, dispatch, (res, now) => /report for (\d{4}-\d{2}-\d{2})/.exec(res?.reason ?? '')?.[1] ?? opts.day ?? dueReportDay(now) ?? istDate(now));
}

export function dispatchWeeklyReportRecorded(organizationId: string, opts: { testTo?: string; now?: Date } = {}, dispatch: Dispatch = dispatchWeeklyReport): Promise<DispatchResult> {
  return recorded('WEEKLY_REPORT', organizationId, opts, dispatch, (_res, now) => istDate(now));
}
