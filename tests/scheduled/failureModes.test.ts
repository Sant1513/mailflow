import { beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * What the scheduled reports do when the database or a rule fails (no real database: the client is mocked).
 * Recording is best effort; a rule that cannot be checked is said so and never reads as "all clear".
 */
const db = vi.hoisted(() => ({
  reportRun: { findUnique: vi.fn(), create: vi.fn(), update: vi.fn(), findFirst: vi.fn(), findMany: vi.fn() },
  campaign: { findMany: vi.fn() },
  user: { count: vi.fn() },
  integrationSettings: { findUnique: vi.fn() },
  $queryRaw: vi.fn(),
}));
vi.mock('@/lib/db/client', () => ({ prisma: db }));
vi.mock('@/lib/gmail/health', () => ({ replySyncHealth: vi.fn(async () => ({ mailboxes: 0, lagging: [], unreadable: [] })) }));

const { recordRun } = await import('@/lib/scheduled/runHistory');
const { collectExceptions, renderExceptions, EXCEPTIONS_SPEC } = await import('@/lib/scheduled/exceptions');
const { parseOrgSettings } = await import('@/lib/settings/org-schema');

const NOW = new Date('2026-12-14T04:00:00Z');

describe('recording a run is best effort', () => {
  beforeEach(() => Object.values(db.reportRun).forEach((f) => f.mockReset()));

  it('a missing ReportRun table (migration not applied yet) is logged and swallowed: the report still goes out', async () => {
    db.reportRun.findUnique.mockRejectedValue(new Error('relation "ReportRun" does not exist'));
    const quiet = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    await expect(recordRun({ organizationId: 'o', kind: 'DAILY_REPORT', period: '2026-12-14', status: 'SENT' })).resolves.toBeNull();
    expect(quiet).toHaveBeenCalledOnce();
    quiet.mockRestore();
  });

  it('two runs recording the same period at once: the loser updates instead of failing', async () => {
    db.reportRun.findUnique.mockResolvedValue(null);
    db.reportRun.create.mockRejectedValue(Object.assign(new Error('Unique constraint failed'), { code: 'P2002' }));
    db.reportRun.update.mockResolvedValue({ id: 'r1', attempts: 2, noticeAt: null });
    const r = await recordRun({ organizationId: 'o', kind: 'DAILY_REPORT', period: '2026-12-14', status: 'FAILED', error: 'x' });
    expect(r).toEqual({ id: 'r1', attempts: 2, status: 'FAILED', noticeDue: true });
    expect(db.reportRun.update).toHaveBeenCalledWith(expect.objectContaining({ data: expect.objectContaining({ attempts: { increment: 1 } }) }));
  });

  it('a notice is due once: not again for a run that already notified, and never for a run that went out', async () => {
    db.reportRun.findUnique.mockResolvedValue({ id: 'r1', attempts: 1, noticeAt: new Date() });
    db.reportRun.update.mockResolvedValue({ id: 'r1', attempts: 2, noticeAt: new Date() });
    expect((await recordRun({ organizationId: 'o', kind: 'DAILY_REPORT', period: 'p', status: 'SKIPPED' }))!.noticeDue).toBe(false);
    db.reportRun.update.mockResolvedValue({ id: 'r1', attempts: 3, noticeAt: null });
    expect((await recordRun({ organizationId: 'o', kind: 'DAILY_REPORT', period: 'p', status: 'SENT' }))!.noticeDue).toBe(false);
    expect((await recordRun({ organizationId: 'o', kind: 'DAILY_REPORT', period: 'p', status: 'CLEAR' }))!.noticeDue).toBe(false);
  });
});

describe('the exceptions report never reads "could not look" as "all clear"', () => {
  it('a rule whose query fails is listed as could not check, and that alone is worth an email', async () => {
    db.$queryRaw.mockRejectedValue(new Error('boom'));
    db.campaign.findMany.mockResolvedValue([]);
    db.user.count.mockResolvedValue(1);
    db.integrationSettings.findUnique.mockResolvedValue(null);
    db.reportRun.findFirst.mockResolvedValue(null);
    const quiet = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const data = await collectExceptions('o', parseOrgSettings({}), NOW);
    quiet.mockRestore();
    expect(data.failed).toEqual(expect.arrayContaining(['stuck campaigns', 'stuck Recruiter sends']));
    expect(data.exceptions).toEqual([]);
    expect(EXCEPTIONS_SPEC.shouldSend(data, NOW)).toBe(true);
    const out = renderExceptions(data, NOW);
    expect(out.html).toContain('Could not check: stuck campaigns, stuck Recruiter sends');
    expect(out.html).not.toContain('Nothing is stuck');
    expect(out.slackText).toContain('Could not check');
  });

  it('with nothing to report and nothing failed, it does not send', () => {
    expect(EXCEPTIONS_SPEC.shouldSend({ generatedAt: '', exceptions: [], failed: [] }, NOW)).toBe(false);
  });
});
