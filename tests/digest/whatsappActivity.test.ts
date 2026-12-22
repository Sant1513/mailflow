import { describe, expect, it, vi } from 'vitest';

vi.mock('@/lib/db/client', () => ({ prisma: {} }));

import { type DailyActivity, hasActivity } from '@/lib/digest/dailyActivity';
import { renderDailyEmail, renderDailySlackLine, renderReportSlack } from '@/lib/digest/dailyEmail';
import type { NeedsAttention } from '@/lib/digest/needsAttention';
import { summariseWhatsApp, whatsappHeadline, type WhatsAppReportRow } from '@/lib/digest/whatsappActivity';

const t = (iso: string) => new Date(iso);
const FROM = t('2026-12-21T14:30:00Z'); // Mon 8 PM IST
const TO = t('2026-12-22T14:30:00Z'); // Tue 8 PM IST
const IN = t('2026-12-22T06:00:00Z');
const BEFORE = t('2026-12-20T06:00:00Z');
const names = { campaigns: new Map([['prep', 'Prep Call'], ['optin', 'Opt in']]), users: new Map([['u1', 'Asha Rao'], ['u2', 'Dev Patel']]) };

function row(over: Partial<WhatsAppReportRow>): WhatsAppReportRow {
  return { sendId: 's1', campaignId: 'prep', createdById: 'u1', tracking: 'ON', phone: '919000000001', status: 'ACCEPTED', acceptedAt: IN, deliveredAt: null, readAt: null, failedAt: null, claimedAt: IN, repliedAt: null, rateInr: 0.145, ...over };
}

describe('WhatsApp Sender in the report: the numbers', () => {
  const rows: WhatsAppReportRow[] = [
    row({ phone: '919000000001', status: 'READ', deliveredAt: IN, readAt: IN, repliedAt: IN }), // delivered + read + replied
    row({ phone: '919000000002', status: 'DELIVERED', deliveredAt: IN }), // delivered
    row({ phone: '919000000003' }), // handed over, nothing heard yet
    row({ sendId: 's2', campaignId: 'optin', createdById: 'u2', phone: '919000000001', status: 'DELIVERED', deliveredAt: IN, rateInr: 1.09 }), // the same person, another campaign and sender
    row({ phone: '919000000004', status: 'FAILED', acceptedAt: null, failedAt: IN }), // refused inside the window
    row({ phone: '919000000005', status: 'UNCERTAIN', acceptedAt: null, claimedAt: IN }), // the answer was lost
    row({ phone: '919000000006', status: 'DELIVERED', acceptedAt: BEFORE, deliveredAt: IN }), // handed over before the window: not this report's message
    row({ phone: '919000000007', status: 'QUEUED', acceptedAt: null, claimedAt: null }), // not sent yet
  ];

  it('counts what was handed over inside the window, with delivered, read, failed and uncertain beside it', () => {
    const w = summariseWhatsApp(rows, FROM, TO, names)!;
    expect(w.messages).toBe(4);
    expect(w.people).toBe(3); // 1, 2, 3: the person with two messages counts once
    expect(w.sends).toBe(2); // s1 and s2 (the queued row and the one handed over before the window are not in it)
    expect(w.delivered).toBe(3);
    expect(w.read).toBe(1);
    expect(w.replied).toBe(1);
    expect(w.failed).toBe(1);
    expect(w.uncertain).toBe(1);
    expect(w.tracked).toBe(true);
    expect(w.costInr).toBeCloseTo(0.145 + 0.145 + 1.09, 2); // delivered or read messages only, at the rate that applied
  });

  it('splits by campaign and by person, biggest first, and a person with two campaigns is counted once per line', () => {
    const w = summariseWhatsApp(rows, FROM, TO, names)!;
    expect(w.byCampaign.map((c) => [c.name, c.messages, c.people, c.delivered, c.read, c.failed])).toEqual([
      ['Prep Call', 3, 3, 2, 1, 1],
      ['Opt in', 1, 1, 1, 0, 0],
    ]);
    expect(w.byUser.map((u) => [u.name, u.messages, u.failed])).toEqual([
      ['Asha Rao', 3, 1],
      ['Dev Patel', 1, 0],
    ]);
  });

  it('says nothing when nothing happened in the window', () => {
    expect(summariseWhatsApp(rows, t('2026-12-30T00:00:00Z'), t('2026-12-31T00:00:00Z'), names)).toBeNull();
    expect(summariseWhatsApp([], FROM, TO, names)).toBeNull();
  });

  it('when the provider has not reported back, delivered and read are unknown and there is no cost', () => {
    const w = summariseWhatsApp([row({ tracking: 'OFF' }), row({ tracking: 'OFF', phone: '919000000009' })], FROM, TO, names)!;
    expect(w.messages).toBe(2);
    expect(w.tracked).toBe(false);
    expect(w.costInr).toBeNull();
  });

  it('a removed campaign or user does not break it', () => {
    const w = summariseWhatsApp([row({ campaignId: 'gone', createdById: 'nobody' })], FROM, TO, names)!;
    expect(w.byCampaign[0]!.name).toBe('A campaign that was removed');
    expect(w.byUser[0]!.name).toBe('Unknown user');
  });

  it('reads well in a subject or caption', () => {
    expect(whatsappHeadline(summariseWhatsApp(rows, FROM, TO, names)!)).toBe('4 WhatsApp messages to 3 people');
    expect(whatsappHeadline({ ...summariseWhatsApp(rows, FROM, TO, names)!, messages: 1, people: 1 })).toBe('1 WhatsApp message to 1 person');
  });
});

describe('WhatsApp Sender in the report: how it is shown', () => {
  const base = (): DailyActivity => ({
    kind: 'daily',
    previous: null,
    from: FROM,
    to: TO,
    ymd: '2026-12-22',
    segments: [{ label: 'Tuesday until 8 PM', main: true, emails: 0, people: 0, replies: 0 }],
    totals: { emails: 0, people: 0, failed: 0, borrowed: 0, senders: 0, mailboxes: 0, replies: 0, replyRate: null },
    bySource: [],
    users: [],
    pairs: [],
    inbox: [],
    inboxTotal: { received: 0, pending: 0, closed: 0, frtDay: null, artDay: null, frt30: null, art30: null },
  });
  const d: NeedsAttention = { generatedAt: TO, expiringDocuments: [], slaBreaches: [], pendingCampaigns: [], pendingUsers: [], unansweredReplies: [] };
  const w = summariseWhatsApp(
    [
      row({ status: 'READ', deliveredAt: IN, readAt: IN }),
      row({ phone: '919000000002', status: 'DELIVERED', deliveredAt: IN }),
      row({ sendId: 's2', campaignId: 'optin', createdById: 'u2', phone: '919000000003', status: 'UNCERTAIN', acceptedAt: null, claimedAt: IN }),
    ],
    FROM,
    TO,
    names,
  )!;

  it('the email, the Slack message and the one-line forms carry the WhatsApp numbers', () => {
    const a: DailyActivity = { ...base(), whatsapp: w };
    const { subject, html } = renderDailyEmail(a, d);
    expect(subject).toContain('0 emails, 0 replies, 2 WhatsApp');
    expect(html).toContain('0 emails · 0 people · 0 replies · 2 WhatsApp');
    expect(html).toContain('WhatsApp sends');
    expect(html).toContain('Prep Call');
    expect(html).toContain('Answer lost'); // an uncertain message is called out
    expect(html).toContain('0.29'); // cost so far: two delivered messages at 0.145

    const slack = renderReportSlack(a, d);
    const all = JSON.stringify(slack.blocks);
    expect(all).toContain('💬 WhatsApp');
    expect(all).toContain('2 WhatsApp messages to 2 people');
    expect(all).toContain('1 with a lost answer');
    expect(slack.text).toContain('2 WhatsApp messages to 2 people');
    for (const b of slack.blocks as { text?: { text: string } }[]) expect((b.text?.text ?? '').length).toBeLessThanOrEqual(3000);
    expect(renderDailySlackLine(a)).toContain('2 WhatsApp messages to 2 people');
  });

  it('with no WhatsApp in the window the report is exactly as before', () => {
    const a = base();
    const { subject, html } = renderDailyEmail(a, d);
    expect(subject).not.toContain('WhatsApp');
    expect(html).not.toContain('WhatsApp');
    expect(JSON.stringify(renderReportSlack(a, d).blocks)).not.toContain('WhatsApp');
    expect(renderDailySlackLine(a)).not.toContain('WhatsApp');
    expect(hasActivity(a)).toBe(false);
    expect(hasActivity({ ...a, whatsapp: w })).toBe(true);
  });

  it('without delivery tracking the email shows a dash and explains why', () => {
    const untracked = summariseWhatsApp([row({ tracking: 'OFF' })], FROM, TO, names)!;
    const { html } = renderDailyEmail({ ...base(), whatsapp: untracked }, d);
    expect(html).toContain('not tracked yet');
    expect(html).toContain('Delivery is not tracked yet');
    expect(html).toContain('needs delivery tracking');
  });
});
