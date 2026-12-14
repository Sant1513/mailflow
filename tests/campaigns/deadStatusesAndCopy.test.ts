import { readFileSync } from 'node:fs';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { CampaignStatus } from '@prisma/client';
import { STARTED_STATUSES, hasSentMail } from '@/lib/campaigns/analyticsAvailable';
import { auditPurgeInfo } from '@/lib/retention/auditPurge';

/** Package A, item 0.10: CAMP-10 (Analytics whenever mail went out, no dead statuses), CAMP-25 (batches copy and polling), ADM-19 (retention says what it does). */

const src = (p: string) => readFileSync(new URL(`../../${p}`, import.meta.url), 'utf8').replace(/\r\n/g, '\n');

describe('campaign detail: Analytics toggle (CAMP-10)', () => {
  it('is available for any campaign that has sent at least one email, in any status', () => {
    expect(hasSentMail([{ sentCount: 39 }])).toBe(true); // RUNNING / PAUSED / CANCELLED with mail out
    expect(hasSentMail([{ sentCount: 0 }, { sentCount: 1 }])).toBe(true);
    expect(hasSentMail([{ sentCount: 0 }])).toBe(false);
    expect(hasSentMail([])).toBe(false);
    expect(hasSentMail(undefined)).toBe(false);
  });
  it('the page uses it, and names only statuses that exist', () => {
    const page = src('app/(app)/campaigns/[id]/page.tsx');
    // The Analytics toggle follows lib/campaigns/pageView.ts hasResults (package F's results-first page), which takes the same rule.
    expect(page).toContain('campaignHasResults(');
    expect(page).not.toMatch(/'SENDING'/);
    expect(page).not.toMatch(/'FAILED', 'PARTIALLY_FAILED'|'PARTIALLY_FAILED', 'FAILED'|'COMPLETED', 'FAILED'/);
    for (const s of STARTED_STATUSES) expect(Object.keys(CampaignStatus)).toContain(s);
  });
});

describe('batches page copy matches the code (CAMP-25)', () => {
  it('the header text is built from the polling interval, never "5s" by hand', () => {
    const page = src('app/(app)/batches/page.tsx');
    expect(page).toContain('const POLL_MS = 15_000');
    expect(page).toContain('${POLL_MS / 1000} s');
    expect(page).not.toMatch(/every 5s/);
    expect(page).toContain('}, POLL_MS)');
    expect(page).toMatch(/>Created<\/th>/); // the column is createdAt, not "Started"
    expect(page).not.toMatch(/>Started<\/th>/);
  });
  it('polls only for batches that move: a paused batch does not count', () => {
    const page = src('app/(app)/batches/page.tsx');
    expect(page).toContain('meta.activeCount - meta.pausedCount');
    expect(page).toContain('if (moving === 0) return;');
  });
});

const db = vi.hoisted(() => ({
  batch: { findMany: vi.fn(async () => [] as unknown[]), count: vi.fn() },
  emailJob: { groupBy: vi.fn(async () => []) },
}));
vi.mock('@/lib/db/client', () => ({ prisma: db }));
vi.mock('@/lib/auth/session', () => ({ requireSession: vi.fn(async () => ({ workspaceId: 'w1', role: 'ADMIN', organizationId: 'o1' })), ForbiddenError: class extends Error {}, UnauthorizedError: class extends Error {}, OrgLockedError: class extends Error {} }));
vi.mock('@/lib/permissions/workspace', () => ({ resolveWorkspaceId: vi.fn(async () => 'w1') }));

describe('GET /api/batches reports how many are paused', () => {
  beforeEach(() => vi.clearAllMocks());
  it('returns pausedCount next to activeCount', async () => {
    const { GET } = await import('@/app/api/batches/route');
    db.batch.count.mockImplementation(async (args: { where: { status?: unknown } }) => {
      const st = args.where.status as { in?: string[] } | string | undefined;
      if (st === 'PAUSED') return 1;
      if (typeof st === 'object' && st?.in) return 3;
      return 7;
    });
    const body = await (await GET(new Request('http://x/api/batches'), {} as never)).json();
    expect(body.activeCount).toBe(3);
    expect(body.pausedCount).toBe(1);
  });
});

describe('Data retention panel states what really happens (ADM-19)', () => {
  const NOW = new Date('2026-12-14T00:00:00Z');
  it('first purge is the day the oldest audit row turns one keep-period old', () => {
    const info = auditPurgeInfo(new Date('2026-09-05T08:00:00Z'), 365, NOW);
    expect(info.keepDays).toBe(365);
    expect(info.firstPurgeOn?.slice(0, 10)).toBe('2027-09-05');
    expect(info.purgeDue).toBe(false);
  });
  it('flags rows that are already past it, and handles an empty log', () => {
    expect(auditPurgeInfo(new Date('2025-01-01T00:00:00Z'), 365, NOW).purgeDue).toBe(true);
    expect(auditPurgeInfo(null, 365, NOW)).toEqual({ keepDays: 365, oldestAt: null, firstPurgeOn: null, purgeDue: false });
  });
  it('the panel no longer says everything is kept forever', () => {
    const panel = src('components/admin/RetentionPanel.tsx');
    expect(panel).not.toContain('everything is kept forever');
    expect(panel).toContain('data-audit-purge');
  });
});
