import { beforeAll, beforeEach, afterAll, describe, expect, it, vi } from 'vitest';
import { hasScratch, resetAll, scratchPrisma, seed } from './scratchDb';
import { seedCampaign, seedEmail, seedWorld, type World } from '../metrics/seed';

/**
 * Package E 2.6 on the scratch database: run history, failure notice, the exceptions report and the deliverability digest.
 * EVERY transport is mocked (email, Slack message, Slack direct message, Slack picture): nothing here can send anything real.
 */
vi.mock('@/lib/notify/system', async (orig) => ({
  ...(await orig<typeof import('@/lib/notify/system')>()),
  sendSystemEmail: vi.fn(),
  postSystemSlack: vi.fn(),
  postAlertDm: vi.fn(),
  postReportImage: vi.fn(),
}));

const DAY = 86_400_000;
const HOUR = 3_600_000;
// A Monday, 09:30 IST. Mondays send the deliverability summary even when nothing is flagged.
const MONDAY = new Date('2026-12-14T04:00:00Z');
const TUESDAY = new Date('2026-12-15T04:00:00Z');
const IST_MONDAY = '2026-12-14';

describe.skipIf(!hasScratch)('scheduled reports on the scratch database', () => {
  let prisma: Awaited<ReturnType<typeof scratchPrisma>>;
  let w: World;
  let notify: typeof import('@/lib/notify/system');
  let history: typeof import('@/lib/scheduled/runHistory');
  let runAlertMod: typeof import('@/lib/scheduled/runAlert');
  let exc: typeof import('@/lib/scheduled/exceptions');
  let del: typeof import('@/lib/scheduled/deliverability');
  let inst: typeof import('@/lib/scheduled/instrument');
  const email = () => notify.sendSystemEmail as unknown as ReturnType<typeof vi.fn>;
  const slack = () => notify.postSystemSlack as unknown as ReturnType<typeof vi.fn>;
  const dm = () => notify.postAlertDm as unknown as ReturnType<typeof vi.fn>;
  // Private messages come in two kinds: the alerts themselves (the report's text, under its own name) and failure notices (start with the warning sign).
  const alertDms = () => dm().mock.calls.filter((c) => !String(c[0]).startsWith(':warning:'));
  const notices = () => dm().mock.calls.filter((c) => String(c[0]).startsWith(':warning:'));
  const picture = () => notify.postReportImage as unknown as ReturnType<typeof vi.fn>;
  const marker = async (key: string) => ((await prisma.integrationSettings.findUnique({ where: { organizationId: w.orgId } }))?.settings as Record<string, unknown> | null)?.[key] ?? null;

  beforeAll(async () => {
    prisma = await scratchPrisma();
    notify = await import('@/lib/notify/system');
    history = await import('@/lib/scheduled/runHistory');
    runAlertMod = await import('@/lib/scheduled/runAlert');
    exc = await import('@/lib/scheduled/exceptions');
    del = await import('@/lib/scheduled/deliverability');
    inst = await import('@/lib/scheduled/instrument');
  });

  afterAll(async () => {
    await prisma?.$disconnect();
  });

  async function freshWorld(): Promise<World> {
    await resetAll(prisma);
    const world = await seedWorld(prisma);
    await seed(prisma, async (tx) => {
      await tx.user.update({ where: { id: world.userId }, data: { role: 'SUPER_ADMIN', status: 'ACTIVE' } });
      await tx.user.update({ where: { id: world.otherUserId }, data: { role: 'ADMIN', status: 'ACTIVE' } });
      await tx.integrationSettings.create({ data: { organizationId: world.orgId, settings: {} } });
    });
    return world;
  }

  beforeEach(() => {
    email().mockReset();
    slack().mockReset();
    dm().mockReset();
    picture().mockReset();
    email().mockResolvedValue('SENT to 2 from sender@example.com');
    slack().mockResolvedValue('SENT to C0000000000');
    dm().mockResolvedValue('SENT to U00000000');
  });

  describe('run history and failure notice around the live daily and weekly report', () => {
    beforeAll(async () => {
      w = await freshWorld();
    });

    const fake = (result: Record<string, unknown> | Error) => async () => {
      if (result instanceof Error) throw result;
      return { organizationId: w.orgId, sent: false, ...result } as any;
    };
    const runs = () => prisma.reportRun.findMany({ where: { organizationId: w.orgId }, orderBy: { startedAt: 'asc' } });

    it('records nothing for calls that attempted nothing (already sent, turned off, not report time)', async () => {
      for (const reason of ['already sent for 2026-12-14', 'daily report turned off', 'not report time (8 PM IST, Monday to Friday)']) {
        const r = await inst.dispatchDailyReportRecorded(w.orgId, { now: MONDAY }, fake({ reason }));
        expect(r.reason).toBe(reason);
      }
      expect(await runs()).toHaveLength(0);
      expect(dm()).not.toHaveBeenCalled();
    });

    it('records a report that went out, with its outcome and the day it was for', async () => {
      await inst.dispatchDailyReportRecorded(w.orgId, { now: MONDAY }, fake({ sent: true, items: 7, email: 'SENT to 3 from a@x.example.com', slack: 'SENT to C1 (picture)', reason: 'report for 2026-12-14' }));
      const [row] = await runs();
      expect(row).toMatchObject({ kind: 'DAILY_REPORT', period: '2026-12-14', status: 'SENT', attempts: 1, items: 7, noticeAt: null });
      expect(row!.emailOutcome).toContain('SENT to 3');
      expect(dm()).not.toHaveBeenCalled();
    });

    it('a weekly report skipped for "no recipients" is recorded and says so once, where somebody will see it (INS-11)', async () => {
      for (let i = 0; i < 3; i++) {
        await inst.dispatchWeeklyReportRecorded(w.orgId, { now: MONDAY }, fake({ sent: false, email: 'SKIPPED: no recipients' }));
      }
      const weekly = (await runs()).filter((r) => r.kind === 'WEEKLY_REPORT');
      expect(weekly).toHaveLength(1); // three tries, one row
      expect(weekly[0]).toMatchObject({ status: 'SKIPPED', attempts: 3, period: IST_MONDAY });
      expect(weekly[0]!.noticeAt).not.toBeNull();
      expect(dm()).toHaveBeenCalledTimes(1); // one notice, not one per retry
      expect(dm().mock.calls[0]![0]).toContain('Weekly report for 2026-12-14 was not sent');
      const bell = await prisma.notification.findMany({ where: { userId: w.userId, type: 'REPORT_FAILED' } });
      expect(bell).toHaveLength(1);
      expect(bell[0]).toMatchObject({ link: '/admin/scheduled-reports' });
      expect((await prisma.notification.count({ where: { userId: w.otherUserId, type: 'REPORT_FAILED' } }))).toBe(0); // Super Admins only
    });

    it('the retry that succeeds updates the same row to SENT', async () => {
      await inst.dispatchWeeklyReportRecorded(w.orgId, { now: MONDAY }, fake({ sent: true, email: 'SENT to 1 from a@x.example.com' }));
      const weekly = (await runs()).filter((r) => r.kind === 'WEEKLY_REPORT');
      expect(weekly).toHaveLength(1);
      expect(weekly[0]).toMatchObject({ status: 'SENT', attempts: 4 });
      expect(dm()).not.toHaveBeenCalled(); // recovered: no second notice
    });

    it('a report that throws is recorded FAILED with the error, notified, and the error still reaches the caller', async () => {
      await expect(inst.dispatchDailyReportRecorded(w.orgId, { now: TUESDAY, day: '2026-12-15' }, fake(new Error('Gmail: invalid_grant')))).rejects.toThrow('invalid_grant');
      const row = (await runs()).find((r) => r.period === '2026-12-15')!;
      expect(row).toMatchObject({ kind: 'DAILY_REPORT', status: 'FAILED', error: 'Gmail: invalid_grant' });
      expect(dm()).toHaveBeenCalledTimes(1);
      expect(dm().mock.calls[0]![0]).toContain('failed');
    });

    it('a partly delivered report (email out, Slack failed) is PARTIAL and raises a notice', async () => {
      await inst.dispatchDailyReportRecorded(w.orgId, { now: new Date('2026-12-16T15:00:00Z') }, fake({ sent: true, email: 'SENT to 2 from a@x.example.com', slack: 'FAILED: channel_not_found', reason: 'report for 2026-12-16' }));
      const row = (await runs()).find((r) => r.period === '2026-12-16')!;
      expect(row.status).toBe('PARTIAL');
      expect(dm()).toHaveBeenCalledTimes(1);
    });

    it('test sends are never recorded and never notify', async () => {
      await inst.dispatchDailyReportRecorded(w.orgId, { now: MONDAY, testTo: 'owner@example.com' }, fake({ sent: false, email: 'FAILED: boom' }));
      await expect(inst.dispatchWeeklyReportRecorded(w.orgId, { now: MONDAY, testTo: 'owner@example.com' }, fake(new Error('x')))).rejects.toThrow();
      expect((await runs()).filter((r) => r.period === '2026-12-14' && r.kind === 'DAILY_REPORT')).toHaveLength(1); // only the earlier real run
      expect(dm()).not.toHaveBeenCalled();
    });

    it('run health says failing, overdue or fine', async () => {
      const health = await history.runHealth(w.orgId, new Date('2026-12-16T16:00:00Z'));
      const by = Object.fromEntries(health.map((h) => [h.kind, h]));
      expect(by.WEEKLY_REPORT!.state).toBe('ok');
      expect(by.DAILY_REPORT!.state).toBe('failing'); // the latest daily run (16 Dec) was PARTIAL
      expect(by.DELIVERABILITY_DIGEST!.state).toBe('never');
      expect((await history.runHealth(w.orgId, new Date('2027-02-01T00:00:00Z'))).find((h) => h.kind === 'WEEKLY_REPORT')!.state).toBe('overdue');
    });
  });

  describe('exceptions report', () => {
    beforeAll(async () => {
      w = await freshWorld();
      const stale = new Date(MONDAY.getTime() - 3 * DAY);
      await seed(prisma, async (tx) => {
        // mailboxes: one healthy, one expired (it has sent mail), one connected but not read for 5 days
        await tx.emailProviderAccount.update({ where: { id: w.accountId }, data: { status: 'CONNECTED', refreshTokenEnc: 'x', lastSyncAt: new Date(MONDAY.getTime() - HOUR) } });
        await tx.emailProviderAccount.update({ where: { id: w.account2Id }, data: { status: 'EXPIRED', refreshTokenEnc: 'x' } });
        await tx.user.create({ data: { id: 'e_u3', organizationId: w.orgId, email: `three.${w.tag}@${w.tag}.example.com`, name: 'User three', role: 'OPERATOR', status: 'ACTIVE' } });
        await tx.emailProviderAccount.create({ data: { id: 'e_acc3', organizationId: w.orgId, workspaceId: w.ws, userId: 'e_u3', emailAddress: `stale.${w.tag}@x.example.com`, status: 'CONNECTED', refreshTokenEnc: 'x', lastSyncAt: new Date(MONDAY.getTime() - 5 * DAY) } });
        const camp = (id: string, name: string, status: string, over: Record<string, unknown> = {}) =>
          tx.campaign.create({ data: { id, organizationId: w.orgId, workspaceId: w.ws, name, datasetId: 'ds', templateId: 'tpl', templateVersionId: 'tv', createdById: w.userId, status: status as never, ...over } });
        await camp('e_paused', 'Paused drive', 'PAUSED', { updatedAt: stale });
        await tx.batch.create({ data: { id: 'e_paused_b', campaignId: 'e_paused', label: 'B1', status: 'PAUSED' as never } });
        await camp('e_fresh', 'Running right now', 'RUNNING', { updatedAt: new Date(MONDAY.getTime() - HOUR) });
        await tx.batch.create({ data: { id: 'e_fresh_b', campaignId: 'e_fresh', label: 'B1', status: 'RUNNING' as never } });
        await camp('e_wait', 'Waiting for a decision', 'PENDING_APPROVAL', { submittedAt: new Date(MONDAY.getTime() - 30 * HOUR) });
        await camp('e_wait2', 'Decided just now', 'PENDING_APPROVAL', { submittedAt: new Date(MONDAY.getTime() - 2 * HOUR) });
        const blast = (id: string, status: string) =>
          tx.recruiterBlast.create({ data: { id, organizationId: w.orgId, workspaceId: w.ws, createdById: w.userId, name: `Blast ${id}`, subject: 's', html: 'x', plainText: 'x', body: 'x', status, updatedAt: stale } });
        await blast('e_rb1', 'SENDING');
        await tx.recruiterBlastGroup.create({ data: { id: 'e_rb1_g', blastId: 'e_rb1', seq: 1, status: 'SENT', recipientCount: 1, sentAt: new Date(MONDAY.getTime() - 2 * DAY) } });
        await tx.recruiterBlastRecipient.createMany({ data: [{ id: 'e_rb1_r1', blastId: 'e_rb1', email: 'a@r.example.com', status: 'QUEUED' }, { id: 'e_rb1_r2', blastId: 'e_rb1', email: 'b@r.example.com', status: 'QUEUED' }] });
      });
      const paused = { id: 'e_paused', batchId: 'e_paused_b', workspaceId: w.ws };
      const fresh = { id: 'e_fresh', batchId: 'e_fresh_b', workspaceId: w.ws };
      for (const who of ['p1', 'p2', 'p3']) await seedEmail(prisma, w, paused, { who, sentAt: new Date(MONDAY.getTime() - 4 * DAY), status: 'QUEUED' });
      await seedEmail(prisma, w, fresh, { who: 'f1', sentAt: new Date(MONDAY.getTime() - HOUR), status: 'QUEUED' });
      // the sender mailbox that expired has carried mail
      await seedEmail(prisma, w, paused, { who: 'old', sentAt: new Date(MONDAY.getTime() - 10 * DAY), accountId: w.account2Id });
    });

    it('lists what is stuck, oldest first, critical before warning, with the count of everything matching', async () => {
      const settings = await (await import('@/lib/settings/org')).getOrgSettings(w.orgId);
      const data = await exc.collectExceptions(w.orgId, settings, MONDAY);
      expect(data.failed).toEqual([]);
      const by = Object.fromEntries(data.exceptions.map((e) => [e.id, e]));
      expect(Object.keys(by).sort()).toEqual(['approvals-pending', 'mailbox-broken', 'mailbox-unread', 'stuck-campaigns', 'stuck-recruiter']);
      expect(by['stuck-campaigns']).toMatchObject({ count: 1, severity: 'critical' }); // paused for 72 h; the one running now is not stuck
      expect(by['stuck-campaigns']!.items[0]!.detail).toContain('3 still queued');
      expect(by['stuck-recruiter']).toMatchObject({ count: 1 });
      expect(by['stuck-recruiter']!.items[0]!.detail).toContain('2 recruiters still waiting');
      expect(by['approvals-pending']).toMatchObject({ count: 1 }); // 30 h waiting counts, 2 h does not
      expect(by['mailbox-broken']!.items.map((i) => i.detail)).toEqual(['login expired']);
      expect(by['mailbox-unread']!.items[0]!.label).toContain('stale.');
      const sev = data.exceptions.map((e) => e.severity);
      expect(sev).toEqual([...sev].sort((a, b) => (a === 'critical' ? 0 : 1) - (b === 'critical' ? 0 : 1)));
    });

    it('sends it once a day: the email and Slack carry the list, the run is recorded, the day is claimed', async () => {
      const r = await runAlertMod.runAlert(exc.EXCEPTIONS_SPEC, w.orgId, { now: MONDAY });
      expect(r).toMatchObject({ sent: true, status: 'SENT', items: 5 });
      expect(email()).toHaveBeenCalledTimes(1);
      const sent = email().mock.calls[0]![0];
      expect(sent.subject).toContain('5 things need you');
      expect(sent.to.sort()).toEqual([`one.${w.tag}@${w.tag}.example.com`, `two.${w.tag}@${w.tag}.example.com`].sort()); // the daily report's recipients: Super Admin + Admin
      expect(sent.html).toContain('Paused drive');
      expect(sent.html).toContain('Waiting for a decision');
      expect(sent.html).not.toContain('Running right now');
      // In Slack it is a private message under its own name, never a post in the team channel (that only gets the daily and weekly report).
      expect(alertDms()).toHaveLength(1);
      expect(alertDms()[0]![0]).toContain('Paused drive');
      expect(alertDms()[0]![2]).toMatchObject({ username: 'MailFlow Exceptions', iconEmoji: ':rotating_light:' });
      expect(slack()).not.toHaveBeenCalled();
      expect(picture()).not.toHaveBeenCalled();
      expect(await marker('lastExceptionsReportOn')).toBe(IST_MONDAY);
      expect(await prisma.reportRun.findUnique({ where: { organizationId_kind_period: { organizationId: w.orgId, kind: 'EXCEPTIONS_REPORT', period: IST_MONDAY } } })).toMatchObject({ status: 'SENT', items: 5, attempts: 1 });
      // called again the same day (the timer calls every 30 minutes): nothing more goes out
      const again = await runAlertMod.runAlert(exc.EXCEPTIONS_SPEC, w.orgId, { now: new Date(MONDAY.getTime() + 30 * 60_000) });
      expect(again).toMatchObject({ sent: false, status: null });
      expect(email()).toHaveBeenCalledTimes(1);
    });

    it('when nothing could be sent the day is given back, it is tried again, and the failure is noticed once', async () => {
      const day2 = TUESDAY;
      email().mockResolvedValue('FAILED: Gmail 401');
      dm().mockImplementation(async (text: string) => (String(text).startsWith(':warning:') ? 'SENT to U00000000' : 'SKIPPED: Slack is not configured'));
      const first = await runAlertMod.runAlert(exc.EXCEPTIONS_SPEC, w.orgId, { now: day2 });
      expect(first).toMatchObject({ sent: false, status: 'FAILED' });
      expect(await marker('lastExceptionsReportOn')).toBe(IST_MONDAY); // given back: Tuesday is not claimed
      const second = await runAlertMod.runAlert(exc.EXCEPTIONS_SPEC, w.orgId, { now: new Date(day2.getTime() + 30 * 60_000) });
      expect(second.status).toBe('FAILED');
      expect(notices()).toHaveLength(1); // one notice for two tries
      email().mockResolvedValue('SENT to 2 from sender@example.com');
      const third = await runAlertMod.runAlert(exc.EXCEPTIONS_SPEC, w.orgId, { now: new Date(day2.getTime() + 60 * 60_000) });
      expect(third).toMatchObject({ sent: true, status: 'SENT' });
      const row = await prisma.reportRun.findUnique({ where: { organizationId_kind_period: { organizationId: w.orgId, kind: 'EXCEPTIONS_REPORT', period: '2026-12-15' } } });
      expect(row).toMatchObject({ status: 'SENT', attempts: 3 });
      expect(await marker('lastExceptionsReportOn')).toBe('2026-12-15');
    });

    it('is CLEAR (recorded, no email) when nothing is stuck', async () => {
      await resetAll(prisma);
      w = await freshWorld();
      email().mockClear();
      const clear = await runAlertMod.runAlert(exc.EXCEPTIONS_SPEC, w.orgId, { now: MONDAY });
      expect(clear).toMatchObject({ sent: false, status: 'CLEAR' });
      expect(email()).not.toHaveBeenCalled();
      expect(await prisma.reportRun.count({ where: { organizationId: w.orgId, status: 'CLEAR' } })).toBe(1);
    });

    it('a test goes to one address, ignores the data and touches no marker, history, Slack or notice', async () => {
      email().mockClear();
      const before = await marker('lastExceptionsReportOn');
      const runsBefore = await prisma.reportRun.count({ where: { organizationId: w.orgId } });
      const r = await runAlertMod.runAlert(exc.EXCEPTIONS_SPEC, w.orgId, { now: TUESDAY, testTo: 'owner@example.com' });
      expect(r.status).toBe('SENT');
      expect(email().mock.calls[0]![0]).toMatchObject({ to: ['owner@example.com'], cc: [], visible: true });
      expect(email().mock.calls[0]![0].subject).toMatch(/^\[Test\]/);
      expect(slack()).not.toHaveBeenCalled();
      expect(alertDms()).toHaveLength(0);
      expect(await marker('lastExceptionsReportOn')).toBe(before);
      expect(await prisma.reportRun.count({ where: { organizationId: w.orgId } })).toBe(runsBefore);
      expect(dm()).not.toHaveBeenCalled();
    });

    it('turned off means no run at all', async () => {
      await prisma.integrationSettings.update({ where: { organizationId: w.orgId }, data: { settings: { alerts: { exceptionsReport: { enabled: false } } } } });
      const r = await runAlertMod.runAlert(exc.EXCEPTIONS_SPEC, w.orgId, { now: MONDAY });
      expect(r).toMatchObject({ sent: false, status: null, reason: 'turned off' });
      expect(email()).not.toHaveBeenCalled();
    });
  });

  describe('deliverability digest', () => {
    const sentAt = new Date(MONDAY.getTime() - 2 * DAY);

    beforeAll(async () => {
      w = await freshWorld();
      await seed(prisma, async (tx) => {
        await tx.emailProviderAccount.updateMany({ where: { organizationId: w.orgId }, data: { status: 'CONNECTED', refreshTokenEnc: 'x', lastSyncAt: new Date(MONDAY.getTime() - HOUR) } });
      });
      const camp = await seedCampaign(prisma, w, { name: 'Big drive' });
      // mailbox 1: 40 emails, 5 bounced (12.5%) -> over the line. mailbox 2: 5 emails, 2 bounced: too few to judge.
      for (let i = 0; i < 40; i++) await seedEmail(prisma, w, camp, { who: `m1_${i}`, sentAt, ...(i < 5 ? { bouncedAfterMin: 5 } : {}) });
      const camp2 = await seedCampaign(prisma, w, { workspaceId: w.ws2, createdById: w.otherUserId, name: 'Small drive' });
      for (let i = 0; i < 5; i++) await seedEmail(prisma, w, camp2, { who: `m2_${i}`, sentAt, ...(i < 2 ? { bouncedAfterMin: 5 } : {}) });
      await seed(prisma, async (tx) => {
        await tx.emailSuppression.updateMany({ where: { workspaceId: w.ws, reason: 'BOUNCED' }, data: { category: 'USER_UNKNOWN', statusCode: '5.1.1' } });
        await tx.emailSuppression.updateMany({ where: { workspaceId: w.ws2, reason: 'BOUNCED' }, data: { category: 'POLICY_BLOCK', statusCode: '5.7.1' } });
      });
    });

    it('computes per channel and per mailbox from the Outreach definitions and flags the mailbox over the line', async () => {
      const settings = await (await import('@/lib/settings/org')).getOrgSettings(w.orgId);
      const d = await del.collectDeliverability(w.orgId, settings, MONDAY);
      const camp = d.channels.find((c) => c.channel === 'CAMPAIGN')!;
      expect(camp).toMatchObject({ sent: 45, bounced: 7, delivered: 38 });
      expect(camp.bouncePct).toBe(15.6);
      expect(d.mailboxes.map((m) => [m.email.split('.')[0], m.sent, m.bounced, m.flagged])).toEqual([['sender1', 40, 5, true], ['sender2', 5, 2, false]]);
      expect(d.flagged).toHaveLength(1);
      // 2 of 7 bounces are policy blocks: 28.6% -> a reputation flag (>= 10% on >= 10 bounces is not met with 7 bounces)
      expect(d.reputationPct).toBe(28.6);
      expect(d.reputationFlag).toBe(false);
      expect(d.reasons.map((r) => [r.key, r.count])).toEqual([['USER_UNKNOWN', 5], ['POLICY_BLOCK', 2]]);
      // the digest's numbers are the Outreach report's: same function, same window
      const { outreachFunnel } = await import('@/lib/outreach/definitions');
      const f = await outreachFunnel({ organizationId: w.orgId }, { from: new Date(MONDAY.getTime() - 7 * DAY), to: MONDAY });
      expect(f.CAMPAIGN.bounced).toBe(camp.bounced);
    });

    it('sends because a mailbox is flagged, on any weekday, once', async () => {
      const r = await runAlertMod.runAlert(del.DELIVERABILITY_SPEC, w.orgId, { now: TUESDAY });
      expect(r).toMatchObject({ sent: true, status: 'SENT', items: 1 });
      const sent = email().mock.calls[0]![0];
      expect(sent.subject).toContain('1 mailbox over 10% bounces');
      expect(sent.html).toContain('sender1.');
      expect(sent.html).toContain('12.5%');
      expect(alertDms()[0]![0]).toContain('12.5%');
      expect(alertDms()[0]![2]).toMatchObject({ username: 'MailFlow Deliverability' });
      expect(slack()).not.toHaveBeenCalled(); // the team channel is for the report only
      expect(await marker('lastDeliverabilityDigestOn')).toBe('2026-12-15');
    });

    it('without a flag it stays quiet on a Tuesday (CLEAR) and sends the weekly summary on a Monday', async () => {
      await seed(prisma, async (tx) => {
        await tx.emailSuppression.deleteMany({ where: { workspaceId: { in: [w.ws, w.ws2] } } });
      });
      email().mockClear();
      slack().mockClear();
      dm().mockClear();
      const tue = await runAlertMod.runAlert(del.DELIVERABILITY_SPEC, w.orgId, { now: new Date('2026-12-22T04:00:00Z') });
      expect(tue).toMatchObject({ sent: false, status: 'CLEAR' });
      expect(email()).not.toHaveBeenCalled();
      const mon = await runAlertMod.runAlert(del.DELIVERABILITY_SPEC, w.orgId, { now: MONDAY });
      expect(mon).toMatchObject({ sent: true, status: 'SENT' });
      expect(email().mock.calls[0]![0].subject).toContain('weekly summary');
    });

    it('flags a reputation problem when policy and spam blocks are a tenth of 10 or more bounces', () => {
      const d = { from: MONDAY, to: MONDAY, channels: [], mailboxes: [], flagged: [], reasons: [], reputationPct: 40, reputationFlag: true, broken: [], bounceFlagPct: 10, minSends: 30 };
      expect(del.shouldSendDeliverability(d as never, TUESDAY)).toBe(true);
      expect(del.renderDeliverability(d as never, TUESDAY).html).toContain('40% of the bounces are policy or spam blocks');
    });
  });
});
