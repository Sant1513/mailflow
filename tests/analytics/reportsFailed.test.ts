import { beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * INS-07: Reports showed "0% failure" for ever. A failed email never gets a sentAt, and the report's
 * window filtered on sentAt only, so FAILED could never be in it. Failures are dated by their last
 * attempt (as the dashboard and the "Failed emails" drill do).
 */

const db = {
  signingRequest: { findMany: vi.fn(async () => []) },
  campaign: { count: vi.fn(async () => 0) },
  emailJob: { groupBy: vi.fn() },
  emailTrackingEvent: { groupBy: vi.fn(async () => []) },
  conversation: { groupBy: vi.fn(async () => []) },
};
vi.mock('@/lib/db/client', () => ({ prisma: db }));
// The send, open and inbox numbers come from the metric dictionary (package B); this test is about the failed-email window only.
const none = { count: 0, of: 0, rate: null };
vi.mock('@/lib/metrics/deliverability', () => ({ deliverabilityByChannel: vi.fn(async () => ({ channels: [], total: { messages: 90, sent: 90, delivered: 90, bounced: 0, unsubscribed: 0, bounceRate: none, unsubscribeRate: none } })) }));
vi.mock('@/lib/metrics/engagement', () => ({ campaignEngagement: vi.fn(async () => ({ sent: 90, bounced: 0, delivered: 90, opened: 0, clicked: 0, replied: 0, unsubscribed: 0, openRate: none, clickRate: none, replyRate: none, bounceRate: none, unsubscribeRate: none })) }));
vi.mock('@/lib/metrics/conversations', () => ({ conversationBuckets: vi.fn(async () => ({ needsReply: 0, awaitingReply: 0, resolved: 0, unread: 0, total: 0, withHumanReply: 0, resolvedWithHumanReply: 0 })) }));
vi.mock('@/lib/auth/session', () => ({ requireSession: vi.fn(async () => ({ workspaceId: 'w1', organizationId: 'o1', role: 'ADMIN' })) }));

const { GET } = await import('@/app/api/reports/route');

beforeEach(() => vi.clearAllMocks());

describe('Reports: failed emails', () => {
  it('the email window also takes failed jobs by their last attempt', async () => {
    db.emailJob.groupBy.mockResolvedValue([]);
    await GET(new Request('http://x/api/reports?from=2026-12-01&to=2026-12-07'), {} as never);
    const where = (db.emailJob.groupBy.mock.calls[0] as unknown as [{ where: any }])[0].where;
    expect(where.campaign).toEqual({ workspaceId: 'w1' });
    const [bySent, byFailed] = where.OR;
    expect(bySent.sentAt.gte.toISOString()).toBe('2026-11-30T18:30:00.000Z');
    expect(byFailed.status).toBe('FAILED');
    expect(byFailed.lastAttemptAt.gte.toISOString()).toBe('2026-11-30T18:30:00.000Z');
    expect(byFailed.lastAttemptAt.lte.toISOString()).toBe('2026-12-07T18:29:59.999Z'); // the whole of 7 Dec IST
  });

  it('shows the failure rate and count once failed jobs are in the window', async () => {
    db.emailJob.groupBy.mockResolvedValue([
      { status: 'SENT', _count: { _all: 90 } },
      { status: 'FAILED', _count: { _all: 10 } },
    ]);
    const res = await GET(new Request('http://x/api/reports?from=2026-12-01&to=2026-12-07'), {} as never);
    const body = await res.json();
    expect(body.campaigns.emailsSent).toBe(90); // every channel's messages, from the dictionary
    expect(body.campaigns.emailsFailed).toBe(10);
    expect(body.campaigns.failureRate).toBe(10);
  });
});
