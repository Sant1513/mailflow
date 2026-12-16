import { getOrgSettings, type OrgSettings } from '@/lib/settings/org';
import { istDate } from '@/lib/digest/dispatch';
import { postAlertDm, sendSystemEmail, type ChannelOutcome } from '@/lib/notify/system';
import { claimDay, releaseDay, type AlertMarker } from '@/lib/scheduled/claim';
import { sendFailureNotice } from '@/lib/scheduled/failureNotice';
import type { ReportKind, RunStatus } from '@/lib/scheduled/kinds';
import { alertRecipients } from '@/lib/scheduled/recipients';
import { recordRun } from '@/lib/scheduled/runHistory';

/**
 * Runs one scheduled alert (the deliverability digest, the exceptions report): once per IST day, only sends when there is something
 * to say, writes the run history and raises the failure notice. Email goes to the report's recipients; Slack is a private message
 * (the team channel only gets the daily and weekly report). The report itself is a small spec (what to collect, when to send,
 * how to render); everything about claiming the day, recipients, transports and history is here, once.
 *
 *   turned off / already ran today   → no run recorded (nothing was attempted)
 *   nothing to report                → CLEAR (recorded, nothing sent: "it ran and all is well" is also a result)
 *   sent                             → SENT / PARTIAL; nothing could go out → SKIPPED / FAILED, the day is given back so the next call
 *                                      (every 15 minutes while it is due) tries again, and a failure notice goes out once.
 * A test (`testTo`) sends to that one address only, whatever the data says, and touches nothing else.
 */
export interface Rendered {
  subject: string;
  html: string;
  /** Slack mrkdwn text. */
  slackText: string;
}

export interface AlertSpec<T> {
  kind: ReportKind;
  marker: AlertMarker;
  slackName: { username: string; iconEmoji: string };
  enabled: (s: OrgSettings) => boolean;
  lastRunOn: (s: OrgSettings) => string | null;
  collect: (organizationId: string, settings: OrgSettings, now: Date) => Promise<T>;
  /** How many things the report lists. */
  items: (data: T) => number;
  /** Whether this run should send (false = CLEAR). */
  shouldSend: (data: T, now: Date) => boolean;
  render: (data: T, now: Date, opts: { test: boolean }) => Rendered;
}

export interface AlertResult {
  organizationId: string;
  /** Something went out. */
  sent: boolean;
  status: RunStatus | null;
  reason?: string;
  items?: number;
  email?: ChannelOutcome;
  slack?: ChannelOutcome;
}

export interface AlertDeps {
  email: typeof sendSystemEmail;
  /** The alert in Slack: a private message to the alert recipient, never the team channel (that only gets the daily and weekly report). */
  slack: (text: string, as: { username: string; iconEmoji: string }) => Promise<ChannelOutcome>;
  notice: typeof sendFailureNotice;
}

export async function runAlert<T>(spec: AlertSpec<T>, organizationId: string, opts: { testTo?: string; now?: Date } = {}, deps: Partial<AlertDeps> = {}): Promise<AlertResult> {
  const now = opts.now ?? new Date();
  const email = deps.email ?? sendSystemEmail;
  const slack = deps.slack ?? ((text: string, as: { username: string; iconEmoji: string }) => postAlertDm(text, process.env, as));
  const notice = deps.notice ?? sendFailureNotice;
  const settings = await getOrgSettings(organizationId);
  const day = istDate(now);
  const test = !!opts.testTo;
  const previous = spec.lastRunOn(settings);

  if (!test) {
    if (!spec.enabled(settings)) return { organizationId, sent: false, status: null, reason: 'turned off' };
    if (previous === day || !(await claimDay(organizationId, spec.marker, day))) return { organizationId, sent: false, status: null, reason: `already ran for ${day}` };
  }
  const track = async (status: RunStatus, extra: { items?: number | null; email?: string | null; slack?: string | null; error?: string | null } = {}) => {
    if (test) return;
    const run = await recordRun({ organizationId, kind: spec.kind, period: day, status, now, ...extra });
    if (run?.noticeDue) await notice(run, { organizationId, kind: spec.kind, period: day, status, attempts: run.attempts, ...extra });
  };

  try {
    const data = await spec.collect(organizationId, settings, now);
    const items = spec.items(data);
    if (!test && !spec.shouldSend(data, now)) {
      await track('CLEAR', { items });
      return { organizationId, sent: false, status: 'CLEAR', reason: 'nothing to report', items };
    }
    const out = spec.render(data, now, { test });
    const r = await alertRecipients(organizationId, settings);
    const e = await email({
      organizationId, senderAccountId: settings.senderAccountId, to: test ? [opts.testTo!] : r.to, cc: test ? [] : r.cc, visible: test || r.visible,
      subject: test ? `[Test] ${out.subject}` : out.subject, html: out.html,
    });
    const s = !test && settings.digest.slack ? await slack(out.slackText, spec.slackName) : undefined;
    const outcomes = [e, s].filter((o): o is ChannelOutcome => o !== undefined);
    const wentOut = outcomes.some((o) => o.startsWith('SENT'));
    const anyFailed = outcomes.some((o) => o.startsWith('FAILED'));
    const status: RunStatus = wentOut ? (anyFailed ? 'PARTIAL' : 'SENT') : anyFailed ? 'FAILED' : 'SKIPPED';
    if (!test && !wentOut) await releaseDay(organizationId, spec.marker, day, previous);
    await track(status, { items, email: e, slack: s ?? null });
    return { organizationId, sent: wentOut, status, items, email: e, slack: s };
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    if (!test) await releaseDay(organizationId, spec.marker, day, previous).catch(() => undefined);
    await track('FAILED', { error: message });
    return { organizationId, sent: false, status: 'FAILED', reason: `error: ${message}` };
  }
}
