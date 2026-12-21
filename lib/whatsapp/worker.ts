import { waitUntil } from '@vercel/functions';
import type { WhatsAppCampaign, WhatsAppProvider, WhatsAppRecipient, WhatsAppSend } from '@prisma/client';
import { prisma } from '@/lib/db/client';
import { appBaseUrl } from '@/lib/app-url';
import { audit } from '@/lib/audit/log';
import { sendLockReasonOf } from '@/lib/orgs/access';
import { postAlertDm } from '@/lib/notify/system';
import { AiSensyProvider, DEFAULT_USER_NAME, providerMode, redact, type Outcome, type ProviderAdapter } from '@/lib/whatsapp/provider';
import { MockProvider } from '@/lib/whatsapp/mockProvider';
import { getProviderRow, resolveCredentials, type Credentials } from '@/lib/whatsapp/providerConfig';
import { ratesFrom } from '@/lib/whatsapp/cost';
import { WENT } from '@/lib/whatsapp/knowledge';

/**
 * Sends WhatsApp messages (docs/whatsapp-sender/DESIGN.md, 8.3), copied on purpose from the Recruiter Bulk Send worker's safety rules:
 *
 *  1. CLAIM BEFORE YOU SEND. A message is claimed (QUEUED -> SENDING) with a conditional update; only the run whose update changed a row may call
 *     the provider. Two runs (the laptop and Oracle, or a retry of a cron call) can never both send the same message.
 *  2. NEVER AUTO-RESEND WHAT MAY HAVE GONE. AiSensy has no idempotency key. A message left SENDING for 10 minutes, or one whose answer we could
 *     not read, becomes UNCERTAIN ("Check needed") and is sent again only when a person says so.
 *  3. GATES RIGHT BEFORE EVERY MESSAGE, not only when the send was made: the send is still running, the organisation is not locked, the number has
 *     not opted out since, the exact same message did not go meanwhile in another send, a key exists.
 *  4. A WRONG TEMPLATE, KEY OR WALLET PAUSES THE SEND (with the reason in words and a private Slack message) instead of failing every row.
 *  5. PACE: at most MAX_IN_FLIGHT calls at once, about 10 a second, sends take turns so a big one does not starve a small one.
 */
export const MAX_ATTEMPTS = 3;
export const BACKOFF_MS = [2_000, 10_000, 60_000];
export const STUCK_MS = 10 * 60_000;
export const MAX_IN_FLIGHT = 5;
const PACE_MS = 500; // a batch of 5 every half second = about 10 a second
const RESERVE_MS = 8_000;

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** A message that was tried before waits 2 s, then 10 s, then 60 s before its next try. Never-tried messages are ready at once. */
export function isReady(attempts: number, claimedAt: Date | null, now: number): boolean {
  if (attempts <= 0 || !claimedAt) return true;
  const wait = BACKOFF_MS[Math.min(attempts, BACKOFF_MS.length) - 1]!;
  return claimedAt.getTime() + wait <= now;
}

let sharedMock: MockProvider | null = null;
/** The real provider, or the mock when WHATSAPP_PROVIDER=mock (local previews: nothing leaves the machine). */
export function defaultAdapter(): ProviderAdapter {
  if (providerMode() === 'mock') return (sharedMock ??= new MockProvider());
  return new AiSensyProvider();
}

export interface RunOptions {
  /** How long this run may take (a Vercel call has 60 s; the laptop may use two minutes). */
  budgetMs?: number;
  /** Only this send (a test send is sent at once, by the request that made it). */
  sendId?: string;
  adapter?: ProviderAdapter;
  paceMs?: number;
  maxInFlight?: number;
  /** Replaceable so tests never reach Slack. */
  alert?: (text: string) => Promise<unknown>;
}

export interface RunResult {
  accepted: number;
  failed: number;
  skipped: number;
  uncertain: number;
  paused: number;
  completed: number;
  /** More work is waiting: the caller starts a fresh run. */
  remaining: boolean;
}

type Item = { r: WhatsAppRecipient; send: WhatsAppSend; campaign: WhatsAppCampaign | null; attempts: number; /** When this run claimed the message (the order in which simultaneous sends of one message are decided). */ claimedAt: Date; /** Set just before the provider is asked: from then on an error means "we cannot know if it went". */ called?: boolean };

let turn = 0;

export async function runWhatsAppWorker(opts: RunOptions = {}): Promise<RunResult> {
  const adapter = opts.adapter ?? defaultAdapter();
  const started = Date.now();
  const budget = opts.budgetMs ?? 45_000;
  const maxInFlight = opts.maxInFlight ?? MAX_IN_FLIGHT;
  const paceMs = opts.paceMs ?? PACE_MS;
  const res: RunResult = { accepted: 0, failed: 0, skipped: 0, uncertain: 0, paused: 0, completed: 0, remaining: false };
  const touched = new Set<string>();
  const providers = new Map<string, WhatsAppProvider>();
  const lastOkMarked = new Set<string>();

  await recoverStuck();
  await startDue();
  // A running send with nothing left waiting (e.g. resumed after its last message was settled) completes even if no message of it is sent now.
  for (const s of await prisma.whatsAppSend.findMany({ where: { status: 'SENDING', ...(opts.sendId ? { id: opts.sendId } : {}) }, select: { id: true }, take: 200 })) touched.add(s.id);

  const providerFor = async (orgId: string) => {
    let p = providers.get(orgId);
    if (!p) providers.set(orgId, (p = await getProviderRow(orgId)));
    return p;
  };

  while (Date.now() - started < budget - RESERVE_MS) {
    const batch = await nextBatch(opts.sendId, maxInFlight);
    if (!batch.length) break;
    const t0 = Date.now();
    await Promise.all(
      batch.map(async (item) => {
        touched.add(item.send.id);
        try {
          const outcome = await handle(item, adapter, await providerFor(item.send.organizationId), lastOkMarked, opts.alert);
          res[outcome] += 1;
        } catch (err) {
          // Whatever went wrong inside, the row must not stay SENDING forever for a reason we can see: it becomes "Check needed".
          console.error('[whatsapp-send] unexpected error while handling a message', err instanceof Error ? err.message : err);
          if (!item.called) {
            // The provider was never asked (a database hiccup before the call): the message simply waits for the next run.
            await prisma.whatsAppRecipient.updateMany({ where: { id: item.r.id, status: 'SENDING' }, data: { status: 'QUEUED', attempts: { decrement: 1 } } }).catch(() => undefined);
          } else {
            await prisma.whatsAppRecipient
              .updateMany({ where: { id: item.r.id, status: 'SENDING' }, data: { status: 'UNCERTAIN', reasonCode: 'UNCERTAIN', reason: 'Sending was interrupted by an error; it may or may not have gone out. Look in the AiSensy report before sending it again.' } })
              .catch(() => undefined);
            res.uncertain += 1;
          }
        }
      }),
    );
    const wait = paceMs - (Date.now() - t0);
    if (wait > 0) await sleep(wait);
  }

  for (const id of touched) if (await finishIfDone(id)) res.completed += 1;
  res.paused = await prisma.whatsAppSend.count({ where: { id: { in: [...touched] }, status: 'PAUSED' } });
  res.remaining = await hasWhatsAppWork(opts.sendId);
  return res;
}

/** Messages left SENDING for 10 minutes (a crash, a restart, a take-over) may have gone out: "Check needed", never re-sent by itself. */
async function recoverStuck(): Promise<void> {
  await prisma.whatsAppRecipient.updateMany({
    where: { status: 'SENDING', claimedAt: { lt: new Date(Date.now() - STUCK_MS) } },
    data: { status: 'UNCERTAIN', reasonCode: 'UNCERTAIN', reason: 'Sending was interrupted; it may or may not have gone out. Look in the AiSensy report before sending it again.' },
  });
}

/** A scheduled send whose time has come starts. */
async function startDue(): Promise<void> {
  const now = new Date();
  await prisma.whatsAppSend.updateMany({ where: { status: 'SCHEDULED', scheduledAt: { lte: now } }, data: { status: 'SENDING', startedAt: now } });
}

/**
 * The next messages to send, claimed: sends take turns (rotating start), each gives a few, and a message that is waiting out a retry delay
 * is left alone until it is ready.
 */
async function nextBatch(onlySendId: string | undefined, limit: number): Promise<Item[]> {
  const sends = await prisma.whatsAppSend.findMany({ where: { status: 'SENDING', ...(onlySendId ? { id: onlySendId } : {}) }, orderBy: { id: 'asc' } });
  if (!sends.length) return [];
  const campaigns = new Map((await prisma.whatsAppCampaign.findMany({ where: { id: { in: [...new Set(sends.map((s) => s.campaignId).filter((x): x is string => !!x))] } } })).map((c) => [c.id, c]));
  const start = turn++ % sends.length;
  const order = [...sends.slice(start), ...sends.slice(0, start)];
  const perSend = Math.max(1, Math.ceil(limit / order.length));
  const out: Item[] = [];
  const now = Date.now();

  for (const send of order) {
    if (out.length >= limit) break;
    const want = Math.min(perSend, limit - out.length);
    const candidates = await prisma.whatsAppRecipient.findMany({ where: { sendId: send.id, status: 'QUEUED' }, orderBy: { rowNo: 'asc' }, take: want * 4 });
    for (const r of candidates) {
      if (out.length >= limit || out.filter((i) => i.send.id === send.id).length >= want) break;
      if (!isReady(r.attempts, r.claimedAt, now)) continue;
      const claimedAt = new Date();
      const claimed = await prisma.whatsAppRecipient.updateMany({
        where: { id: r.id, status: 'QUEUED', send: { status: 'SENDING' } },
        data: { status: 'SENDING', claimedAt, attempts: { increment: 1 } },
      });
      if (claimed.count !== 1) continue; // another run took it
      // Which campaign this row used (a mixed sheet has one per row).
      const campaign = campaigns.get(r.campaignId) ?? (await prisma.whatsAppCampaign.findUnique({ where: { id: r.campaignId } }));
      if (campaign) campaigns.set(campaign.id, campaign);
      out.push({ r, send, campaign, attempts: r.attempts + 1, claimedAt });
    }
  }
  return out;
}

type Counted = 'accepted' | 'failed' | 'skipped' | 'uncertain' | 'paused';

async function handle(item: Item, adapter: ProviderAdapter, provider: WhatsAppProvider, lastOkMarked: Set<string>, alert?: RunOptions['alert']): Promise<Counted> {
  const { r, send, campaign } = item;
  const set = (data: Parameters<typeof prisma.whatsAppRecipient.updateMany>[0]['data']) => retry(() => prisma.whatsAppRecipient.updateMany({ where: { id: r.id, status: 'SENDING' }, data }));
  const skip = async (code: string, reason: string): Promise<Counted> => {
    await set({ status: 'SKIPPED', reasonCode: code, reason, sendKey: null });
    return 'skipped';
  };
  const holdBack = async (kind: string, banner: string): Promise<Counted> => {
    // The provider never had this message: it goes back to waiting, and the whole send pauses.
    await set({ status: 'QUEUED', attempts: { decrement: 1 } });
    await pauseSend(send, kind, banner, alert);
    return 'paused';
  };

  if (!campaign) return holdBack('CAMPAIGN', 'The campaign of this send no longer exists.');

  // The send may have been paused or cancelled after this message was claimed (up to five are in flight): check again right before asking AiSensy.
  const live = await prisma.whatsAppSend.findUnique({ where: { id: send.id }, select: { status: true } });
  if (live?.status === 'CANCELLED') return skip('CANCELLED', 'The send was cancelled before this message went out.');
  if (live?.status !== 'SENDING') {
    await set({ status: 'QUEUED', attempts: { decrement: 1 } });
    return 'skipped';
  }

  // Gates, checked now and not only when the send was made.
  const lock = await sendLockReasonOf({ createdById: send.createdById });
  if (lock) return holdBack('ACCOUNT', lock);

  const phone = r.phoneE164;
  if (!phone || !r.params) return skip('BAD_PHONE', 'This row has no valid number or message.');
  const opted = await prisma.whatsAppOptOut.findUnique({ where: { organizationId_phoneE164: { organizationId: send.organizationId, phoneE164: phone } }, select: { id: true } });
  if (opted) return skip('OPTED_OUT', 'This number opted out before the message was sent.');

  if (!send.isTest && !r.sendAgain && r.textHash) {
    const same = await prisma.whatsAppRecipient.findFirst({
      // Another send that is sending the same message at this very moment counts only if it claimed the message first (earlier claim time, then
      // smaller id), so of two simultaneous sends exactly one goes and the other skips; neither both-send nor both-skip can happen.
      where: {
        organizationId: send.organizationId,
        phoneE164: phone,
        textHash: r.textHash,
        send: { isTest: false, id: { not: send.id } },
        OR: [{ status: { in: WENT.filter((s) => s !== 'SENDING') } }, { status: 'SENDING', OR: [{ claimedAt: { lt: item.claimedAt } }, { claimedAt: item.claimedAt, id: { lt: r.id } }] }],
      },
      select: { send: { select: { name: true } }, acceptedAt: true },
      orderBy: { createdAt: 'desc' },
    });
    if (same) return skip('RECENT', `This exact message already went in "${same.send.name}" while this send was waiting (found just before sending).`);
  }

  const creds: Credentials | null = adapter.requiresKey ? resolveCredentials(campaign, provider) : { apiKey: 'mock-key', endpoint: 'mock://local', source: 'setup' };
  if (!creds) return holdBack('KEY', 'No AiSensy key is saved. Add it in WhatsApp Setup, then resume.');

  const params = Array.isArray(r.params) ? (r.params as unknown[]).map((p) => String(p ?? '')) : [];
  item.called = true;
  const outcome: Outcome = await adapter.send({
    endpoint: creds.endpoint,
    apiKey: creds.apiKey,
    campaignName: campaign.providerCampaignName,
    destination: phone,
    userName: campaign.userName || provider.defaultUserName || DEFAULT_USER_NAME,
    templateParams: params,
    source: campaign.source || provider.defaultSource || null,
    tags: campaign.tagSend ? [send.name] : undefined,
  });

  switch (outcome.kind) {
    case 'OK': {
      const rate = ratesFrom(provider.ratesInr)[campaign.category as 'MARKETING' | 'UTILITY' | 'AUTHENTICATION'] ?? 0;
      await set({ status: 'ACCEPTED', providerMessageId: outcome.messageId, acceptedAt: new Date(), rateInr: rate, reasonCode: null, reason: null });
      if (!lastOkMarked.has(provider.organizationId)) {
        lastOkMarked.add(provider.organizationId);
        await prisma.whatsAppProvider.update({ where: { organizationId: provider.organizationId }, data: { lastOkAt: new Date(), lastError: null } }).catch(() => undefined);
      }
      return 'accepted';
    }
    case 'BAD_ROW':
      // The person's own data was refused: trying again cannot help (reason code REFUSED is not retryable).
      await set({ status: 'FAILED', failedAt: new Date(), reasonCode: 'REFUSED', reason: outcome.message });
      return 'failed';
    case 'FAILED':
      await set({ status: 'FAILED', failedAt: new Date(), reasonCode: 'PROVIDER', reason: outcome.message });
      return 'failed';
    case 'OPTED_OUT':
      await set({ status: 'SKIPPED', reasonCode: 'OPTED_OUT', reason: outcome.message, sendKey: null });
      await prisma.whatsAppOptOut
        .upsert({ where: { organizationId_phoneE164: { organizationId: send.organizationId, phoneE164: phone } }, update: {}, create: { organizationId: send.organizationId, phoneE164: phone, reason: 'PROVIDER', detail: `AiSensy refused a message in "${send.name}"` } })
        .catch(() => undefined);
      return 'skipped';
    case 'RETRY':
      if (item.attempts >= MAX_ATTEMPTS) {
        await set({ status: 'FAILED', failedAt: new Date(), reasonCode: 'PROVIDER', reason: `${outcome.message} (tried ${MAX_ATTEMPTS} times)` });
        return 'failed';
      }
      await set({ status: 'QUEUED' }); // claimedAt (now) is the start of its waiting time
      return 'skipped';
    case 'UNCERTAIN':
      await set({ status: 'UNCERTAIN', reasonCode: 'UNCERTAIN', reason: `${outcome.message}. It may or may not have been queued: look in the AiSensy report before sending it again.` });
      return 'uncertain';
    case 'PAUSE_KEY':
    case 'PAUSE_ACCOUNT':
      await prisma.whatsAppProvider.update({ where: { organizationId: provider.organizationId }, data: { lastError: redact(outcome.message, creds.apiKey).slice(0, 300) } }).catch(() => undefined);
      return holdBack(outcome.kind === 'PAUSE_KEY' ? 'KEY' : 'ACCOUNT', outcome.message);
    case 'PAUSE_WALLET':
      return holdBack('WALLET', outcome.message);
    case 'PAUSE_CAMPAIGN':
      return holdBack('CAMPAIGN', outcome.message);
  }
}

/** Pauses a running send with the reason shown as a banner, tells the owner privately, and records it. Only the run that really pauses does so. */
export async function pauseSend(send: Pick<WhatsAppSend, 'id' | 'name' | 'organizationId' | 'isTest'>, kind: string, banner: string, alert: RunOptions['alert'] = (t) => postAlertDm(t)): Promise<void> {
  const changed = await prisma.whatsAppSend.updateMany({ where: { id: send.id, status: 'SENDING' }, data: { status: 'PAUSED', banner: banner.slice(0, 500), bannerKind: kind } });
  if (!changed.count) return;
  await audit({ organizationId: send.organizationId }, 'WHATSAPP_SEND_PAUSED', { targetType: 'WhatsAppSend', targetId: send.id, metadata: { kind, banner, name: send.name } }).catch(() => undefined);
  if (!send.isTest) await Promise.resolve(alert(`:warning: WhatsApp send "${send.name}" is paused: ${banner}`)).catch(() => undefined);
}

/** When nothing is waiting or in flight, the send is complete. */
export async function finishIfDone(sendId: string): Promise<boolean> {
  const left = await prisma.whatsAppRecipient.count({ where: { sendId, status: { in: ['QUEUED', 'SENDING'] } } });
  if (left) return false;
  const done = await prisma.whatsAppSend.updateMany({ where: { id: sendId, status: 'SENDING' }, data: { status: 'COMPLETED', completedAt: new Date(), banner: null, bannerKind: null } });
  return done.count > 0;
}

/** Is there anything for a worker to do (a running send, or a scheduled one that is due)? Cheap: used by the backstop. */
export async function hasWhatsAppWork(sendId?: string): Promise<boolean> {
  const n = await prisma.whatsAppSend.count({ where: { ...(sendId ? { id: sendId } : {}), OR: [{ status: 'SENDING' }, { status: 'SCHEDULED', scheduledAt: { lte: new Date() } }] } });
  return n > 0;
}

async function retry<T>(fn: () => Promise<T>): Promise<T> {
  let last: unknown;
  for (let i = 0; i < 3; i++) {
    try {
      return await fn();
    } catch (err) {
      last = err;
      await sleep(150 * (i + 1));
    }
  }
  throw last;
}

/**
 * Starts a fresh worker run through the app's own cron address (the same call the schedule makes). `wait: true` returns once the request has
 * had time to reach the server, as the recruiter worker does.
 */
export function kickWhatsAppWorker(reason = 'kick', opts: { wait?: boolean } = {}): Promise<void> {
  const secret = process.env.CRON_SECRET;
  if (!secret) return Promise.resolve();
  const base = process.env.INTERNAL_APP_URL?.replace(/\/+$/, '') || appBaseUrl();
  const controller = new AbortController();
  const call = fetch(`${base}/api/cron/whatsapp-send?reason=${encodeURIComponent(reason)}`, { headers: { Authorization: `Bearer ${secret}` }, signal: controller.signal }).then(() => undefined, () => undefined);
  const hangUp = new Promise<void>((resolve) => setTimeout(() => { controller.abort(); resolve(); }, opts.wait ? 4_000 : 2_500));
  const done = Promise.race([call, hangUp]);
  if (opts.wait) return done;
  try {
    waitUntil(done);
  } catch {
    /* not on Vercel: it runs on its own */
  }
  return Promise.resolve();
}

const nudged = new Map<string, number>();

/**
 * Called when someone looks at a running send: if no message of it moved in the last two minutes (nobody is working on it), start a run.
 * At most once a minute per send. Never throws.
 */
export async function nudgeWhatsAppSend(sendId: string): Promise<void> {
  try {
    const now = Date.now();
    if ((nudged.get(sendId) ?? 0) > now - 60_000) return;
    nudged.set(sendId, now);
    if (nudged.size > 500) nudged.clear();
    const since = new Date(now - 120_000);
    const moving = await prisma.whatsAppRecipient.count({ where: { sendId, OR: [{ acceptedAt: { gte: since } }, { claimedAt: { gte: since } }, { failedAt: { gte: since } }] } });
    if (!moving && (await hasWhatsAppWork(sendId))) await kickWhatsAppWorker('look');
  } catch {
    /* looking at a page must never fail because of this */
  }
}

/** The backstop the every-minute recruiter-send job calls: if WhatsApp has work, start a run. Never throws, costs one count when idle. */
export async function kickWhatsAppIfWork(): Promise<void> {
  try {
    if (await hasWhatsAppWork()) await kickWhatsAppWorker('backstop');
  } catch {
    /* a failure here must never touch the recruiter send */
  }
}

