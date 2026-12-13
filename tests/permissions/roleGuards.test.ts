import { beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * Package A, item 0.9: ADM-13 (assignee picker by team), ADM-26 (bounce-scan names only your own mailboxes),
 * CAMP-11 (reviewer remarks never reach a non-reviewer's JSON).
 */

const db = vi.hoisted(() => ({
  user: { findMany: vi.fn(async () => [] as unknown[]) },
  campaign: { findMany: vi.fn(async () => [] as unknown[]) },
  emailTrackingEvent: { groupBy: vi.fn(async () => []) },
  emailProviderAccount: { findMany: vi.fn(async () => [] as unknown[]) },
  workspace: { findMany: vi.fn(async () => []) },
  emailSuppression: { groupBy: vi.fn(async () => []) },
  templateVersion: { findFirst: vi.fn(async () => null) },
  auditLog: { findFirst: vi.fn(async () => null), create: vi.fn(async () => ({})) },
}));
vi.mock('@/lib/db/client', () => ({ prisma: db }));

const sess = vi.hoisted(() => ({ cur: { userId: 'u1', organizationId: 'o1', orgUnitId: 'neev', workspaceId: 'w1', role: 'OPERATOR', viewingAs: undefined } as any }));
vi.mock('@/lib/auth/session', () => ({
  requireSession: vi.fn(async () => sess.cur),
  isSuperAdmin: (s: { role: string }) => s.role === 'SUPER_ADMIN',
  ForbiddenError: class extends Error {},
  UnauthorizedError: class extends Error {},
  OrgLockedError: class extends Error {},
}));
vi.mock('@/lib/permissions/workspace', () => ({ resolveWorkspaceId: vi.fn(async () => 'w1'), requireCanWrite: vi.fn() }));
const campaignRow = { id: 'c1', name: 'Dec', status: 'REJECTED', workspaceId: 'w1', createdById: 'u1', templateId: 't1', approvalRemarks: 'internal: sender is risky', rejectionReason: 'Fix the subject', batches: [] };
vi.mock('@/lib/campaigns/context', () => ({ loadCampaignForSession: vi.fn(async () => campaignRow), senderAccountFor: vi.fn(async () => null) }));

const members = await import('@/app/api/members/route');
const list = await import('@/app/api/campaigns/route');
const one = await import('@/app/api/campaigns/[id]/route');
const scanRoute = await import('@/app/api/suppressions/scan-status/route');
const { forViewer, canSeeReviewerRemarks } = await import('@/lib/campaigns/reviewerRemarks');

const as = (role: string, over: Record<string, unknown> = {}) => { sess.cur = { userId: 'u1', organizationId: 'o1', orgUnitId: 'neev', workspaceId: 'w1', role, viewingAs: undefined, ...over }; };
beforeEach(() => { vi.clearAllMocks(); as('OPERATOR'); });

describe('assignee picker (ADM-13)', () => {
  const whereOf = () => (db.user.findMany.mock.calls[0] as unknown as [{ where: any }])[0].where;
  it('a team member sees only their own team', async () => {
    await members.GET(new Request('http://x/api/members'), {} as never);
    expect(whereOf()).toEqual({ organizationId: 'o1', status: 'ACTIVE', orgUnitId: 'neev' });
  });
  it('an admin is scoped the same way; only a Super Admin sees the whole organisation', async () => {
    as('ADMIN');
    await members.GET(new Request('http://x/api/members'), {} as never);
    expect(whereOf().orgUnitId).toBe('neev');
    db.user.findMany.mockClear();
    as('SUPER_ADMIN');
    await members.GET(new Request('http://x/api/members'), {} as never);
    expect(whereOf()).toEqual({ organizationId: 'o1', status: 'ACTIVE' });
  });
  it('someone with no team gets only themselves', async () => {
    as('OPERATOR', { orgUnitId: null });
    await members.GET(new Request('http://x/api/members'), {} as never);
    expect(whereOf()).toMatchObject({ id: 'u1' });
  });
});

describe('reviewer remarks (CAMP-11)', () => {
  it('forViewer drops the remarks for operators and viewers, keeps everything else', () => {
    expect(canSeeReviewerRemarks('ADMIN')).toBe(true);
    expect(canSeeReviewerRemarks('SUPER_ADMIN')).toBe(true);
    expect(canSeeReviewerRemarks('OPERATOR')).toBe(false);
    expect(canSeeReviewerRemarks('VIEWER')).toBe(false);
    expect(canSeeReviewerRemarks(undefined)).toBe(false);
    const out = forViewer({ id: 'c', approvalRemarks: 'x', rejectionReason: 'y' }, 'VIEWER');
    expect('approvalRemarks' in out).toBe(false);
    expect(out.rejectionReason).toBe('y');
  });
  it('GET /api/campaigns/:id leaves them out for an operator and keeps them for an admin', async () => {
    const get = () => one.GET(new Request('http://x/api/campaigns/c1'), { params: { id: 'c1' } } as never).then((r) => r.json());
    expect((await get()).campaign.approvalRemarks).toBeUndefined();
    expect((await get()).campaign.rejectionReason).toBe('Fix the subject');
    as('ADMIN');
    expect((await get()).campaign.approvalRemarks).toBe('internal: sender is risky');
  });
  it('GET /api/campaigns (the list) too', async () => {
    db.campaign.findMany.mockResolvedValue([{ ...campaignRow }]);
    const get = () => list.GET(new Request('http://x/api/campaigns'), {} as never).then((r) => r.json());
    expect((await get()).campaigns[0].approvalRemarks).toBeUndefined();
    as('SUPER_ADMIN');
    expect((await get()).campaigns[0].approvalRemarks).toBe('internal: sender is risky');
  });
});

describe('bounce-scan status (ADM-26)', () => {
  const acct = (email: string, userId: string, over: Record<string, unknown> = {}) => ({ emailAddress: email, userId, status: 'CONNECTED', refreshTokenEnc: 'x', bounceScanAt: new Date(), bounceScanError: null, bounceScanNotices: 1, ...over });
  const rows = [
    acct('mine@x.com', 'u1', { bounceScanError: 'could not read 2' }),
    acct('colleague@x.com', 'u2', { bounceScanError: 'token expired' }),
    acct('gone@x.com', 'u3', { status: 'DISCONNECTED', refreshTokenEnc: null }),
    acct('fine@x.com', 'u2'),
  ];
  it('a non-admin sees their own failing mailbox by address and the others as a number', async () => {
    db.emailProviderAccount.findMany.mockResolvedValue(rows);
    const body = await (await scanRoute.GET(new Request('http://x/api/suppressions/scan-status'), {} as never)).json();
    expect(body.failing).toEqual([{ email: 'mine@x.com', error: 'could not read 2' }]);
    expect(body.unreadable).toEqual([]);
    expect(body.othersNotChecked).toBe(2);
    expect(JSON.stringify(body)).not.toContain('colleague@x.com');
    expect(JSON.stringify(body)).not.toContain('gone@x.com');
    expect(body.connected).toBe(3); // the totals stay organisation-wide numbers
    expect(body.mailboxes).toBeUndefined();
    expect(body.canSync).toBe(false);
  });
  it('a Super Admin still gets every address', async () => {
    as('SUPER_ADMIN');
    db.emailProviderAccount.findMany.mockResolvedValue(rows);
    db.user.findMany.mockResolvedValue([]);
    const body = await (await scanRoute.GET(new Request('http://x/api/suppressions/scan-status'), {} as never)).json();
    expect(body.failing.map((f: { email: string }) => f.email).sort()).toEqual(['colleague@x.com', 'mine@x.com']);
    expect(body.unreadable.map((f: { email: string }) => f.email)).toEqual(['gone@x.com']);
    expect(body.othersNotChecked).toBeUndefined();
  });
});
