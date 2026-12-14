/**
 * The scheduled reports and alerts MailFlow sends without anyone opening a page, and how each one is expected to run.
 * Used by the run history (lib/scheduled/runHistory.ts) and the Super Admin page that shows it.
 */
export type ReportKind = 'DAILY_REPORT' | 'WEEKLY_REPORT' | 'DELIVERABILITY_DIGEST' | 'EXCEPTIONS_REPORT';

/** SENT it went out · CLEAR it ran and had nothing to report · PARTIAL one channel went out, another failed · SKIPPED nothing could go out · FAILED an error. */
export type RunStatus = 'SENT' | 'CLEAR' | 'PARTIAL' | 'SKIPPED' | 'FAILED';

/** A run that raises a failure notice. */
export const NOT_DELIVERED: RunStatus[] = ['FAILED', 'SKIPPED', 'PARTIAL'];
/** A run that counts as having done its job. */
export const HEALTHY: RunStatus[] = ['SENT', 'CLEAR'];

export interface ReportKindInfo {
  kind: ReportKind;
  label: string;
  /** In words: when it is meant to run. */
  schedule: string;
  /** Days without a healthy run after which the page says it is overdue (weekends and a missed timer included). */
  overdueAfterDays: number;
  /** What the report says, in one line. */
  about: string;
}

export const REPORT_KINDS: Record<ReportKind, ReportKindInfo> = {
  DAILY_REPORT: { kind: 'DAILY_REPORT', label: 'Daily report', schedule: '8 PM IST, Monday to Friday', overdueAfterDays: 4, about: 'Sends, replies, what needs attention, in an email and a Slack picture.' },
  WEEKLY_REPORT: { kind: 'WEEKLY_REPORT', label: 'Weekly report', schedule: 'Monday morning, IST', overdueAfterDays: 9, about: 'The same report over last week.' },
  DELIVERABILITY_DIGEST: { kind: 'DELIVERABILITY_DIGEST', label: 'Deliverability digest', schedule: 'Every morning, IST (sends when a mailbox is over the line; a summary on Mondays)', overdueAfterDays: 3, about: 'Bounces and unsubscribes per channel and per mailbox, with mailboxes over the line flagged.' },
  EXCEPTIONS_REPORT: { kind: 'EXCEPTIONS_REPORT', label: 'Exceptions report', schedule: 'Every morning, IST (sends only when something is stuck)', overdueAfterDays: 3, about: 'Sends stuck or paused, approvals waiting, mailboxes unread, reports that did not arrive.' },
};

export const REPORT_KIND_LIST: ReportKind[] = ['DAILY_REPORT', 'WEEKLY_REPORT', 'DELIVERABILITY_DIGEST', 'EXCEPTIONS_REPORT'];

export const isReportKind = (v: string): v is ReportKind => (REPORT_KIND_LIST as string[]).includes(v);
