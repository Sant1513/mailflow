import { beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * Assignment, resolution and follow-up notices in Slack are private messages: to the person they are about when they have a Slack id,
 * else to the alert recipient, and never to the team channel (which only gets the daily and weekly report). No real Slack or database.
 */
const GROUP = 'C0GROUPCHAN';
const posts = vi.hoisted(() => [] as Array<Record<string, unknown>>);
const reactions = vi.hoisted(() => [] as unknown[]);
const settings = vi.hoisted(() => ({ row: null as null | Record<string, unknown> }));
const db = vi.hoisted(() => ({
  conversation: { findUnique: vi.fn(), update: vi.fn() },
  user: { findUnique: vi.fn() },
  notification: { create: vi.fn(async () => ({})) },
  emailProviderAccount: { findUnique: vi.fn(async () => null) },
  integrationSettings: { findUnique: vi.fn(async () => settings.row) },
  followUp: { findMany: vi.fn(), update: vi.fn(async () => ({})) },
}));

vi.mock('@/lib/db/client', () => ({ prisma: db }));
vi.mock('@/lib/email/gmail', () => ({ GmailProvider: class {} }));
vi.mock('@/lib/audit/log', () => ({ audit: vi.fn(async () => undefined) }));
vi.mock('@/lib/cron/auth', () => ({ cronAuthorised: () => true }));
vi.mock('@/lib/slack/client', async (orig) => {
  const real = await orig<typeof import('@/lib/slack/client')>();
  return {
    ...real,
    SlackClient: {
      fromEnv: () => ({
        postMessage: async (input: Record<string, unknown>) => { posts.push(input); return { ok: true, data: { ts: '1.2', channel: 'D123' } }; },
        addReaction: async (...a: unknown[]) => { reactions.push(a); return { ok: true }; },
      }),
    },
  };
});

const { notifyAssignment, notifyResolution } = await import('@/lib/conversations/notify');
const { GET: followUps } = await import('@/app/api/cron/follow-ups/route');
const { dmTarget, alertSlackUserId, ALERT_SLACK_USER_ID } = await import('@/lib/slack/client');

const session = { userId: 'actor', name: 'Asha', email: 'asha@x.example.com', homeWorkspaceId: null } as never;
const conv = {
  id: 'cv1', subject: 'Interview slot', recipientEmail: 'rec@x.example.com', workspaceId: 'ws1', organizationId: 'org1', emailProviderAccountId: 'acc1', assigneeId: 'u2',
  notifyEmailAccountId: null, notifyEmailMessageId: null, notifyEmailThreadId: null,
  // an old conversation that still carries a thread in the group channel: it must not be used any more
  notifySlackChannelId: GROUP, notifySlackThreadTs: '9.9',
  contact: { name: 'Rec Ruiter' }, messages: [],
};

beforeEach(() => {
  posts.length = 0;
  reactions.length = 0;
  settings.row = { slackChannelId: GROUP, slackNotifyAssignments: true, slackNotifyResolutions: true, slackNotifyFollowUps: true };
  db.conversation.findUnique.mockResolvedValue(conv);
  db.conversation.update.mockClear();
  db.user.findUnique.mockResolvedValue({ id: 'u2', name: 'Rahul Sharma', email: 'rahul@x.example.com', slackUserId: 'U0RAHUL1' });
  db.followUp.update.mockClear();
});

describe('dmTarget', () => {
  it('uses the person\'s Slack id, else the alert recipient (env first, built-in default last)', () => {
    expect(dmTarget('U0ABC123', {})).toBe('U0ABC123');
    expect(dmTarget('  U0ABC123 ', {})).toBe('U0ABC123');
    expect(dmTarget(null, {})).toBe(ALERT_SLACK_USER_ID);
    expect(dmTarget('', { SLACK_ALERT_USER_ID: 'U0OWNER99' })).toBe('U0OWNER99');
    expect(alertSlackUserId({ SLACK_ALERT_USER_ID: ' ' })).toBe(ALERT_SLACK_USER_ID);
  });
});

describe('assignment notice', () => {
  it('goes to the assignee as a private message, not to the channel, and starts no thread', async () => {
    const out = await notifyAssignment('cv1', 'u2', session);
    expect(out.slack).toBe('SENT to U0RAHUL1');
    expect(posts).toHaveLength(1);
    expect(posts[0]).toMatchObject({ channel: 'U0RAHUL1' });
    expect(posts[0]).not.toHaveProperty('threadTs');
    expect(posts.some((p) => p.channel === GROUP)).toBe(false);
    expect(String(posts[0]!.text)).toContain('<@U0RAHUL1>');
    // nothing stored as a Slack thread any more
    expect(db.conversation.update).not.toHaveBeenCalledWith(expect.objectContaining({ data: expect.objectContaining({ notifySlackThreadTs: expect.anything() }) }));
  });

  it('an assignee with no Slack id: the alert recipient gets it, naming them', async () => {
    db.user.findUnique.mockResolvedValue({ id: 'u2', name: 'Rahul Sharma', email: 'rahul@x.example.com', slackUserId: null });
    const out = await notifyAssignment('cv1', 'u2', session);
    expect(posts).toHaveLength(1);
    expect(posts[0]).toMatchObject({ channel: ALERT_SLACK_USER_ID });
    expect(String(posts[0]!.text)).toContain('Rahul Sharma');
    expect(out.slack).toContain('sent to the alert recipient');
  });

  it('switched off, or Slack never configured for the organisation: nothing is posted anywhere', async () => {
    settings.row = { slackChannelId: GROUP, slackNotifyAssignments: false };
    expect((await notifyAssignment('cv1', 'u2', session)).slack).toContain('off');
    settings.row = null;
    expect((await notifyAssignment('cv1', 'u2', session)).slack).toContain('off');
    expect(posts).toHaveLength(0);
  });
});

describe('resolution notice', () => {
  it('is a private message even when the conversation has an old thread in the channel', async () => {
    const out = await notifyResolution('cv1', 'RESOLVED', session);
    expect(out.slack).toBe('SENT to U0RAHUL1');
    expect(posts).toHaveLength(1);
    expect(posts[0]).toMatchObject({ channel: 'U0RAHUL1' });
    expect(posts[0]).not.toHaveProperty('threadTs');
    expect(reactions).toHaveLength(0);
  });

  it('with nobody assigned it goes to the alert recipient', async () => {
    db.conversation.findUnique.mockResolvedValue({ ...conv, assigneeId: null });
    await notifyResolution('cv1', 'CLOSED', session);
    expect(posts[0]).toMatchObject({ channel: ALERT_SLACK_USER_ID });
  });

  it('switched off: nothing is posted', async () => {
    settings.row = { slackChannelId: GROUP, slackNotifyResolutions: false };
    expect((await notifyResolution('cv1', 'RESOLVED', session)).slack).toContain('off');
    expect(posts).toHaveLength(0);
  });
});

describe('follow-up reminder', () => {
  const due = () => ({
    id: 'f1', note: 'call back', conversation: { id: 'cv1', subject: 'Interview slot', recipientEmail: 'rec@x.example.com', organizationId: 'org1', workspaceId: 'ws1', assigneeId: 'u2', ownerId: 'u3', notifySlackChannelId: GROUP, notifySlackThreadTs: '9.9', contact: { name: 'Rec Ruiter' } },
  });

  it('is a private message to the person it is about, never a reply or broadcast in the channel thread', async () => {
    db.followUp.findMany.mockResolvedValue([due()]);
    const res = await followUps(new Request('http://x/api/cron/follow-ups'));
    const body = await res.json();
    expect(body.results[0].slack).toBe('SENT');
    expect(posts).toHaveLength(1);
    expect(posts[0]).toMatchObject({ channel: 'U0RAHUL1' });
    expect(posts[0]).not.toHaveProperty('threadTs');
    expect(posts[0]).not.toHaveProperty('broadcast');
    expect(db.followUp.update).toHaveBeenCalledTimes(1); // still exactly one reminder
  });

  it('a person with no Slack id: the alert recipient gets it', async () => {
    db.followUp.findMany.mockResolvedValue([due()]);
    db.user.findUnique.mockResolvedValue({ id: 'u2', name: 'Rahul Sharma', slackUserId: null });
    await followUps(new Request('http://x/api/cron/follow-ups'));
    expect(posts[0]).toMatchObject({ channel: ALERT_SLACK_USER_ID });
  });

  it('switched off: nothing is posted, the in-app reminder and the once-only marker still happen', async () => {
    db.followUp.findMany.mockResolvedValue([due()]);
    settings.row = { slackNotifyFollowUps: false };
    const body = await (await followUps(new Request('http://x/api/cron/follow-ups'))).json();
    expect(body.results[0]).toMatchObject({ inApp: 'SENT', slack: 'SKIPPED: off' });
    expect(posts).toHaveLength(0);
    expect(db.followUp.update).toHaveBeenCalledTimes(1);
  });
});
