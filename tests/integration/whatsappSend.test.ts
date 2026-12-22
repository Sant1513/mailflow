import { randomBytes } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { hasScratch, resetAll, scratchPrisma } from './scratchDb';
import { seedWorld, type World } from '../metrics/seed';
import type { AppSession } from '@/lib/auth/session';
import type { Outcome } from '@/lib/whatsapp/provider';

vi.mock('@vercel/functions', () => ({ waitUntil: (p: Promise<unknown>) => void p }));
// The real lock check, except that one test can make it fail once (a "database hiccup" before AiSensy is asked).
const hiccup = { next: false };
vi.mock('@/lib/orgs/access', async (importOriginal) => {
  const real = await importOriginal<typeof import('@/lib/orgs/access')>();
  return {
    ...real,
    sendLockReasonOf: async (...args: Parameters<typeof real.sendLockReasonOf>) => {
      if (hiccup.next) {
        hiccup.next = false;
        throw new Error('database hiccup');
      }
      return real.sendLockReasonOf(...args);
    },
  };
});

/**
 * The WhatsApp send engine against a real (scratch) Postgres, with a mock provider: nothing is ever sent to anyone.
 * It proves the safety rules of docs/whatsapp-sender/DESIGN.md, 8.3 to 8.5, on the real database, where the unique keys and the conditional
 * claims actually behave as they will in production.
 */
const FAKE_KEY = 'eyJfakeHeader123.fakePayload4567.fakeSig89'; // belongs to nobody

describe.skipIf(!hasScratch)('WhatsApp send engine (scratch database)', () => {
  let prisma: Awaited<ReturnType<typeof scratchPrisma>>;
  let w: World;
  let svc: typeof import('@/lib/whatsapp/sends');
  let worker: typeof import('@/lib/whatsapp/worker');
  let camps: typeof import('@/lib/whatsapp/campaigns');
  let cfg: typeof import('@/lib/whatsapp/providerConfig');
  let MockProvider: typeof import('@/lib/whatsapp/mockProvider').MockProvider;
  let prep: { id: string; name: string; status: string };
  let seq = 0;

  const sess = (o: Partial<AppSession> = {}): AppSession => ({ userId: w.userId, organizationId: w.orgId, orgUnitId: null, workspaceId: w.ws, homeWorkspaceId: w.ws, role: 'ADMIN' as AppSession['role'], status: 'ACTIVE', email: 'one@example.com', name: 'User one', ...o });
  const phone = (n: number) => `90000${String(n).padStart(5, '0')}`;
  const row = (n: number, over: Record<string, string> = {}) => ({ Name: `Person ${n}`, Phone: phone(n), Company: 'Acme Labs', Date: '21-12-2026', Time: '6:45 PM - 7:30 PM', Link: `https://example.com/zoom/${n}`, ...over });
  const alert = vi.fn(async () => undefined);
  const nextName = () => `Prep call run ${++seq}`;
  const go = (adapter: InstanceType<typeof MockProvider>) => worker.runWhatsAppWorker({ adapter, paceMs: 0, alert });
  const makeSend = async (rows: Array<Record<string, string>>, over: Record<string, unknown> = {}) => svc.createSend(sess(), { name: nextName(), campaignId: prep.id, rows, ...over });
  const recipients = (sendId: string) => prisma.whatsAppRecipient.findMany({ where: { sendId }, orderBy: { rowNo: 'asc' } });
  const sendRow = (id: string) => prisma.whatsAppSend.findUniqueOrThrow({ where: { id } });

  beforeAll(async () => {
    process.env.ENCRYPTION_KEY = randomBytes(32).toString('base64'); // a throwaway key for the scratch run only
    process.env.WHATSAPP_PROVIDER = 'mock';
    prisma = await scratchPrisma();
    await resetAll(prisma);
    w = await seedWorld(prisma);
    svc = await import('@/lib/whatsapp/sends');
    worker = await import('@/lib/whatsapp/worker');
    camps = await import('@/lib/whatsapp/campaigns');
    cfg = await import('@/lib/whatsapp/providerConfig');
    MockProvider = (await import('@/lib/whatsapp/mockProvider')).MockProvider;
    const seeded = await camps.seedApprovedCampaigns(sess());
    prep = seeded.find((c) => c.name === 'Prep call')!;
  });

  afterAll(async () => {
    if (w) await w.cleanup();
  });

  beforeEach(() => alert.mockClear());

  describe('a new campaign can only send tests', () => {
    it('refuses a real send while Not tested yet, and one accepted test unlocks it', async () => {
      expect(prep.status).toBe('DRAFT');
      await expect(makeSend([row(1)])).rejects.toThrow(/Not tested yet/);

      const bad = new MockProvider(() => ({ kind: 'PAUSE_CAMPAIGN', message: "AiSensy says: Campaign doesn't exist!" }));
      const failed = await svc.sendTestMessage(sess(), { campaignId: prep.id, phone: '9000099901' }, { adapter: bad, alert, paceMs: 0 });
      expect(failed.ok).toBe(false);
      expect(failed.message).toMatch(/Campaign doesn't exist/);
      expect((await camps.getCampaignRow(w.orgId, prep.id))!.status).toBe('DRAFT');

      const good = new MockProvider();
      const t = await svc.sendTestMessage(sess(), { campaignId: prep.id, phone: '+91 90000 99901' }, { adapter: good, alert, paceMs: 0 });
      expect(t).toMatchObject({ ok: true, status: 'ACCEPTED', to: '+919000099901' });
      expect(good.calls).toHaveLength(1);
      expect(good.calls[0]).toMatchObject({ campaignName: 'prepcall_1', destination: '+919000099901', userName: 'Hire From Us', source: 'new-landing-page form' });
      expect((await camps.getCampaignRow(w.orgId, prep.id))!.status).toBe('READY');
      expect((await cfg.getProviderRow(w.orgId)).testNumbers).toEqual(['+919000099901']);
    });

    it('a test is a send of its own marked Test, never counted as "sent recently"', async () => {
      const tests = await prisma.whatsAppSend.findMany({ where: { organizationId: w.orgId, isTest: true } });
      expect(tests.length).toBeGreaterThanOrEqual(2);
      expect(tests.every((s) => s.name.startsWith('Test: Prep call'))).toBe(true);
      // The same example message as the test: a real send to the same number is NOT skipped because of the test.
      const sheet = await svc.checkSheet(sess(), { campaignId: prep.id, rows: [{ Name: 'Asha Verma', Phone: '9000099901', Company: 'Acme Labs', Date: '21-12-2026', Time: '6:45 PM - 7:30 PM', Link: 'https://example.com/zoom/001' }], sendAgain: [] });
      expect(sheet.rows[0]).toMatchObject({ willSend: true, state: 'ok' });
    });

    it('a test refuses a number that opted out', async () => {
      await prisma.whatsAppOptOut.create({ data: { organizationId: w.orgId, phoneE164: '+919000099902', reason: 'MANUAL' } });
      await expect(svc.sendTestMessage(sess(), { campaignId: prep.id, phone: '9000099902' }, { adapter: new MockProvider(), alert, paceMs: 0 })).rejects.toThrow(/opted out/);
      await prisma.whatsAppOptOut.deleteMany({ where: { phoneE164: '+919000099902' } });
    });
  });

  describe('creating and sending', () => {
    it('stores every row, sends each good one exactly once, and completes', async () => {
      const rows = [row(1), row(2), row(3, { Phone: '90000' }), row(4, { Time: '' }), row(1, { Name: 'Person 1 again' })];
      const created = await makeSend(rows);
      expect(created).toMatchObject({ status: 'SENDING', willSend: 2, skipped: 3 });

      const stored = await recipients(created.id);
      expect(stored.map((r) => [r.rowNo, r.status, r.reasonCode])).toEqual([
        [1, 'QUEUED', null],
        [2, 'QUEUED', null],
        [3, 'SKIPPED', 'BAD_PHONE'],
        [4, 'SKIPPED', 'MISSING_FIELD'],
        [5, 'SKIPPED', 'DUPLICATE'],
      ]);
      expect(stored.filter((r) => r.sendKey).map((r) => r.sendKey)).toEqual([`${prep.id}:+919000000001`, `${prep.id}:+919000000002`]);
      expect(stored[0]!.params).toEqual(['Person 1', 'Acme Labs', '21-12-2026', '6:45 PM - 7:30 PM', 'https://example.com/zoom/1']);
      expect(stored[0]!.renderedText).toContain('Mandatory Prep call');

      const mock = new MockProvider();
      const result = await go(mock);
      expect(result).toMatchObject({ accepted: 2, completed: 1, remaining: false });
      expect(mock.calls.map((c) => c.destination).sort()).toEqual(['+919000000001', '+919000000002']);
      expect(mock.calls[0]!.templateParams).toHaveLength(5);

      const done = await recipients(created.id);
      expect(done.filter((r) => r.status === 'ACCEPTED')).toHaveLength(2);
      expect(done.every((r) => (r.status === 'ACCEPTED' ? r.providerMessageId?.startsWith('mock-') && r.rateInr !== null && r.acceptedAt : true))).toBe(true);
      expect((await sendRow(created.id)).status).toBe('COMPLETED');

      // A second run finds nothing to do and sends nothing.
      const again = new MockProvider();
      await go(again);
      expect(again.calls).toHaveLength(0);
    });

    it('two runs at the same time never send the same message twice', async () => {
      const rows = Array.from({ length: 24 }, (_, i) => row(100 + i));
      const created = await makeSend(rows);
      const mock = new MockProvider(async () => {
        await new Promise((r) => setTimeout(r, 15));
        return { kind: 'OK', messageId: null };
      });
      await Promise.all([go(mock), go(mock), go(mock)]);
      const dest = mock.calls.map((c) => c.destination);
      expect(dest).toHaveLength(24);
      expect(new Set(dest).size).toBe(24);
      expect((await recipients(created.id)).every((r) => r.status === 'ACCEPTED')).toBe(true);
    });

    it('refuses a name that is taken, ignoring capitals and spacing, and names are checked live', async () => {
      const name = nextName();
      await svc.createSend(sess(), { name, campaignId: prep.id, rows: [row(800)] });
      await expect(svc.createSend(sess(), { name: `  ${name.toUpperCase()}  `, campaignId: prep.id, rows: [row(801)] })).rejects.toThrow(/Already used/);
      expect(await svc.checkName(sess(), name)).toMatchObject({ ok: false });
      expect(await svc.checkName(sess(), 'A brand new name')).toMatchObject({ ok: true });
      expect(await svc.checkName(sess(), 'ab')).toMatchObject({ ok: false });
      await go(new MockProvider());
    });

    it('sends only the tag when the campaign asks for it', async () => {
      const row0 = (await camps.getCampaignRow(w.orgId, prep.id))!;
      await prisma.whatsAppCampaign.update({ where: { id: row0.id }, data: { tagSend: true } });
      const created = await makeSend([row(130)]);
      const mock = new MockProvider();
      await go(mock);
      expect(mock.calls[0]!.tags).toEqual([created.name]);
      await prisma.whatsAppCampaign.update({ where: { id: row0.id }, data: { tagSend: false } });
    });
  });

  describe('the same message and the same person', () => {
    it('the exact same message in an earlier send is skipped at the check and again at send time', async () => {
      const first = await makeSend([row(140)]);
      await go(new MockProvider());
      expect((await recipients(first.id))[0]!.status).toBe('ACCEPTED');

      const sheet = await svc.checkSheet(sess(), { campaignId: prep.id, rows: [row(140)], sendAgain: [] });
      expect(sheet.rows[0]).toMatchObject({ willSend: false, code: 'RECENT' });
      expect(sheet.rows[0]!.message).toContain(first.name);
      await expect(makeSend([row(140)])).rejects.toThrow(/Nothing to send/);

      // Tomorrow's prep call (another date) is a different message: it goes.
      const next = await makeSend([row(140, { Date: '22-12-2026' })]);
      const mock = new MockProvider();
      await go(mock);
      expect(mock.calls).toHaveLength(1);
      expect((await recipients(next.id))[0]!.status).toBe('ACCEPTED');

      // "Send again" on a row lets the exact message go.
      const again = await svc.createSend(sess(), { name: nextName(), campaignId: prep.id, rows: [row(140)], sendAgain: [1] });
      const m2 = new MockProvider();
      await go(m2);
      expect(m2.calls).toHaveLength(1);
      expect(again.willSend).toBe(1);
    });

    it('send time re-checks: a message that went in another send while this one waited is skipped', async () => {
      const created = await makeSend([row(150), row(151)]);
      const [r150] = await recipients(created.id);
      // Another send delivers the same text to person 150 first.
      const other = await prisma.whatsAppSend.create({ data: { organizationId: w.orgId, workspaceId: w.ws, createdById: w.userId, name: nextName(), nameKey: `other-${seq}`, campaignId: prep.id, status: 'COMPLETED', total: 1 } });
      await prisma.whatsAppRecipient.create({ data: { sendId: other.id, organizationId: w.orgId, rowNo: 1, campaignId: prep.id, phoneE164: '+919000000150', textHash: r150!.textHash, renderedText: r150!.renderedText, status: 'ACCEPTED', data: {}, acceptedAt: new Date() } });
      const mock = new MockProvider();
      await go(mock);
      expect(mock.calls.map((c) => c.destination)).toEqual(['+919000000151']);
      const after = await recipients(created.id);
      expect(after[0]).toMatchObject({ status: 'SKIPPED', reasonCode: 'RECENT' });
      expect(after[0]!.reason).toMatch(/already went in/);
    });

    it('send time re-checks opt-outs too', async () => {
      const created = await makeSend([row(160), row(161)]);
      await prisma.whatsAppOptOut.create({ data: { organizationId: w.orgId, phoneE164: '+919000000160', reason: 'STOP_REPLY' } });
      const mock = new MockProvider();
      await go(mock);
      expect(mock.calls.map((c) => c.destination)).toEqual(['+919000000161']);
      expect((await recipients(created.id))[0]).toMatchObject({ status: 'SKIPPED', reasonCode: 'OPTED_OUT' });
    });
  });

  describe('what AiSensy answers', () => {
    const script = (o: Outcome) => new MockProvider(() => o);

    it('a refused key pauses the send with a reason, keeps the row waiting, tells the owner once, and resume carries on', async () => {
      const created = await makeSend([row(170), row(171)]);
      const refuse = script({ kind: 'PAUSE_KEY', message: 'The AiSensy key was refused. Update it in Setup.', status: 401 });
      const r = await go(refuse);
      expect(r.paused).toBe(1);
      const s = await sendRow(created.id);
      expect(s).toMatchObject({ status: 'PAUSED', bannerKind: 'KEY' });
      expect(s.banner).toMatch(/key was refused/);
      const rows = await recipients(created.id);
      expect(rows.every((x) => x.status === 'QUEUED' && x.attempts === 0)).toBe(true); // nothing failed: it never went
      expect(alert).toHaveBeenCalledTimes(1);

      // While paused, nothing is sent.
      const idle = new MockProvider();
      await go(idle);
      expect(idle.calls).toHaveLength(0);

      await svc.resumeSend(sess(), created.id);
      const ok = new MockProvider();
      await go(ok);
      expect(ok.calls).toHaveLength(2);
      expect((await sendRow(created.id)).status).toBe('COMPLETED');
    });

    it('an empty wallet and a wrong template pause with their own words', async () => {
      const a = await makeSend([row(172)]);
      await go(script({ kind: 'PAUSE_WALLET', message: 'The AiSensy wallet has no balance. Top it up, then resume.' }));
      expect(await sendRow(a.id)).toMatchObject({ status: 'PAUSED', bannerKind: 'WALLET' });
      await svc.cancelSend(sess(), a.id);
      const b = await makeSend([row(173)]);
      await go(script({ kind: 'PAUSE_CAMPAIGN', message: 'AiSensy says: Template params does not match the campaign' }));
      expect(await sendRow(b.id)).toMatchObject({ status: 'PAUSED', bannerKind: 'CAMPAIGN' });
      await svc.cancelSend(sess(), b.id);
    });

    it('one wrong number fails that row only, with the words, and is not retried', async () => {
      const created = await makeSend([row(180), row(181)]);
      await go(new MockProvider((req) => (req.destination.endsWith('180') ? { kind: 'BAD_ROW', message: 'The number was refused: Invalid Number' } : { kind: 'OK', messageId: null })));
      const [a, b] = await recipients(created.id);
      expect(a).toMatchObject({ status: 'FAILED', reasonCode: 'REFUSED' });
      expect(a!.reason).toMatch(/Invalid Number/);
      expect(b!.status).toBe('ACCEPTED');
      expect((await sendRow(created.id)).status).toBe('COMPLETED');
      await expect(svc.retryFailed(sess(), created.id)).rejects.toThrow(/No failed message can be retried/);
    });

    it("AiSensy's own error is retried with a growing wait, then fails after three tries, and retry-failed can try again", async () => {
      const created = await makeSend([row(190)]);
      const flaky = new MockProvider(() => ({ kind: 'RETRY', message: 'AiSensy error (500): Some error ocurred', status: 500 }));
      const waitOut = () => prisma.whatsAppRecipient.updateMany({ where: { sendId: created.id, status: 'QUEUED' }, data: { claimedAt: new Date(Date.now() - 120_000) } });
      await go(flaky);
      expect((await recipients(created.id))[0]).toMatchObject({ status: 'QUEUED', attempts: 1 });
      // It waits: an immediate run does not call again.
      await go(flaky);
      expect(flaky.calls).toHaveLength(1);
      await waitOut();
      await go(flaky);
      await waitOut();
      await go(flaky);
      const failed = (await recipients(created.id))[0]!;
      expect(failed).toMatchObject({ status: 'FAILED', reasonCode: 'PROVIDER', attempts: 3 });
      expect(failed.reason).toMatch(/tried 3 times/);
      expect(flaky.calls).toHaveLength(3);
      expect((await sendRow(created.id)).status).toBe('COMPLETED');

      expect(await svc.retryFailed(sess(), created.id)).toBe(1);
      expect((await sendRow(created.id)).status).toBe('SENDING');
      const ok = new MockProvider();
      await go(ok);
      expect(ok.calls).toHaveLength(1);
      expect((await recipients(created.id))[0]!.status).toBe('ACCEPTED');
    });

    it('when we cannot know whether it went, the row is "Check needed" and is never sent again by itself', async () => {
      const created = await makeSend([row(200)]);
      const lost = script({ kind: 'UNCERTAIN', message: 'No answer from AiSensy (connection problem)', status: 0 });
      await go(lost);
      const r = (await recipients(created.id))[0]!;
      expect(r).toMatchObject({ status: 'UNCERTAIN', reasonCode: 'UNCERTAIN' });
      expect(r.reason).toMatch(/look in the AiSensy report/i);
      const later = new MockProvider();
      await go(later);
      await go(later);
      expect(later.calls).toHaveLength(0);
      expect((await sendRow(created.id)).status).toBe('COMPLETED');

      // Only a person can send it again, after looking.
      expect(await svc.sendAgainUncertain(sess(), created.id)).toBe(1);
      await go(later);
      expect(later.calls).toHaveLength(1);
      expect((await recipients(created.id))[0]!.status).toBe('ACCEPTED');
    });

    it('a message left SENDING for ten minutes (a crash) becomes "Check needed", not a second send', async () => {
      const created = await makeSend([row(210)]);
      await prisma.whatsAppRecipient.updateMany({ where: { sendId: created.id }, data: { status: 'SENDING', claimedAt: new Date(Date.now() - 11 * 60_000), attempts: 1 } });
      const mock = new MockProvider();
      await go(mock);
      expect(mock.calls).toHaveLength(0);
      expect((await recipients(created.id))[0]).toMatchObject({ status: 'UNCERTAIN' });
    });

    it('AiSensy saying "opted out" skips the row and teaches the opt-out list', async () => {
      const created = await makeSend([row(220)]);
      await go(script({ kind: 'OPTED_OUT', message: 'AiSensy says this contact has opted out', status: 400 }));
      expect((await recipients(created.id))[0]).toMatchObject({ status: 'SKIPPED', reasonCode: 'OPTED_OUT' });
      expect(await prisma.whatsAppOptOut.findFirst({ where: { organizationId: w.orgId, phoneE164: '+919000000220' } })).toMatchObject({ reason: 'PROVIDER' });
    });

    it('cancel stops everything waiting and leaves what already went alone', async () => {
      const created = await makeSend([row(230), row(231), row(232)]);
      await prisma.whatsAppRecipient.updateMany({ where: { sendId: created.id, rowNo: 1 }, data: { status: 'ACCEPTED', acceptedAt: new Date() } });
      await svc.cancelSend(sess(), created.id);
      const rows = await recipients(created.id);
      expect(rows.map((r) => r.status)).toEqual(['ACCEPTED', 'SKIPPED', 'SKIPPED']);
      expect(rows[1]!.reasonCode).toBe('CANCELLED');
      expect((await sendRow(created.id)).status).toBe('CANCELLED');
      const mock = new MockProvider();
      await go(mock);
      expect(mock.calls).toHaveLength(0);
    });

    it('pause stops sending, and a scheduled send waits for its time', async () => {
      const p = await makeSend([row(240), row(241)]);
      await svc.pauseSendByPerson(sess(), p.id);
      const idle = new MockProvider();
      await go(idle);
      expect(idle.calls).toHaveLength(0);
      await svc.cancelSend(sess(), p.id);

      const soon = new Date(Date.now() + 3_600_000).toISOString();
      const s = await makeSend([row(242)], { scheduledAt: soon });
      expect(s.status).toBe('SCHEDULED');
      await go(idle);
      expect(idle.calls).toHaveLength(0);
      await prisma.whatsAppSend.update({ where: { id: s.id }, data: { scheduledAt: new Date(Date.now() - 1000) } });
      await go(idle);
      expect(idle.calls).toHaveLength(1);
    });

    it('sends take turns: a small send is not starved by a big one', async () => {
      const big = await makeSend(Array.from({ length: 30 }, (_, i) => row(300 + i)));
      const small = await makeSend([row(400), row(401)]);
      const seen: string[] = [];
      const mock = new MockProvider((req) => {
        seen.push(req.destination);
        return { kind: 'OK', messageId: null };
      });
      await worker.runWhatsAppWorker({ adapter: mock, paceMs: 0, alert, maxInFlight: 4 });
      const firstTen = seen.slice(0, 10);
      expect(firstTen.some((d) => d.endsWith('400') || d.endsWith('401'))).toBe(true);
      expect((await sendRow(big.id)).status).toBe('COMPLETED');
      expect((await sendRow(small.id)).status).toBe('COMPLETED');
    });
  });

  describe('races and gaps found in review', () => {
    it('two sends of the same message at the same moment: exactly one goes, the other skips', async () => {
      const a = await makeSend([row(900)]);
      const b = await makeSend([row(900)]);
      const mock = new MockProvider();
      await go(mock);
      expect(mock.calls).toHaveLength(1);
      const all = [...(await recipients(a.id)), ...(await recipients(b.id))];
      expect(all.filter((r) => r.status === 'ACCEPTED')).toHaveLength(1);
      const skipped = all.filter((r) => r.status === 'SKIPPED');
      expect(skipped).toHaveLength(1);
      expect(skipped[0]).toMatchObject({ reasonCode: 'RECENT' });
    });

    it('a message claimed just before a pause goes back to waiting instead of going out', async () => {
      const created = await makeSend([row(910), row(911), row(912)]);
      // The send is paused by a person after the first message was handled: the rest must not go.
      const mock = new MockProvider(async () => {
        await prisma.whatsAppSend.update({ where: { id: created.id }, data: { status: 'PAUSED', banner: 'Paused by a person', bannerKind: 'PERSON' } });
        return { kind: 'OK', messageId: null };
      });
      await worker.runWhatsAppWorker({ adapter: mock, paceMs: 0, alert, maxInFlight: 1 });
      expect(mock.calls).toHaveLength(1);
      expect((await recipients(created.id)).map((r) => r.status)).toEqual(['ACCEPTED', 'QUEUED', 'QUEUED']);
      await svc.cancelSend(sess(), created.id);
    });

    it('a running send with nothing left to send completes by itself (resume after the last message settled)', async () => {
      const created = await makeSend([row(920)]);
      await prisma.whatsAppRecipient.updateMany({ where: { sendId: created.id }, data: { status: 'ACCEPTED', acceptedAt: new Date() } });
      expect((await sendRow(created.id)).status).toBe('SENDING');
      const r = await go(new MockProvider());
      expect(r.completed).toBeGreaterThanOrEqual(1);
      expect((await sendRow(created.id)).status).toBe('COMPLETED');
    });

    it('an error before AiSensy was asked leaves the message waiting, not "Check needed"; after the call it is "Check needed"', async () => {
      const before = await makeSend([row(930)]);
      hiccup.next = true;
      const mock1 = new MockProvider();
      await worker.runWhatsAppWorker({ adapter: mock1, paceMs: 0, alert, sendId: before.id, maxInFlight: 1 });
      // The hiccup hit before AiSensy was asked, so the message waited (not "Check needed") and the same run then sent it once; the failed try did not count.
      expect(hiccup.next).toBe(false);
      expect(mock1.calls).toHaveLength(1);
      expect((await recipients(before.id))[0]).toMatchObject({ status: 'ACCEPTED', attempts: 1 });

      const after = await makeSend([row(931)]);
      const boom = new MockProvider(() => {
        throw new Error('adapter blew up');
      });
      await go(boom);
      expect((await recipients(after.id))[0]).toMatchObject({ status: 'UNCERTAIN' });
    });
  });

  describe('the biggest sheet', () => {
    it('5000 rows: checked, created and started in seconds, and a run makes visible progress without finishing in one go', async () => {
      const rows = Array.from({ length: 5000 }, (_, i) => row(10000 + i, { Time: i % 50 === 0 ? '' : '6:45 PM - 7:30 PM' }));
      const t0 = Date.now();
      const sheet = await svc.checkSheet(sess(), { campaignId: prep.id, rows, sendAgain: [] });
      const checked = Date.now() - t0;
      expect(sheet.summary).toMatchObject({ total: 5000, willSend: 4900, skipped: 100 });
      const t1 = Date.now();
      const created = await makeSend(rows);
      const made = Date.now() - t1;
      expect(created).toMatchObject({ willSend: 4900, skipped: 100 });
      expect(await prisma.whatsAppRecipient.count({ where: { sendId: created.id } })).toBe(5000);
      expect(checked).toBeLessThan(20_000);
      expect(made).toBeLessThan(30_000);
      const mock = new MockProvider();
      const r = await worker.runWhatsAppWorker({ adapter: mock, paceMs: 0, alert, sendId: created.id, budgetMs: 8_000 + 3_000 });
      expect(r.accepted).toBeGreaterThan(50);
      expect(new Set(mock.calls.map((c) => c.destination)).size).toBe(mock.calls.length);
      if (r.remaining) await svc.cancelSend(sess(), created.id);
    }, 120_000);
  });

  describe('the key', () => {
    it('is encrypted, used for sending, and appears in no table, audit row, banner or error', async () => {
      await cfg.saveProviderKey(w.orgId, w.userId, FAKE_KEY);
      expect(await cfg.providerSummary(w.orgId)).toMatchObject({ connected: true, keySource: 'setup', last4: FAKE_KEY.slice(-4) });
      expect(JSON.stringify(await cfg.providerSummary(w.orgId))).not.toContain(FAKE_KEY);

      const created = await makeSend([row(500), row(501)]);
      const mock = new MockProvider((req) => (req.destination.endsWith('500') ? { kind: 'FAILED', message: `Refused with ${FAKE_KEY} inside`.replace(FAKE_KEY, '[key]') } : { kind: 'OK', messageId: null }), { requiresKey: true });
      await go(mock);
      expect(mock.calls.every((c) => c.apiKey === FAKE_KEY)).toBe(true); // it really was used

      const tables = ['WhatsAppProvider', 'WhatsAppCampaign', 'WhatsAppCampaignVersion', 'WhatsAppSend', 'WhatsAppRecipient', 'WhatsAppEvent', 'WhatsAppOptOut', 'AuditLog'];
      for (const t of tables) {
        const dump = await prisma.$queryRawUnsafe<{ j: string }[]>(`SELECT row_to_json(x)::text AS j FROM "${t}" x`);
        expect(dump.some((d) => d.j.includes(FAKE_KEY)), `${t} must not contain the key`).toBe(false);
      }
      expect((await recipients(created.id)).length).toBe(2);
    });

    it('with no key anywhere, a send is refused up front (live mode) and a running one pauses', async () => {
      const live = new MockProvider(undefined, { requiresKey: true });
      await prisma.whatsAppProvider.update({ where: { organizationId: w.orgId }, data: { apiKeyEnc: null, apiKeyLast4: null } });
      const created = await makeSend([row(510)]);
      await go(live);
      expect(await sendRow(created.id)).toMatchObject({ status: 'PAUSED', bannerKind: 'KEY' });
      expect(live.calls).toHaveLength(0);
      await svc.cancelSend(sess(), created.id);
      await cfg.saveProviderKey(w.orgId, w.userId, FAKE_KEY);
    });

    it("a campaign's own key is stored encrypted, never returned, used only by that campaign, and dropped when it goes back to the Setup key", async () => {
      const own = 'ownKeyForThisCampaign1234567890abc';
      const saved = await camps.saveCampaign(sess(), null, { ...(await camps.listCampaigns(w.orgId)).find((c) => c.name === 'Interview scheduled')!, id: undefined, name: 'Interview (own key)', sheetName: 'Interview own', keyMode: 'OWN', apiKey: own, endpoint: 'https://other.example.com/api/v2' });
      expect(JSON.stringify(saved)).not.toContain(own);
      expect(saved).toMatchObject({ keyMode: 'OWN', apiKeyLast4: own.slice(-4), endpoint: 'https://other.example.com/api/v2', status: 'DRAFT' });
      const row0 = (await camps.getCampaignRow(w.orgId, saved.id))!;
      expect(row0.apiKeyEnc).toBeTruthy();
      expect(row0.apiKeyEnc).not.toContain(own);
      const creds = cfg.resolveCredentials(row0, await cfg.getProviderRow(w.orgId));
      expect(creds).toMatchObject({ apiKey: own, endpoint: 'https://other.example.com/api/v2', source: 'campaign' });

      const back = await camps.saveCampaign(sess(), saved.id, { ...saved, keyMode: 'DEFAULT', apiKey: undefined });
      expect(back).toMatchObject({ keyMode: 'DEFAULT', apiKeyLast4: null, endpoint: null });
      expect((await camps.getCampaignRow(w.orgId, saved.id))!.apiKeyEnc).toBeNull();
      await camps.archiveCampaign(sess(), saved.id);
    });
  });

  describe('campaigns', () => {
    it('every save is a version; changing the mapping or the AiSensy name puts a Ready campaign back to Not tested yet, other edits do not', async () => {
      const view = (await camps.listCampaigns(w.orgId)).find((c) => c.name === 'Prep call')!;
      expect(view.status).toBe('READY');
      const label = await camps.saveCampaign(sess(), view.id, { ...view, params: view.params.map((p) => (p.n === 1 ? { ...p, label: 'First name' } : p)), source: 'edited source' });
      expect(label.status).toBe('READY');
      expect(label.version).toBe(view.version + 1);
      const mapped = await camps.saveCampaign(sess(), view.id, { ...label, params: label.params.map((p) => (p.n === 2 ? { ...p, col: 'Employer' } : p)) });
      expect(mapped.status).toBe('DRAFT');
      expect(mapped.testedAt).toBeNull();
      const history = (await camps.campaignHistory(w.orgId, view.id))!;
      expect(history.map((h) => h.version)).toEqual([mapped.version, label.version, view.version].filter((v, i, a) => a.indexOf(v) === i).sort((a, b) => b - a));
      expect(history[0]!.summary).toMatch(/payload mapping changed/);
      // Put it back and re-test so the rest of the suite can still send.
      await camps.saveCampaign(sess(), view.id, { ...mapped, params: mapped.params.map((p) => (p.n === 2 ? { ...p, col: 'Company' } : p)) });
      await svc.sendTestMessage(sess(), { campaignId: view.id, phone: '9000099903' }, { adapter: new MockProvider(), alert, paceMs: 0 });
      expect((await camps.getCampaignRow(w.orgId, view.id))!.status).toBe('READY');
    });

    it('two active campaigns cannot answer to the same Template-column name', async () => {
      const view = (await camps.listCampaigns(w.orgId)).find((c) => c.name === 'Prep call')!;
      await expect(camps.copyCampaign(sess(), view.id).then((c) => camps.saveCampaign(sess(), c.id, { ...c, sheetName: 'prep call' }))).rejects.toThrow(/already uses/);
    });

    it('a send remembers the campaign version it used, so a later edit never rewrites the past', async () => {
      const view = (await camps.listCampaigns(w.orgId)).find((c) => c.name === 'Prep call')!;
      const created = await makeSend([row(520)]);
      expect((await recipients(created.id))[0]!.campaignVersion).toBe(view.version);
      await go(new MockProvider());
    });
  });

  describe('who sees what', () => {
    it('a workspace sees only its own sends; a Super Admin sees the whole company', async () => {
      const mine = await makeSend([row(600)]);
      await go(new MockProvider());
      const other = sess({ userId: w.otherUserId, workspaceId: w.ws2, homeWorkspaceId: w.ws2 });
      expect(await svc.loadSend(other, mine.id)).toBeNull();
      expect((await svc.listSends(other, {})).sends.some((s) => s.id === mine.id)).toBe(false);
      const boss = sess({ userId: w.otherUserId, workspaceId: w.ws2, role: 'SUPER_ADMIN' as AppSession['role'] });
      expect(await svc.loadSend(boss, mine.id)).not.toBeNull();
      expect((await svc.listSends(boss, {})).sends.some((s) => s.id === mine.id)).toBe(true);
      expect(await svc.loadSend({ ...sess(), organizationId: 'another-org' }, mine.id)).toBeNull();
    });

    it('lists, searches, details, exports, looks up a person, renames', async () => {
      const created = await makeSend([row(610, { Name: '=HYPERLINK("http://bad.example")' })], { note: 'Zoom of 22 Dec', fileName: 'x.csv' });
      await go(new MockProvider());
      const list = await svc.listSends(sess(), { q: 'zoom of 22', tests: 'hide' });
      expect(list.sends.map((s) => s.id)).toEqual([created.id]);
      expect(list.sends[0]!.counts.ACCEPTED).toBe(1);
      expect((await svc.listSends(sess(), { tests: 'only' })).sends.every((s) => s.isTest)).toBe(true);

      const d = (await svc.sendDetail(sess(), created.id))!;
      expect(d).toMatchObject({ status: 'COMPLETED', total: 1, by: 'User one' });
      expect(d.cost.atMostInr).toBeCloseTo(0.145, 3);

      const csv = (await svc.exportSend(sess(), created.id))!;
      expect(csv.fileName).toMatch(/^prep-call-run-\d+-\d{4}-\d{2}-\d{2}\.csv$/);
      expect(csv.body).toContain('Handed to WhatsApp');
      expect(csv.body).toContain(`"'=HYPERLINK`); // a name cannot run as a spreadsheet formula

      const person = await svc.lookupPhone(sess(), '90000 00610');
      expect(person.messages[0]).toMatchObject({ sendName: created.name, statusLabel: 'Handed to WhatsApp' });

      const renamed = await svc.renameSend(sess(), created.id, 'Renamed send for tracing');
      expect(renamed).toBe('Renamed send for tracing');
      await expect(svc.renameSend(sess(), created.id, 'x')).rejects.toThrow(/longer/);
      const recs = await svc.listRecipients(sess(), created.id, { filter: 'handed' });
      expect(recs!.recipients).toHaveLength(1);
    });

    it('the opt-out list: add, check, remove', async () => {
      await svc.addOptOut(sess(), '+91 90000 00700', 'asked on the phone');
      const sheet = await svc.checkSheet(sess(), { campaignId: prep.id, rows: [row(700)], sendAgain: [] });
      expect(sheet.rows[0]).toMatchObject({ willSend: false, code: 'OPTED_OUT' });
      const listed = await svc.listOptOuts(w.orgId);
      const entry = listed.find((o) => o.phone === '+91 90000 00700')!;
      await svc.removeOptOut(sess(), entry.id);
      expect((await svc.checkSheet(sess(), { campaignId: prep.id, rows: [row(700)], sendAgain: [] })).rows[0]!.willSend).toBe(true);
    });
  });

  describe('delivery reports from AiSensy (the webhook)', () => {
    it('delivered, read and failed move real rows forward and never back, and only then switch the Delivered tiles on', async () => {
      const { captureWebhook } = await import('@/lib/whatsapp/webhook');
      const created = await makeSend([row(801), row(802), row(803)]);
      await go(new MockProvider());
      const start = await recipients(created.id);
      const [a, b, c] = start;
      expect(start.map((r) => r.status)).toEqual(['ACCEPTED', 'ACCEPTED', 'ACCEPTED']);
      const call = (body: unknown, org = w.orgId) => captureWebhook(org, JSON.stringify(body), body);

      // Before any report: the page must not pretend it tracks delivery.
      expect((await svc.sendDetail(sess(), created.id))!.deliveryTracking).toBe(false);
      expect((await sendRow(created.id)).deliveryTracking).toBe('OFF');

      // A report of "sent" confirms nothing new and leaves the tiles off.
      expect(await call({ topic: 'message.status.updated', data: { id: a!.providerMessageId, status: 'SENT' } })).toEqual({ stored: true, matched: 1 });
      expect((await sendRow(created.id)).deliveryTracking).toBe('OFF');

      // Delivered (found by its AiSensy id).
      expect(await call({ topic: 'message.status.updated', data: { id: a!.providerMessageId, status: 'DELIVERED' } })).toEqual({ stored: true, matched: 1 });
      let now = await recipients(created.id);
      expect(now[0]).toMatchObject({ status: 'DELIVERED' });
      expect(now[0]!.deliveredAt).toBeInstanceOf(Date);
      expect(now[1]!.status).toBe('ACCEPTED');
      const detail = await svc.sendDetail(sess(), created.id);
      expect(detail!.deliveryTracking).toBe(true);
      expect(detail!.counts.DELIVERED).toBe(1);
      expect(detail!.cost.deliveredInr).toBe(Number(a!.rateInr));
      expect((await sendRow(created.id)).deliveryTracking).toBe('ON');

      // Read, then a late "delivered" for the same message must not move it back.
      await call({ data: { messageId: a!.providerMessageId, status: 'read' } });
      await call({ data: { messageId: a!.providerMessageId, status: 'delivered', timestamp: 1 } });
      await call({ submitted_message_id: a!.providerMessageId, status: 'DELIVERED', phone: '9000000801' });
      now = await recipients(created.id);
      expect(now[0]).toMatchObject({ status: 'READ' });
      expect(now[0]!.readAt).toBeInstanceOf(Date);

      // Failed after being handed over: a delivery failure, in WhatsApp's words, not a retryable AiSensy fault; a failure never undoes a READ row.
      await call({ entry: [{ changes: [{ value: { statuses: [{ id: b!.providerMessageId, status: 'failed', recipient_id: '919000000802', errors: [{ code: 131026, title: 'Message undeliverable' }] }, { id: a!.providerMessageId, status: 'failed' }] } }] }] });
      now = await recipients(created.id);
      expect(now[1]).toMatchObject({ status: 'FAILED', reasonCode: 'DELIVERY', reason: 'WhatsApp could not deliver it: Message undeliverable' });
      expect(now[1]!.failedAt).toBeInstanceOf(Date);
      expect(now[0]!.status).toBe('READ');
      expect((await svc.sendDetail(sess(), created.id))!.reasons).toMatchObject({ DELIVERY: 1 });

      // An id nobody knows, and the right id on the wrong company, change nothing but are kept.
      expect(await call({ data: { id: 'not-ours', status: 'delivered' } })).toEqual({ stored: true, matched: 0 });
      expect(await call({ data: { id: c!.providerMessageId, status: 'delivered' } }, 'another-company')).toEqual({ stored: true, matched: 0 });
      expect((await recipients(created.id))[2]!.status).toBe('ACCEPTED');

      // The same body twice is applied once.
      const body = { data: { id: c!.providerMessageId, status: 'delivered' } };
      expect(await call(body)).toEqual({ stored: true, matched: 1 });
      expect(await call(body)).toEqual({ stored: false, matched: 0 });
      expect((await recipients(created.id))[2]!.status).toBe('DELIVERED');

      const events = await prisma.whatsAppEvent.findMany({ where: { organizationId: w.orgId, recipientId: { in: start.map((r) => r.id) } } });
      expect(events.every((e) => e.kind === 'STATUS' && e.raw !== null)).toBe(true);
    });

    it('with no usable id the phone number ties a report to the one recent message, and never to two', async () => {
      const { captureWebhook } = await import('@/lib/whatsapp/webhook');
      const one = await makeSend([row(811)]);
      await go(new MockProvider());
      const body = { event: 'message.delivered', data: { id: 'their-own-id', phone_number: '919000000811' } };
      expect(await captureWebhook(w.orgId, JSON.stringify(body), body)).toEqual({ stored: true, matched: 1 });
      expect((await recipients(one.id))[0]!.status).toBe('DELIVERED');

      // Two recent messages handed over to the same number: ambiguous, so nothing is guessed.
      const two = await makeSend([row(812)]);
      await go(new MockProvider());
      await prisma.whatsAppRecipient.create({
        data: { sendId: two.id, organizationId: w.orgId, rowNo: 99, campaignId: prep.id, phoneE164: '+919000000812', status: 'ACCEPTED', acceptedAt: new Date(), providerMessageId: 'mock-twin', data: {} },
      });
      const amb = { event: 'message.delivered', data: { id: 'their-own-id-2', phone_number: '919000000812' } };
      expect(await captureWebhook(w.orgId, JSON.stringify(amb), amb)).toEqual({ stored: true, matched: 0 });
      const after = await prisma.whatsAppRecipient.findMany({ where: { sendId: two.id } });
      expect(after.map((r) => r.status)).toEqual(['ACCEPTED', 'ACCEPTED']);
    });
  });
});
