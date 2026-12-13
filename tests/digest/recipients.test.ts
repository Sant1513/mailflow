import { describe, expect, it } from 'vitest';
import { dailyReportWarning, weeklyReach, weeklyReportWarning, type RecipientContext } from '@/lib/digest/recipients';
import { parseOrgSettings } from '@/lib/settings/org-schema';

/** INS-11: a report that is "on" with nobody to send it to must say so on the settings page. */

const ctx = (over: Partial<RecipientContext> = {}): RecipientContext => ({ superAdmins: 1, admins: 2, slackDefaultChannel: false, ...over });

describe('weekly report recipients', () => {
  it('warns when it is on and reaches no one (the 7 Dec state)', () => {
    const s = parseOrgSettings({ weeklyReport: { enabled: true, emailSuperAdmins: false, extraEmails: [], slack: false } });
    expect(weeklyReportWarning(s, ctx())).toMatch(/weekly report is on but has nobody/);
  });
  it('is quiet when it is off', () => {
    const s = parseOrgSettings({ weeklyReport: { enabled: false, emailSuperAdmins: false } });
    expect(weeklyReportWarning(s, ctx())).toBeNull();
  });
  it('is quiet with a Super Admin to email, an extra address or a Slack channel', () => {
    expect(weeklyReportWarning(parseOrgSettings({}), ctx())).toBeNull();
    expect(weeklyReportWarning(parseOrgSettings({ weeklyReport: { emailSuperAdmins: false, extraEmails: ['boss@x.com'] } }), ctx())).toBeNull();
    expect(weeklyReportWarning(parseOrgSettings({ weeklyReport: { emailSuperAdmins: false, slack: true, slackChannel: 'C09FEU43FK8' } }), ctx())).toBeNull();
  });
  it('"Email Super Admins" on but no active Super Admin still reaches no one', () => {
    const s = parseOrgSettings({ weeklyReport: { emailSuperAdmins: true } });
    expect(weeklyReportWarning(s, ctx({ superAdmins: 0 }))).not.toBeNull();
    expect(weeklyReach(s.weeklyReport, ctx({ superAdmins: 0 })).emails).toBe(0);
  });
  it('Slack on with no channel of its own counts only when System Settings has a notifications channel', () => {
    const s = parseOrgSettings({ weeklyReport: { emailSuperAdmins: false, slack: true, slackChannel: '' } });
    expect(weeklyReportWarning(s, ctx())).not.toBeNull();
    expect(weeklyReportWarning(s, ctx({ slackDefaultChannel: true }))).toBeNull();
  });
});

describe('daily report recipients', () => {
  it('warns when it is on and reaches no one, and not when a To address exists', () => {
    const none = parseOrgSettings({ digest: { enabled: true, emailAdmins: false, extraEmails: [], to: [], slack: false } });
    expect(dailyReportWarning(none, ctx())).toMatch(/daily report is on but has nobody/);
    const visible = parseOrgSettings({ digest: { emailAdmins: false, slack: false, to: ['lead@x.com'] } });
    expect(dailyReportWarning(visible, ctx())).toBeNull();
  });
});
