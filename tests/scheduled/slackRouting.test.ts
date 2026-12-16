import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * Where Slack messages go: the team channel gets the daily and weekly report only; everything else MailFlow says in Slack (the two
 * scheduled alerts, failure notices, warnings) is a private message. No real Slack: fetch and every transport are mocked.
 */
const notify = vi.hoisted(() => ({
  postAlertDm: vi.fn(async (..._a: unknown[]) => 'SENT to U1'),
  postSystemSlack: vi.fn(async (..._a: unknown[]) => 'SENT to C1'),
  postReportImage: vi.fn(async (..._a: unknown[]) => 'SENT to C1 (picture)'),
  sendSystemEmail: vi.fn(async (..._a: unknown[]) => 'SENT to 1 from a@x.example.com'),
}));
vi.mock('@/lib/db/client', () => ({ prisma: {} }));
vi.mock('@/lib/email/gmail', () => ({ GmailProvider: class {} }));

describe('postAlertDm (the private message)', () => {
  const calls: Array<{ url: string; body: Record<string, unknown> }> = [];
  let refuseCustomName = false;

  beforeEach(() => {
    calls.length = 0;
    refuseCustomName = false;
    vi.stubGlobal('fetch', vi.fn(async (url: string, init: { body: string }) => {
      const body = JSON.parse(init.body) as Record<string, unknown>;
      calls.push({ url, body });
      const refused = refuseCustomName && ('username' in body || 'icon_emoji' in body);
      return { status: 200, json: async () => (refused ? { ok: false, error: 'missing_scope' } : { ok: true, ts: '1.2', channel: 'D1' }) } as unknown as Response;
    }));
  });
  afterEach(() => vi.unstubAllGlobals());

  it('goes to the alert recipient (a user id, never a channel) under the report\'s own name and icon', async () => {
    const { postAlertDm } = await import('@/lib/notify/system');
    const r = await postAlertDm('Exceptions report', { SLACK_BOT_TOKEN: 'xoxb-test', SLACK_ALERT_USER_ID: 'U0TESTUSER' }, { username: 'MailFlow Exceptions', iconEmoji: ':rotating_light:' });
    expect(r).toBe('SENT to U0TESTUSER');
    expect(calls).toHaveLength(1);
    expect(calls[0]!.url).toContain('chat.postMessage');
    expect(calls[0]!.body).toMatchObject({ channel: 'U0TESTUSER', text: 'Exceptions report', username: 'MailFlow Exceptions', icon_emoji: ':rotating_light:' });
  });

  it('a plain warning carries no custom name (unchanged for the existing callers)', async () => {
    const { postAlertDm } = await import('@/lib/notify/system');
    await postAlertDm(':warning: disk', { SLACK_BOT_TOKEN: 'xoxb-test', SLACK_ALERT_USER_ID: 'U0TESTUSER' });
    expect(calls[0]!.body).not.toHaveProperty('username');
    expect(calls[0]!.body).not.toHaveProperty('icon_emoji');
  });

  it('if Slack refuses the custom name or icon the message still arrives, under the app\'s own name', async () => {
    refuseCustomName = true;
    const { postAlertDm } = await import('@/lib/notify/system');
    const r = await postAlertDm('Deliverability', { SLACK_BOT_TOKEN: 'xoxb-test', SLACK_ALERT_USER_ID: 'U0TESTUSER' }, { username: 'MailFlow Deliverability', iconEmoji: ':mailbox_with_mail:' });
    expect(r).toBe('SENT to U0TESTUSER');
    expect(calls).toHaveLength(2);
    expect(calls[1]!.body).toEqual(expect.objectContaining({ channel: 'U0TESTUSER', text: 'Deliverability' }));
    expect(calls[1]!.body).not.toHaveProperty('username');
  });

  it('without a Slack token nothing is attempted and it says so (it never falls back to the channel)', async () => {
    const { postAlertDm } = await import('@/lib/notify/system');
    expect(await postAlertDm('x', {}, { username: 'MailFlow Exceptions' })).toBe('SKIPPED: Slack is not configured');
    expect(calls).toHaveLength(0);
  });
});

describe('the two scheduled alerts in Slack', () => {
  const settings = {
    digest: { slack: true, slackChannel: 'C0GROUPCHAN', to: [], cc: [], emailAdmins: true, extraEmails: [] },
    senderAccountId: null,
    alerts: {},
  };

  beforeEach(() => {
    vi.resetModules();
    Object.values(notify).forEach((f) => f.mockClear());
    vi.doMock('@/lib/notify/system', () => ({ ...notify, emailsForRoles: vi.fn(async () => ['a@x.example.com']) }));
    vi.doMock('@/lib/settings/org', () => ({ getOrgSettings: vi.fn(async () => settings) }));
    vi.doMock('@/lib/digest/dispatch', () => ({ istDate: () => '2026-12-16' }));
    vi.doMock('@/lib/scheduled/claim', () => ({ claimDay: vi.fn(async () => true), releaseDay: vi.fn(async () => undefined) }));
    vi.doMock('@/lib/scheduled/failureNotice', () => ({ sendFailureNotice: vi.fn(async () => ({ inApp: 0, slack: 'SKIPPED' })) }));
    vi.doMock('@/lib/scheduled/runHistory', () => ({ recordRun: vi.fn(async () => ({ id: 'r1', attempts: 1, status: 'SENT', noticeDue: false })) }));
  });

  const spec = {
    kind: 'EXCEPTIONS_REPORT',
    marker: 'lastExceptionsReportOn',
    slackName: { username: 'MailFlow Exceptions', iconEmoji: ':rotating_light:' },
    enabled: () => true,
    lastRunOn: () => null,
    collect: async () => ({ n: 2 }),
    items: (d: { n: number }) => d.n,
    shouldSend: () => true,
    render: () => ({ subject: 'Exceptions report', html: '<p>x</p>', slackText: '*Exceptions report* · 2 stuck' }),
  };

  it('is a private message, not a post in the report channel, even when a report channel is set', async () => {
    const { runAlert } = await import('@/lib/scheduled/runAlert');
    const r = await runAlert(spec as never, 'org1', { now: new Date('2026-12-16T03:15:00Z') });
    expect(r).toMatchObject({ sent: true, status: 'SENT', slack: 'SENT to U1' });
    expect(notify.postAlertDm).toHaveBeenCalledTimes(1);
    expect(notify.postAlertDm.mock.calls[0]![0]).toBe('*Exceptions report* · 2 stuck');
    expect(notify.postAlertDm.mock.calls[0]![2]).toEqual({ username: 'MailFlow Exceptions', iconEmoji: ':rotating_light:' });
    expect(notify.postSystemSlack).not.toHaveBeenCalled();
    expect(notify.postReportImage).not.toHaveBeenCalled();
  });

  it('with the report\'s Slack switch off nothing goes to Slack at all', async () => {
    settings.digest.slack = false;
    try {
      const { runAlert } = await import('@/lib/scheduled/runAlert');
      const r = await runAlert(spec as never, 'org1', { now: new Date('2026-12-16T03:15:00Z') });
      expect(r.sent).toBe(true);
      expect(notify.postAlertDm).not.toHaveBeenCalled();
      expect(notify.postSystemSlack).not.toHaveBeenCalled();
    } finally {
      settings.digest.slack = true;
    }
  });

  it('a test run (to one address) never posts to Slack', async () => {
    const { runAlert } = await import('@/lib/scheduled/runAlert');
    await runAlert(spec as never, 'org1', { now: new Date('2026-12-16T03:15:00Z'), testTo: 'owner@example.com' });
    expect(notify.postAlertDm).not.toHaveBeenCalled();
    expect(notify.postSystemSlack).not.toHaveBeenCalled();
  });
});
