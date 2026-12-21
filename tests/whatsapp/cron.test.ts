import { beforeEach, describe, expect, it, vi } from 'vitest';

/** The WhatsApp cron address: refuses anyone without the cron secret, and the recruiter-send job's WhatsApp backstop can never break it. */
const worker = {
  runWhatsAppWorker: vi.fn(async () => ({ accepted: 3, failed: 0, skipped: 0, uncertain: 0, paused: 0, completed: 1, remaining: false })),
  kickWhatsAppWorker: vi.fn(async () => undefined),
  kickWhatsAppIfWork: vi.fn(async () => undefined),
};
vi.mock('@/lib/whatsapp/worker', () => worker);
vi.mock('@/lib/recruiterSend/worker', () => ({
  onLaptopServer: () => false,
  laptopStaggerMs: () => 0,
  runRecruiterWorker: vi.fn(async () => ({ sent: 0 })),
}));
vi.mock('@/lib/db/client', () => ({ prisma: {} }));

process.env.CRON_SECRET = 'cron-secret-for-tests-only-0123456789';
const { GET } = await import('@/app/api/cron/whatsapp-send/route');
const recruiter = await import('@/app/api/cron/recruiter-send/route');

const req = (token?: string) => new Request('http://localhost/api/cron/whatsapp-send', { headers: token ? { Authorization: `Bearer ${token}` } : {} });

beforeEach(() => vi.clearAllMocks());

describe('/api/cron/whatsapp-send', () => {
  it('is 401 without the secret or with a wrong one, and runs nothing', async () => {
    expect((await GET(req())).status).toBe(401);
    expect((await GET(req('wrong'))).status).toBe(401);
    expect(worker.runWhatsAppWorker).not.toHaveBeenCalled();
  });

  it('runs the worker with the secret and reports the counts', async () => {
    const res = await GET(req(process.env.CRON_SECRET));
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ ok: true, accepted: 3, completed: 1 });
    expect(worker.runWhatsAppWorker).toHaveBeenCalledWith({ budgetMs: 45_000 });
    expect(worker.kickWhatsAppWorker).not.toHaveBeenCalled();
  });

  it('hands over to a fresh run while work remains', async () => {
    worker.runWhatsAppWorker.mockResolvedValueOnce({ accepted: 40, failed: 0, skipped: 0, uncertain: 0, paused: 0, completed: 0, remaining: true });
    await GET(req(process.env.CRON_SECRET));
    expect(worker.kickWhatsAppWorker).toHaveBeenCalledWith('continue', { wait: true });
  });
});

describe('the recruiter-send job starts the WhatsApp backstop after its own work', () => {
  it('calls it once, after the recruiter run, and still answers', async () => {
    const order: string[] = [];
    const rw = await import('@/lib/recruiterSend/worker');
    (rw.runRecruiterWorker as ReturnType<typeof vi.fn>).mockImplementationOnce(async () => (order.push('recruiter'), { sent: 2 }));
    worker.kickWhatsAppIfWork.mockImplementationOnce(async () => void order.push('whatsapp'));
    const res = await recruiter.GET(new Request('http://localhost/api/cron/recruiter-send', { headers: { Authorization: `Bearer ${process.env.CRON_SECRET}` } }));
    expect(res.status).toBe(200);
    expect(order).toEqual(['recruiter', 'whatsapp']);
  });
});
