/**
 * Who a scheduled report actually reaches (INS-11). The weekly report sat "on" for weeks with nobody to
 * send it to: Email Super Admins off, no leadership addresses, Slack off. The 7 Dec run logged
 * "SKIPPED: no recipients" and nothing on screen said so. These pure functions let the settings page
 * (and anything else) say "enabled but no recipient" in words.
 */
import type { OrgSettings } from '@/lib/settings/org-schema';

export interface RecipientContext {
  /** Active Super Admins in the organisation (the weekly report's "Email Super Admins"). */
  superAdmins: number;
  /** Active Super Admins and Admins (the daily report's "Email all admins"). */
  admins: number;
  /** A notifications channel is set in System Settings, so a report with no channel of its own still posts. */
  slackDefaultChannel: boolean;
}

export interface ReportReach {
  emails: number;
  slack: boolean;
}

export function weeklyReach(w: OrgSettings['weeklyReport'], ctx: RecipientContext): ReportReach {
  return {
    emails: (w.emailSuperAdmins ? ctx.superAdmins : 0) + w.extraEmails.length,
    slack: w.slack && (!!w.slackChannel || ctx.slackDefaultChannel),
  };
}

export function dailyReach(d: OrgSettings['digest'], ctx: RecipientContext): ReportReach {
  return {
    emails: d.to.length > 0 ? d.to.length : (d.emailAdmins ? ctx.admins : 0) + d.extraEmails.length,
    slack: d.slack && (!!d.slackChannel || ctx.slackDefaultChannel),
  };
}

const fix = (what: string) => `Turn on “${what}”, add an email address, or turn on “Post to Slack” with a channel.`;

/** The warning for the weekly report, or null when it is off or has someone to send it to. */
export function weeklyReportWarning(s: OrgSettings, ctx: RecipientContext): string | null {
  if (!s.weeklyReport.enabled) return null;
  const r = weeklyReach(s.weeklyReport, ctx);
  if (r.emails > 0 || r.slack) return null;
  return `The weekly report is on but has nobody to send it to, so every Monday run is skipped. ${fix('Email Super Admins')}`;
}

/** The same for the daily report. */
export function dailyReportWarning(s: OrgSettings, ctx: RecipientContext): string | null {
  if (!s.digest.enabled) return null;
  const r = dailyReach(s.digest, ctx);
  if (r.emails > 0 || r.slack) return null;
  return `The daily report is on but has nobody to send it to, so every run is skipped. ${fix('Email all admins')}`;
}
