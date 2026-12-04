import { beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * The open pixel of a Recruiter send: every hit is stored whole (RecruiterBlastOpenEvent), but only a
 * reading moves the counters: not a scanner (4 Dec 2026: Microsoft's fleet fetches the pixel 3-60 s
 * after sending), not Apple Mail Privacy Protection, not within a minute of sending, not a repeat view
 * within 30 minutes, not an email that bounced.
 */
const db = {
  recruiterBlastGroup: { findUnique: vi.fn(), updateMany: vi.fn() },
  recruiterBlastRecipient: { findFirst: vi.fn(), updateMany: vi.fn() },
  recruiterBlastOpenEvent: { create: vi.fn() },
};
vi.mock('@/lib/db/client', () => ({ prisma: db }));

const { GET } = await import('@/app/api/track/rb/[token]/route');
const { openToken } = await import('@/lib/recruiterSend/core');

const CHROME = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Safari/537.36';
const EDGE12 = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/42.0.2311.135 Safari/537.36 Edge/12.246 Mozilla/5.0';
const ago = (ms: number) => new Date(Date.now() - ms);

function hit(userAgent: string | null = CHROME, token = openToken('g1')) {
  const headers = new Headers({ 'x-forwarded-for': '203.0.113.9, 10.0.0.1' });
  if (userAgent) headers.set('user-agent', userAgent);
  return GET(new Request(`http://localhost/api/track/rb/${token}`, { headers }) as any, { params: { token } } as any);
}
const group = (o: Record<string, unknown> = {}) => ({ id: 'g1', blastId: 'b1', sentAt: ago(10 * 60_000), status: 'SENT', blast: { mode: 'INDIVIDUAL' }, ...o });
const event = () => (db.recruiterBlastOpenEvent.create.mock.calls[0] as any[])[0].data;
const countersMoved = () => db.recruiterBlastGroup.updateMany.mock.calls.length + db.recruiterBlastRecipient.updateMany.mock.calls.length;

beforeEach(() => {
  vi.clearAllMocks();
  db.recruiterBlastGroup.findUnique.mockResolvedValue(group());
  db.recruiterBlastGroup.updateMany.mockResolvedValue({ count: 1 });
  db.recruiterBlastRecipient.findFirst.mockResolvedValue({ status: 'SENT' });
  db.recruiterBlastRecipient.updateMany.mockResolvedValue({ count: 1 });
  db.recruiterBlastOpenEvent.create.mockResolvedValue({});
});

describe('GET /api/track/rb/[token]', () => {
  it('always answers with the 1×1 GIF, whatever happens behind it', async () => {
    db.recruiterBlastGroup.findUnique.mockRejectedValue(new Error('db down'));
    const res = await hit();
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toBe('image/gif');
    expect(res.headers.get('cache-control')).toContain('no-store');
  });

  it('ignores a token that was not signed by us', async () => {
    await hit(CHROME, 'g1.forged');
    expect(db.recruiterBlastGroup.findUnique).not.toHaveBeenCalled();
    expect(db.recruiterBlastOpenEvent.create).not.toHaveBeenCalled();
  });

  it('a reader 10 minutes after sending is counted: counters moved, event stored with address and browser', async () => {
    await hit();
    expect(db.recruiterBlastRecipient.updateMany).toHaveBeenCalledWith({ where: { groupId: 'g1' }, data: { openCount: { increment: 1 } } });
    expect(event()).toMatchObject({ blastId: 'b1', groupId: 'g1', counted: true, reason: null, ip: '203.0.113.9', userAgent: CHROME });
  });

  it('a hit 8 s after sending is stored but moves nothing (a mail-security scanner)', async () => {
    db.recruiterBlastGroup.findUnique.mockResolvedValue(group({ sentAt: ago(8_000) }));
    await hit();
    expect(countersMoved()).toBe(0);
    expect(event()).toMatchObject({ counted: false, reason: expect.stringMatching(/within a minute/) });
  });

  it('Microsoft Defender’s old-Edge signature is a scanner even hours later', async () => {
    db.recruiterBlastGroup.findUnique.mockResolvedValue(group({ sentAt: ago(3 * 3600_000) }));
    await hit(EDGE12);
    expect(countersMoved()).toBe(0);
    expect(event()).toMatchObject({ counted: false, reason: expect.stringMatching(/Defender/) });
  });

  it('Apple Mail Privacy Protection is stored and flagged, not counted', async () => {
    await hit('Mozilla/5.0');
    expect(countersMoved()).toBe(0);
    expect(event()).toMatchObject({ counted: false, reason: expect.stringMatching(/Apple Mail Privacy/) });
  });

  it('a hit with no browser identification is a script, not a reader', async () => {
    await hit(null);
    expect(countersMoved()).toBe(0);
    expect(event()).toMatchObject({ counted: false, reason: expect.stringMatching(/no browser/) });
  });

  it('a repeat view within 30 minutes is stored as such: the atomic update matches nothing, nothing else moves', async () => {
    db.recruiterBlastGroup.updateMany.mockResolvedValueOnce({ count: 0 });
    await hit();
    const where = (db.recruiterBlastGroup.updateMany.mock.calls[0] as any[])[0].where;
    expect(where.OR).toEqual([{ lastOpenedAt: null }, { lastOpenedAt: { lt: expect.any(Date) } }]);
    expect(Date.now() - (where.OR[1].lastOpenedAt.lt as Date).getTime()).toBeGreaterThan(29 * 60_000);
    expect(db.recruiterBlastGroup.updateMany).toHaveBeenCalledTimes(1);
    expect(db.recruiterBlastRecipient.updateMany).not.toHaveBeenCalled();
    expect(event()).toMatchObject({ counted: false, reason: expect.stringMatching(/repeat view/) });
  });

  it('an email that already bounced gets no open, even from an ordinary browser', async () => {
    db.recruiterBlastRecipient.findFirst.mockResolvedValue({ status: 'BOUNCED' });
    await hit();
    expect(countersMoved()).toBe(0);
    expect(event()).toMatchObject({ counted: false, reason: expect.stringMatching(/did not reach/) });
  });

  it('a BCC group moves the group counters only (one email for many people)', async () => {
    db.recruiterBlastGroup.findUnique.mockResolvedValue(group({ blast: { mode: 'BCC' } }));
    await hit();
    expect(db.recruiterBlastRecipient.findFirst).not.toHaveBeenCalled();
    expect(db.recruiterBlastRecipient.updateMany).not.toHaveBeenCalled();
    expect(event()).toMatchObject({ counted: true });
  });

  it('an email that was never sent records nothing', async () => {
    db.recruiterBlastGroup.findUnique.mockResolvedValue(group({ status: 'PENDING' }));
    await hit();
    expect(db.recruiterBlastOpenEvent.create).not.toHaveBeenCalled();
    expect(countersMoved()).toBe(0);
  });

  it('keeps the counters even when the event table cannot be written', async () => {
    db.recruiterBlastOpenEvent.create.mockRejectedValue(new Error('relation does not exist'));
    const res = await hit();
    expect(res.status).toBe(200);
    expect(db.recruiterBlastRecipient.updateMany).toHaveBeenCalled();
  });
});
