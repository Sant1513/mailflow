import { beforeEach, describe, expect, it, vi } from 'vitest';
import { clampGap } from '@/lib/recruiterSend/core';

/**
 * 2026-12-21: the follow-up of the 17 Dec send (its pause had been set to 1 s by hand) copied that 1 s,
 * the editor sent it back on every autosave and the API answered "Validation failed" (gapSeconds min 3),
 * so nothing typed in the draft was ever saved.
 */
describe('clampGap', () => {
  it('raises a pause below the mode minimum and keeps one above it', () => {
    expect(clampGap('INDIVIDUAL', 1)).toBe(3);
    expect(clampGap('INDIVIDUAL', 0)).toBe(3);
    expect(clampGap('INDIVIDUAL', 3)).toBe(3);
    expect(clampGap('INDIVIDUAL', 12)).toBe(12);
    expect(clampGap('BCC', 3)).toBe(30);
    expect(clampGap('BCC', 90)).toBe(90);
  });
  it('a missing or odd number still gives the minimum', () => {
    expect(clampGap('INDIVIDUAL', Number.NaN)).toBe(3);
    expect(clampGap('INDIVIDUAL', 0.4)).toBe(3);
  });
});

const db = {
  recruiterBlast: { findUnique: vi.fn(), findFirst: vi.fn(), findMany: vi.fn(), update: vi.fn(), create: vi.fn() },
  recruiterBlastGroup: { findMany: vi.fn(async (): Promise<any[]> => []) },
  recruiterBlastRecipient: { findMany: vi.fn(async (): Promise<any[]> => []), createMany: vi.fn(), findFirst: vi.fn(async () => null) },
  user: { findUnique: vi.fn(async () => ({ emailSignature: null })) },
};
vi.mock('@/lib/db/client', () => ({ prisma: db }));
vi.mock('@/lib/audit/log', () => ({ audit: vi.fn(async () => undefined) }));
vi.mock('@/lib/recruiterSend/worker', () => ({ nudgeStuckSends: vi.fn(async () => 0) }));
vi.mock('@/lib/recruiterSend/openStats', () => ({ blastOpenTotals: vi.fn(), recipientsPage: vi.fn(), withGroupOpens: vi.fn(), blastsOpenTotals: vi.fn() }));
vi.mock('@/lib/metrics/recruiter', () => ({ recruiterCountsByBlast: vi.fn(), recruiterMessageCounts: vi.fn(), recruiterRepliedWhere: {} }));
vi.mock('@/lib/queue/drain', () => ({ usageLast24h: vi.fn(), dailyLimit: vi.fn() }));
vi.mock('@/lib/recruiterSend/plan', () => ({ personalisedPreview: vi.fn(async () => ({ html: '<p>x</p>', subject: 's', recipient: null })), forgetPlan: vi.fn() }));
vi.mock('@/lib/recruiterSend/followUp', async (importOriginal) => {
  const real = await importOriginal<typeof import('@/lib/recruiterSend/followUp')>();
  return { ...real, applyAudience: vi.fn(async () => 7) };
});
vi.mock('@vercel/functions', () => ({ waitUntil: (p: Promise<unknown>) => void p }));
const session = { userId: 'u1', organizationId: 'o1', workspaceId: 'w1', role: 'ADMIN', viewingAs: null, orgUnitId: 'ou1' };
const loaded: { blast: Record<string, unknown> | null } = { blast: null };
vi.mock('@/lib/recruiterSend/access', () => ({
  requireBlastAdmin: vi.fn(async () => session),
  requireBlastReader: vi.fn(async () => session),
  loadBlast: vi.fn(async () => loaded.blast),
  sendableMailboxes: vi.fn(async () => []),
  allowedMailboxIds: vi.fn(async () => new Set<string>()),
}));
vi.mock('@/lib/orgs/units', () => ({
  orgOfSend: vi.fn(async () => 'ou1'),
  resolveSendOrg: vi.fn(async () => ({ id: 'ou1' })),
  sendableOrgs: vi.fn(async () => []),
}));

const { PATCH } = await import('@/app/api/recruiter-blasts/[id]/route');
const { POST: copyPost } = await import('@/app/api/recruiter-blasts/[id]/copy/route');
const { POST: followUpPost } = await import('@/app/api/recruiter-follow-ups/route');

const draft = { id: 'b1', organizationId: 'o1', workspaceId: 'w1', status: 'DRAFT', mode: 'INDIVIDUAL', parentBlastId: null, followUpMode: null, gapSeconds: 1, subject: 'Hi', body: '', format: 'text', includeSignature: true, html: '', plainText: '', accountIds: [] as string[], accountLimits: {}, attachmentDocumentIds: [] as string[], video: null, columns: [] as string[], emailColumn: null, toAddress: null, fromName: null, replyTo: null, ccAddresses: [] as string[], groupSize: 250, sendOrder: 'PARALLEL', name: 'Send' };

beforeEach(() => {
  vi.clearAllMocks();
  loaded.blast = draft;
  db.recruiterBlast.update.mockImplementation(async (a: any) => ({ ...draft, ...a.data }));
});

describe('saving a draft whose pause is below the minimum', () => {
  it('is accepted and stored as the minimum (it was "Validation failed" and lost the edit)', async () => {
    const res = await PATCH(new Request('http://localhost/x', { method: 'PATCH', body: JSON.stringify({ subject: 'Hi', body: 'Hello there', gapSeconds: 1 }) }) as any, { params: { id: 'b1' } } as any);
    expect(res.status).toBe(200);
    const data = db.recruiterBlast.update.mock.calls[0]![0].data;
    expect(data.gapSeconds).toBe(3);
    expect(data.body).toBe('Hello there');
  });
  it('still refuses what is not a number of seconds', async () => {
    const res = await PATCH(new Request('http://localhost/x', { method: 'PATCH', body: JSON.stringify({ gapSeconds: 'fast' }) }) as any, { params: { id: 'b1' } } as any);
    expect(res.status).toBe(400);
    expect(db.recruiterBlast.update).not.toHaveBeenCalled();
  });
});

describe('a copy and a follow-up start from the minimum, not from a hand-set lower pause', () => {
  it('copy', async () => {
    db.recruiterBlast.create.mockResolvedValue({ id: 'c1' });
    const res = await copyPost(new Request('http://localhost/x', { method: 'POST' }) as any, { params: { id: 'b1' } } as any);
    expect(res.status).toBe(200);
    expect(db.recruiterBlast.create.mock.calls[0]![0].data.gapSeconds).toBe(3);
  });
  it('follow-up', async () => {
    loaded.blast = { ...draft, status: 'COMPLETED', round: 1, rootBlastId: null, name: 'Send', toAddress: null, accountLimits: {}, columns: [], emailColumn: null, fromName: null, replyTo: null, ccAddresses: [], groupSize: 250, sendOrder: 'PARALLEL' };
    db.recruiterBlast.findFirst.mockResolvedValue(null);
    db.recruiterBlast.create.mockResolvedValue({ id: 'f1', round: 2 });
    const res = await followUpPost(new Request('http://localhost/x', { method: 'POST', body: JSON.stringify({ parentId: 'b1' }) }) as any, {} as any);
    expect(res.status).toBe(200);
    expect(db.recruiterBlast.create.mock.calls[0]![0].data.gapSeconds).toBe(3);
  });
});
