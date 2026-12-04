import { beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * Several Recruiter Bulk Sends running at the same time share the sender fairly: a big send with
 * many mailboxes and thousands of emails left cannot take every slot of every round and starve a
 * small send that started later (a 37-email send once got 5 emails out in 31 minutes beside a
 * 3,671-email one). A small in-memory database, nothing real is sent.
 */

import { shareSlots } from '@/lib/recruiterSend/fairShare';

describe('shareSlots', () => {
  it('a lone send gets what it can use, up to the slots', () => {
    expect(shareSlots([4], 10)).toEqual([4]);
    expect(shareSlots([40], 10)).toEqual([10]);
  });

  it('every send with something ready gets one slot before any gets a second', () => {
    // One big send (18 mailboxes ready) and three small ones (1 each), 10 slots: the old order gave the big one all 10.
    expect(shareSlots([18, 1, 1, 1], 10)).toEqual([7, 1, 1, 1]);
    expect(shareSlots([1, 18, 1, 1], 10)).toEqual([1, 7, 1, 1]);
  });

  it('what a send cannot use goes to the others, so no slot is left idle', () => {
    expect(shareSlots([1, 1, 20], 10)).toEqual([1, 1, 8]);
    expect(shareSlots([3, 20, 2], 12)).toEqual([3, 7, 2]);
  });

  it('never gives more than is ready or more than the slots, and handles nothing to do', () => {
    expect(shareSlots([2, 2], 10)).toEqual([2, 2]);
    expect(shareSlots([], 10)).toEqual([]);
    expect(shareSlots([5, 5], 0)).toEqual([0, 0]);
    expect(shareSlots([5, 5], -3)).toEqual([0, 0]);
    expect(shareSlots([0, 3], 5)).toEqual([0, 3]);
  });

  it('with more sends than slots the turn moves on, so each send is served every few rounds', () => {
    const served = [0, 0, 0, 0, 0, 0];
    for (let round = 0; round < 6; round++) shareSlots([1, 1, 1, 1, 1, 1], 2, round).forEach((n, i) => (served[i]! += n));
    expect(served).toEqual([2, 2, 2, 2, 2, 2]); // 6 rounds x 2 slots, evenly
    expect(shareSlots([1, 1, 1, 1], 2, 0)).toEqual([1, 1, 0, 0]);
    expect(shareSlots([1, 1, 1, 1], 2, 3)).toEqual([1, 0, 0, 1]);
  });

  it('is fair for any mix: nobody who could use more is more than one behind anybody else', () => {
    let seed = 7;
    const rand = (n: number) => ((seed = (seed * 48271) % 2147483647) % n);
    for (let t = 0; t < 500; t++) {
      const ready = Array.from({ length: 1 + rand(8) }, () => rand(20));
      const slots = rand(30);
      const share = shareSlots(ready, slots, rand(10));
      expect(share.reduce((a, b) => a + b, 0)).toBe(Math.min(slots, ready.reduce((a, b) => a + b, 0)));
      share.forEach((s, i) => expect(s).toBeLessThanOrEqual(ready[i]!));
      share.forEach((s, i) => share.forEach((o, j) => { if (s < ready[i]!) expect(o).toBeLessThanOrEqual(s + 1); }));
    }
  });
});

interface G { id: string; blastId: string; seq: number; status: string; plannedAccountId: string | null; accountId: string | null; recipientCount: number; sentAt: Date | null; attempts: number; createdAt: Date }
const state = { blasts: [] as any[], groups: [] as G[], accounts: new Map<string, any>() };
const statusOk = (want: any, s: string) => (want === undefined ? true : typeof want === 'string' ? want === s : want.in.includes(s));
const blastOf = (id: string) => state.blasts.find((b) => b.id === id)!;

const db = {
  recruiterBlast: {
    findMany: vi.fn(async () => state.blasts.filter((b) => b.status === 'SENDING').sort((a, b) => a.startedAt - b.startedAt)),
    findUnique: vi.fn(async (q: any) => ({ status: blastOf(q.where.id).status })),
    updateMany: vi.fn(async (q: any) => {
      const b = q.where.id ? blastOf(q.where.id) : null;
      if (b && q.where.status === b.status && q.data.status) b.status = q.data.status;
      return { count: b ? 1 : 0 };
    }),
    update: vi.fn(async (q: any) => Object.assign(blastOf(q.where.id), q.data)),
    count: vi.fn(async () => 0),
  },
  recruiterBlastGroup: {
    findMany: vi.fn(async (q: any) => {
      if (q.where.createdAt) return []; // recoverStuck: nothing is stuck here
      const orphan = (g: G) => !q.where.OR || g.plannedAccountId === null || !(q.where.OR[1].plannedAccountId.notIn as string[]).includes(g.plannedAccountId);
      return state.groups.filter((g) => g.blastId === q.where.blastId && statusOk(q.where.status, g.status) && orphan(g)).sort((a, b) => a.seq - b.seq).map((g) => ({ ...g }));
    }),
    findFirst: vi.fn(async (q: any) => {
      if (q.select?.recipientCount === undefined) return null;
      const g = state.groups.filter((x) => x.blastId === q.where.blastId && statusOk(q.where.status, x.status) && (q.where.plannedAccountId === undefined || x.plannedAccountId === q.where.plannedAccountId)).sort((a, b) => a.seq - b.seq)[0];
      return g ? { ...g } : null;
    }),
    count: vi.fn(async (q: any) => state.groups.filter((g) => g.blastId === q.where.blastId && statusOk(q.where.status, g.status)).length),
    groupBy: vi.fn(async (q: any) => {
      const mine = state.groups.filter((x) => x.blastId === q.where.blastId && statusOk(q.where.status, x.status));
      if (q.by[0] === 'plannedAccountId') {
        const by = new Map<string | null, number>();
        for (const g of mine) by.set(g.plannedAccountId, (by.get(g.plannedAccountId) ?? 0) + 1);
        return [...by].map(([plannedAccountId, n]) => ({ plannedAccountId, _count: { _all: n } }));
      }
      const rows = mine.filter((g) => g.accountId && (!q.where.sentAt || g.sentAt));
      const by = new Map<string, G[]>();
      for (const g of rows) by.set(g.accountId!, [...(by.get(g.accountId!) ?? []), g]);
      return [...by].map(([accountId, gs]) =>
        q._sum ? { accountId, _sum: { recipientCount: gs.reduce((n, g) => n + g.recipientCount, 0) } } : { accountId, _max: { sentAt: new Date(Math.max(...gs.map((g) => g.sentAt!.getTime()))) } },
      );
    }),
    updateMany: vi.fn(async (q: any) => {
      if (typeof q.where.id === 'string') {
        const g = state.groups.find((x) => x.id === q.where.id)!;
        if (g.status !== q.where.status) return { count: 0 };
        if (q.data.status === 'SENDING') {
          const none = q.where.blast.groups.none;
          // One message per mailbox at a time within a send, as the real claim says.
          if (state.groups.some((x) => x.blastId === g.blastId && x.status === 'SENDING' && (!none.accountId || x.accountId === none.accountId))) return { count: 0 };
          Object.assign(g, { status: 'SENDING', sentAt: q.data.sentAt, accountId: q.data.accountId, attempts: g.attempts + 1 });
        }
        return { count: 1 };
      }
      const ids: string[] = q.where.id?.in ?? [];
      for (const g of state.groups) if (ids.includes(g.id) && q.data.plannedAccountId !== undefined) g.plannedAccountId = q.data.plannedAccountId;
      return { count: ids.length };
    }),
    update: vi.fn(async (q: any) => Object.assign(state.groups.find((g) => g.id === q.where.id)!, q.data)),
  },
  recruiterBlastRecipient: {
    findMany: vi.fn(async (q: any) => [{ id: `r-${q.where.groupId}`, email: `${q.where.groupId}@corp.com`, name: null, data: null }]),
    updateMany: vi.fn(async () => ({ count: 1 })),
  },
  emailProviderAccount: { findUnique: vi.fn(async (q: any) => state.accounts.get(q.where.id) ?? null), update: vi.fn() },
  documentTemplate: { findMany: vi.fn(async () => []) },
  emailSuppression: { findMany: vi.fn(async () => []) },
  $transaction: vi.fn(async (ops: unknown[]) => Promise.all(ops)),
};
vi.mock('@/lib/db/client', () => ({ prisma: db }));
vi.mock('@vercel/functions', () => ({ waitUntil: vi.fn() }));
vi.mock('@/lib/queue/drain', () => ({
  backoffUntil: vi.fn(async () => 0),
  usageLast24h: vi.fn(async () => ({ messages: 0, totalRecipients: 0, unique: new Set() })),
  wouldExceedDaily: vi.fn(() => false),
}));
vi.mock('@/lib/email/gmail', () => ({ GmailProvider: class {} }));
const allowed = new Set<string>();
vi.mock('@/lib/recruiterSend/access', () => ({ allowedMailboxIds: vi.fn(async () => allowed) }));
vi.mock('@/lib/recruiterSend/replies', () => ({ suppressRejectedRecruiter: vi.fn(), markRecruiterBounced: vi.fn() }));
vi.mock('@/lib/storage/files', () => ({ readRef: vi.fn(), BUCKET: 'b', storageEnabled: () => false }));

const { runRecruiterWorker, MAX_PARALLEL } = await import('@/lib/recruiterSend/worker');

const sent: { from: string; to: string; blast: string }[] = [];
let inFlight = 0;
let maxInFlight = 0;
const send = async (account: any, input: any) => {
  inFlight++;
  maxInFlight = Math.max(maxInFlight, inFlight);
  sent.push({ from: account.emailAddress, to: input.to, blast: String(input.to).split('-')[0]! });
  await new Promise((r) => setTimeout(r, 5));
  inFlight--;
  return { providerMessageId: `m${sent.length}`, threadId: 't', messageIdHeader: '<x>' };
};
const run = (maxParallel?: number) => runRecruiterWorker({ budgetMs: 45_000, send, staggerMs: () => 0, maxParallel, sleep: async (ms) => { vi.setSystemTime(Date.now() + ms); } });
/** A cloud run is short (it hands over to the next one); this is a few of them in a row. */
const runMany = async (n: number, maxParallel?: number) => { for (let i = 0; i < n; i++) await run(maxParallel); };
/** The laptop's run (app/api/cron/recruiter-send/route.ts): two minutes, 25 s kept back, a slot per mailbox. */
const runLaptop = () => runRecruiterWorker({ budgetMs: 120_000, reserveMs: 25_000, maxParallel: 50, send, staggerMs: () => 0, sleep: async (ms) => { vi.setSystemTime(Date.now() + ms); } });

/** A send of `count` emails over `mailboxes`, planned round robin; `order` is when it started (lower = earlier). */
function addSend(id: string, mailboxes: string[], count: number, order: number, gapSeconds = 3) {
  for (const m of mailboxes) {
    state.accounts.set(m, { id: m, emailAddress: `${m}@masaischool.com`, displayName: null, status: 'CONNECTED', refreshTokenEnc: 'x' });
    allowed.add(m);
  }
  state.blasts.push({
    id, organizationId: 'o1', createdById: 'u1', workspaceId: 'w1', name: id, mode: 'INDIVIDUAL', sendOrder: 'PARALLEL', status: 'SENDING', toAddress: null, startedAt: order,
    subject: 'Hi', html: '<p>Hi</p>', plainText: 'Hi', fromName: null, replyTo: null, ccAddresses: [], accountIds: mailboxes, accountLimits: {}, video: null,
    attachmentDocumentIds: [], gapSeconds, note: null,
  });
  for (let i = 0; i < count; i++) {
    state.groups.push({ id: `${id}-g${i + 1}`, blastId: id, seq: i + 1, status: 'PENDING', plannedAccountId: mailboxes[i % mailboxes.length]!, accountId: null, recipientCount: 1, sentAt: null, attempts: 0, createdAt: new Date() });
  }
}
const sentBy = (blast: string) => sent.filter((s) => s.blast === blast).length;

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.clearAllMocks();
  state.blasts = [];
  state.groups = [];
  state.accounts = new Map();
  allowed.clear();
  sent.length = 0;
  inFlight = 0;
  maxInFlight = 0;
});

describe('sends running together', () => {
  const big = Array.from({ length: 12 }, (_, i) => `big${String(i + 1).padStart(2, '0')}`);

  it('a small send gets a message in the very first round beside a big one that could fill it', async () => {
    addSend('big', big, 120, 1); // started first, 12 mailboxes ready: before, it took all 10 slots of every round
    addSend('s1', ['p1'], 5, 2);
    addSend('s2', ['p2'], 5, 3);
    await run();
    const firstRound = sent.slice(0, MAX_PARALLEL);
    expect(firstRound.filter((s) => s.blast === 's1')).toHaveLength(1);
    expect(firstRound.filter((s) => s.blast === 's2')).toHaveLength(1);
    expect(firstRound.filter((s) => s.blast === 'big')).toHaveLength(MAX_PARALLEL - 2); // and no slot is left idle
    expect(maxInFlight).toBe(MAX_PARALLEL);
  });

  it('the small sends finish within a few runs while the big one carries on, none of them is starved', async () => {
    // The big send always has 10 or more mailboxes ready (in real life a Gmail send takes a second or two, so each
    // mailbox's 3 s pause is over by the next round; a pause of 0 models that here). That used to leave the small
    // sends nothing at all for as long as the big one lasted.
    addSend('big', big, 600, 1, 0);
    addSend('s1', ['p1'], 5, 2);
    addSend('s2', ['p2'], 5, 3);
    await run();
    expect(sentBy('s1')).toBeGreaterThanOrEqual(2); // already in the first run, a message each round
    expect(sentBy('s2')).toBeGreaterThanOrEqual(2);
    await runMany(3);
    // Every email of both small sends is out (the send is marked completed by the next round's check).
    for (const id of ['s1', 's2']) expect(state.groups.filter((g) => g.blastId === id).every((g) => g.status === 'SENT')).toBe(true);
    expect(sentBy('s1')).toBe(5);
    expect(sentBy('s2')).toBe(5);
    expect(sentBy('big')).toBeGreaterThan(40); // the big one kept going all the while, on the slots the small ones could not use
  });

  it('the laptop run (two minutes, a slot per mailbox) puts every ready mailbox of every send out together and finishes the small sends in one run', async () => {
    addSend('big', big, 240, 1);
    addSend('s1', ['p1'], 5, 2);
    addSend('s2', ['p2'], 5, 3);
    await runLaptop();
    expect(maxInFlight).toBe(14); // 12 big mailboxes + 1 + 1, all in the first round
    for (const id of ['s1', 's2']) expect(state.groups.filter((g) => g.blastId === id).every((g) => g.status === 'SENT')).toBe(true);
    expect(sentBy('big')).toBeGreaterThan(12 * 5); // well over a Vercel-style run's ~3 rounds
  });

  it('every message goes out once, and a mailbox is not asked for two messages of one send at the same time', async () => {
    addSend('big', big, 60, 1);
    addSend('s1', ['p1'], 6, 2);
    await runMany(3);
    const tos = sent.map((s) => s.to);
    expect(new Set(tos).size).toBe(tos.length);
    const done = state.groups.filter((g) => g.status === 'SENT' || g.status === 'SENDING');
    expect(done.length).toBe(sent.length);
  });

  it('with more sends than slots nobody is left out: four one-mailbox sends, two slots', async () => {
    for (let i = 1; i <= 4; i++) addSend(`q${i}`, [`q${i}m`], 3, i);
    await runMany(4, 2);
    expect(maxInFlight).toBeLessThanOrEqual(2);
    for (let i = 1; i <= 4; i++) expect(sentBy(`q${i}`)).toBe(3);
  });

  it('a send that is waiting on its mailbox does not hold up the others', async () => {
    addSend('stuck', ['st1'], 5, 1);
    addSend('s1', ['p1'], 3, 2);
    state.accounts.get('st1').status = 'EXPIRED';
    const r = await run();
    expect(r.waiting).toMatch(/st1@masaischool.com is disconnected/);
    expect(sentBy('s1')).toBe(3);
    expect(sentBy('stuck')).toBe(0);
  });
});
