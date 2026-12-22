import { z } from 'zod';
import { Prisma } from '@prisma/client';
import { prisma } from '@/lib/db/client';
import { audit } from '@/lib/audit/log';
import type { AppSession } from '@/lib/auth/session';
import { toCsv, istDateTime } from '@/lib/export/csvCore';
import { sendScope } from '@/lib/whatsapp/access';
import { listCampaigns, getCampaignRow, markTested, toView } from '@/lib/whatsapp/campaigns';
import { campaignProblems, type Category } from '@/lib/whatsapp/campaign';
import { decideRows, prepareRows, summarise, type CheckCampaign, type CheckedRow } from '@/lib/whatsapp/check';
import { estimateCost, ratesFrom } from '@/lib/whatsapp/cost';
import { loadKnowledge } from '@/lib/whatsapp/knowledge';
import { nameKey, tidyName, testSendName, validateSendName } from '@/lib/whatsapp/names';
import { cleanPhone, formatPhone } from '@/lib/whatsapp/phone';
import { getProviderRow, rememberTestNumber, resolveCredentials, summarise as providerSummaryOf } from '@/lib/whatsapp/providerConfig';
import { exampleRow } from '@/lib/whatsapp/values';
import { kickWhatsAppWorker, runWhatsAppWorker, type RunOptions } from '@/lib/whatsapp/worker';
import { RETRYABLE_REASONS, statusLabel } from '@/lib/whatsapp/ui';
import { WhatsAppError } from '@/lib/whatsapp/errors';

/**
 * The business side of a send: check a pasted sheet, create a named send, send a test, and every action on a send afterwards
 * (docs/whatsapp-sender/DESIGN.md, 7.2.2, 7.2.3 and 7.4). The send itself is done by lib/whatsapp/worker.ts.
 */

export class SendError extends WhatsAppError {}

/** The largest paste one send takes. */
export const MAX_ROWS = 5000;

const rowSchema = z.record(z.string().max(2000), z.union([z.string().max(2000), z.number(), z.null()]).transform((v) => (v === null ? '' : String(v))));

export const checkInputSchema = z.object({
  campaignId: z.string().min(1),
  rows: z.array(rowSchema).min(1, 'Paste at least one row').max(MAX_ROWS, `One send takes at most ${MAX_ROWS} rows`),
  /** Row numbers (1-based) the person chose to send again although the exact message already went. */
  sendAgain: z.array(z.number().int().positive()).default([]),
});

export const createInputSchema = checkInputSchema.extend({
  name: z.string().max(200),
  note: z.string().trim().max(500).nullish(),
  listLabel: z.string().trim().max(120).nullish(),
  fileName: z.string().trim().max(200).nullish(),
  columns: z.array(z.string().max(100)).max(100).default([]),
  /** ISO time; absent or in the past = start now. */
  scheduledAt: z.string().datetime().nullish(),
});

// ---- the check ------------------------------------------------------------------------------------------------------------------------

/** What the page needs of one checked row. */
export interface CheckedRowDTO {
  rowNo: number;
  state: 'ok' | 'warn' | 'bad';
  willSend: boolean;
  code: string | null;
  message: string;
  notes: string[];
  personName: string;
  campaign: { id: string; name: string } | null;
  phoneShown: string;
  e164: string | null;
  text: string | null;
  values: Array<{ n: number; label: string; value: string; empty: boolean; fromSheet: boolean }>;
  row: Record<string, string>;
}

const toDTO = (r: CheckedRow): CheckedRowDTO => ({
  rowNo: r.rowNo,
  state: r.state,
  willSend: r.willSend,
  code: r.code,
  message: r.message,
  notes: r.notes,
  personName: r.personName,
  campaign: r.campaign ? { id: r.campaign.id, name: r.campaign.name } : null,
  phoneShown: r.phone?.ok ? formatPhone(r.phone.e164) : String(Object.entries(r.row).find(([k]) => /^(phone|mobile|whatsapp|number)/i.test(k))?.[1] ?? ''),
  e164: r.phone?.ok ? r.phone.e164 : null,
  text: r.renderedText,
  values: r.built?.values.map((v) => ({ n: v.n, label: v.label, value: v.value, empty: v.empty, fromSheet: v.fromSheet })) ?? [],
  row: r.row,
});

async function loadCheckCampaigns(organizationId: string) {
  const views = await listCampaigns(organizationId);
  const campaigns: CheckCampaign[] = views.map((v) => ({ id: v.id, name: v.name, sheetName: v.sheetName, bodyText: v.bodyText, header: v.header, footer: v.footer, params: v.params, repeatDays: v.repeatDays, status: v.status }));
  return { views, campaigns };
}

/** Runs the whole check for a paste: phone cleaning, filled messages, duplicates, opt-outs, exact repeats, and the cost. Writes nothing. */
export async function checkSheet(session: AppSession, input: z.infer<typeof checkInputSchema>) {
  const { views, campaigns } = await loadCheckCampaigns(session.organizationId);
  const provider = await getProviderRow(session.organizationId);
  const prepared = prepareRows({ rows: input.rows, campaigns, chosen: input.campaignId, defaultCode: '91' });
  const knowledge = await loadKnowledge(session.organizationId, prepared, { sendAgain: new Set(input.sendAgain) });
  const rows = decideRows(prepared, knowledge);
  const sum = summarise(rows);
  const rates = ratesFrom(provider.ratesInr);
  const counts: Partial<Record<Category, number>> = {};
  for (const b of sum.byCampaign) {
    const cat = views.find((v) => v.id === b.campaign.id)!.category;
    counts[cat] = (counts[cat] ?? 0) + b.count;
  }
  return {
    rows: rows.map(toDTO),
    summary: { total: sum.total, willSend: sum.willSend, skipped: sum.skipped, attention: sum.attention, byCampaign: sum.byCampaign.map((b) => ({ id: b.campaign.id, name: b.campaign.name, count: b.count })) },
    cost: estimateCost(counts, rates, Number(provider.gstPercent)),
    notTested: sum.byCampaign.filter((b) => views.find((v) => v.id === b.campaign.id)!.status === 'DRAFT').map((b) => b.campaign.name),
    columnsUsed: [...new Set(views.flatMap((v) => (input.campaignId === 'mixed' || v.id === input.campaignId ? v.params.map((p) => p.col) : [])))],
  };
}

/** The name field's live answer: free, too short, or already used (and by whom, when). */
export async function checkName(session: AppSession, name: string): Promise<{ ok: boolean; message: string }> {
  const v = validateSendName(name);
  if (!v.ok) return { ok: false, message: v.error };
  const dup = await prisma.whatsAppSend.findFirst({ where: { organizationId: session.organizationId, nameKey: v.key }, select: { createdAt: true, createdById: true } });
  if (!dup) return { ok: true, message: 'Name is free.' };
  const by = await prisma.user.findUnique({ where: { id: dup.createdById }, select: { name: true } });
  const when = new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'short', timeZone: 'Asia/Kolkata' }).format(dup.createdAt);
  return { ok: false, message: `Already used on ${when}${by ? ` by ${by.name}` : ''}. Pick another name, or add ", batch B".` };
}

// ---- creating a send ------------------------------------------------------------------------------------------------------------------

const toCreateRecipient = (sendId: string, organizationId: string, r: CheckedRow, versions: Map<string, number>, again: Set<number>): Prisma.WhatsAppRecipientCreateManyInput => ({
  sendId,
  organizationId,
  rowNo: r.rowNo,
  campaignId: r.campaign?.id ?? '',
  campaignVersion: r.campaign ? versions.get(r.campaign.id) ?? 1 : 0,
  phoneRaw: Object.entries(r.row).find(([k]) => /^(phone|mobile|whatsapp|number)/i.test(k))?.[1] || null,
  phoneE164: r.phone?.ok ? r.phone.e164 : null,
  name: r.personName || null,
  data: r.row as Prisma.InputJsonValue,
  params: r.built && !r.built.missing.length ? (r.built.params as Prisma.InputJsonValue) : Prisma.JsonNull,
  renderedText: r.renderedText,
  textHash: r.hash,
  status: r.willSend ? 'QUEUED' : 'SKIPPED',
  reasonCode: r.willSend ? null : r.code,
  reason: r.willSend ? null : r.message,
  sendKey: r.willSend ? r.sendKey : null,
  sendAgain: again.has(r.rowNo),
});

/** Refuses to start a live send when no key exists anywhere (the mock needs none). */
async function assertCanSend(organizationId: string, campaignRows: Array<{ keyMode: string; apiKeyEnc: string | null; endpoint: string | null }>) {
  const provider = await getProviderRow(organizationId);
  if (providerSummaryOf(provider).mode === 'mock') return;
  if (!campaignRows.every((c) => resolveCredentials(c, provider))) throw new SendError('No AiSensy key is saved yet. A Super Admin adds it in WhatsApp Setup first.');
}

export async function createSend(session: AppSession, rawInput: unknown) {
  const input = createInputSchema.parse(rawInput);
  const name = validateSendName(input.name);
  if (!name.ok) throw new SendError(name.error);
  const taken = await checkName(session, name.name);
  if (!taken.ok) throw new SendError(taken.message, 409);

  const { views, campaigns } = await loadCheckCampaigns(session.organizationId);
  if (input.campaignId !== 'mixed' && !campaigns.some((c) => c.id === input.campaignId)) throw new SendError('That campaign is not available. Pick another.');
  const provider = await getProviderRow(session.organizationId);
  const prepared = prepareRows({ rows: input.rows, campaigns, chosen: input.campaignId });
  const again = new Set(input.sendAgain);
  const checked = decideRows(prepared, await loadKnowledge(session.organizationId, prepared, { sendAgain: again }));
  const sendable = checked.filter((r) => r.willSend);
  if (!sendable.length) throw new SendError('Nothing to send: every row needs attention. Fix the rows and check again.');

  // A campaign that has never had a test accepted can only send tests.
  const draft = [...new Set(sendable.map((r) => r.campaign!.id))].map((id) => views.find((v) => v.id === id)!).filter((v) => v.status === 'DRAFT');
  if (draft.length) throw new SendError(`"${draft[0]!.name}" is Not tested yet. Open the campaign and send a test message first; one accepted test unlocks it.`);
  const problems = [...new Set(sendable.map((r) => r.campaign!.id))].flatMap((id) => campaignProblems(views.find((v) => v.id === id)!));
  if (problems.length) throw new SendError(`A campaign is not complete: ${problems[0]}`);
  const rowsOfCampaigns = await Promise.all([...new Set(sendable.map((r) => r.campaign!.id))].map((id) => getCampaignRow(session.organizationId, id)));
  await assertCanSend(session.organizationId, rowsOfCampaigns.filter((x): x is NonNullable<typeof x> => !!x));

  const rates = ratesFrom(provider.ratesInr);
  const counts: Partial<Record<Category, number>> = {};
  for (const r of sendable) {
    const cat = views.find((v) => v.id === r.campaign!.id)!.category;
    counts[cat] = (counts[cat] ?? 0) + 1;
  }
  const cost = estimateCost(counts, rates, Number(provider.gstPercent));
  const versions = new Map(views.map((v) => [v.id, v.version]));
  const when = input.scheduledAt ? new Date(input.scheduledAt) : null;
  const later = !!when && when.getTime() > Date.now() + 30_000;
  const now = new Date();

  let send;
  try {
    send = await prisma.$transaction(
      async (tx) => {
        const s = await tx.whatsAppSend.create({
          data: {
            organizationId: session.organizationId,
            workspaceId: session.workspaceId!,
            createdById: session.userId,
            name: name.name,
            nameKey: name.key,
            note: input.note || null,
            listLabel: input.listLabel || null,
            fileName: input.fileName || null,
            campaignId: input.campaignId === 'mixed' ? null : input.campaignId,
            isTest: false,
            status: later ? 'SCHEDULED' : 'SENDING',
            scheduledAt: later ? when : null,
            startedAt: later ? null : now,
            columns: input.columns,
            total: checked.length,
            readyCount: sendable.length,
            skippedCount: checked.length - sendable.length,
            estimatedCostInr: cost.total,
          },
        });
        for (let i = 0; i < checked.length; i += 500) {
          await tx.whatsAppRecipient.createMany({ data: checked.slice(i, i + 500).map((r) => toCreateRecipient(s.id, session.organizationId, r, versions, again)) });
        }
        return s;
      },
      { timeout: 60_000, maxWait: 15_000 },
    );
  } catch (err) {
    if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === 'P2002') throw new SendError('Someone just used that name. Pick another.', 409);
    throw err;
  }

  await audit(session, later ? 'WHATSAPP_SEND_SCHEDULED' : 'WHATSAPP_SEND_STARTED', {
    targetType: 'WhatsAppSend',
    targetId: send.id,
    metadata: { name: send.name, campaign: input.campaignId, total: checked.length, willSend: sendable.length, skipped: checked.length - sendable.length, estimatedCostInr: cost.total },
  });
  if (!later) await kickWhatsAppWorker('new-send');
  return { id: send.id, name: send.name, status: send.status, willSend: sendable.length, skipped: checked.length - sendable.length };
}

// ---- a test message -------------------------------------------------------------------------------------------------------------------

export const testInputSchema = z.object({
  campaignId: z.string().min(1),
  phone: z.string().trim().min(1, 'Type the number to test with').max(40),
  /** A row from the sheet to use for the values; absent = the campaign's own examples. */
  row: rowSchema.optional(),
});

export interface TestResult {
  ok: boolean;
  status: string;
  message: string;
  sendId: string | null;
  to: string | null;
}

/**
 * One real message to a number the person types (DESIGN 7.4): a send of its own, marked Test, excluded from "sent recently". It respects the
 * opt-out list. If AiSensy accepts it, the campaign is proven and becomes READY.
 */
export async function sendTestMessage(session: AppSession, rawInput: unknown, run: Pick<RunOptions, 'adapter' | 'alert' | 'paceMs'> = {}): Promise<TestResult> {
  const input = testInputSchema.parse(rawInput);
  const row = await getCampaignRow(session.organizationId, input.campaignId);
  if (!row) throw new SendError('Campaign not found', 404);
  const view = toView(row);
  if (view.status === 'ARCHIVED') throw new SendError('This campaign is archived.');
  const problems = campaignProblems(view);
  if (problems.length) throw new SendError(`Finish the campaign first: ${problems[0]}`);
  const provider = await getProviderRow(session.organizationId);
  await assertCanSend(session.organizationId, [row]);

  const phone = cleanPhone(input.phone);
  if (!phone.ok) throw new SendError(phone.error);
  const opted = await prisma.whatsAppOptOut.findUnique({ where: { organizationId_phoneE164: { organizationId: session.organizationId, phoneE164: phone.e164 } }, select: { id: true } });
  if (opted) throw new SendError(`${formatPhone(phone.e164)} has opted out of WhatsApp messages, so it was not messaged. Use another number.`);

  const values = { ...exampleRow(view.params, view.sheetName), ...(input.row ?? {}), Phone: phone.e164, Template: view.sheetName ?? view.name };
  const check: CheckCampaign = { id: view.id, name: view.name, sheetName: view.sheetName, bodyText: view.bodyText, header: view.header, footer: view.footer, params: view.params, repeatDays: 0, status: view.status };
  const prepared = prepareRows({ rows: [values], campaigns: [check], chosen: view.id });
  const [checked] = decideRows(prepared, { optedOut: new Set(), sameMessage: new Map(), sameCampaign: new Map() });
  if (!checked!.willSend) throw new SendError(checked!.message);

  const created = await createTestSend(session, view.name, view.id, view.version, checked!);
  const result = await runWhatsAppWorker({ ...run, sendId: created.id, budgetMs: 25_000, maxInFlight: 1 });
  const rec = await prisma.whatsAppRecipient.findFirst({ where: { sendId: created.id }, select: { id: true, status: true, reason: true } });
  const sendNow = await prisma.whatsAppSend.findUnique({ where: { id: created.id }, select: { status: true, banner: true } });
  void result;

  await rememberTestNumber(session.organizationId, phone.e164);
  if (rec?.status === 'ACCEPTED') {
    await markTested(view.id);
    await audit(session, 'WHATSAPP_TEST_SENT', { targetType: 'WhatsAppSend', targetId: created.id, metadata: { campaign: view.name, to: phone.e164.slice(0, 3) + '…' + phone.e164.slice(-3) } });
    return { ok: true, status: 'ACCEPTED', message: `Handed to WhatsApp for ${formatPhone(phone.e164)}. It should arrive in a few seconds. ${row.status === 'DRAFT' ? 'The campaign is now Ready.' : ''}`.trim(), sendId: created.id, to: phone.e164 };
  }
  // A test that did not go leaves nothing waiting behind: it is closed.
  if (sendNow?.status !== 'COMPLETED') {
    await prisma.whatsAppRecipient.updateMany({ where: { sendId: created.id, status: { in: ['QUEUED'] } }, data: { status: 'SKIPPED', reasonCode: 'CANCELLED', reason: 'The test did not go out.', sendKey: null } });
    await prisma.whatsAppSend.updateMany({ where: { id: created.id, status: { in: ['PAUSED', 'SENDING'] } }, data: { status: 'CANCELLED', completedAt: new Date() } });
  }
  const why = rec?.reason || sendNow?.banner || 'The test could not be sent.';
  return { ok: false, status: rec?.status ?? 'FAILED', message: why, sendId: created.id, to: phone.e164 };
}

async function createTestSend(session: AppSession, campaignName: string, campaignId: string, version: number, r: CheckedRow) {
  for (let attempt = 0; attempt < 4; attempt++) {
    const name = attempt === 0 ? testSendName(campaignName) : `${testSendName(campaignName)} (${attempt + 1})`;
    try {
      return await prisma.$transaction(async (tx) => {
        const s = await tx.whatsAppSend.create({
          data: { organizationId: session.organizationId, workspaceId: session.workspaceId!, createdById: session.userId, name, nameKey: nameKey(name), campaignId, isTest: true, status: 'SENDING', startedAt: new Date(), total: 1, readyCount: 1, skippedCount: 0, columns: Object.keys(r.row) },
        });
        await tx.whatsAppRecipient.createMany({ data: [toCreateRecipient(s.id, session.organizationId, r, new Map([[campaignId, version]]), new Set())] });
        return s;
      });
    } catch (err) {
      if (!(err instanceof Prisma.PrismaClientKnownRequestError && err.code === 'P2002')) throw err;
    }
  }
  throw new SendError('Could not name the test send. Try again in a moment.');
}

// ---- lists and one send ---------------------------------------------------------------------------------------------------------------

export interface SendCounts {
  QUEUED: number;
  SENDING: number;
  ACCEPTED: number;
  DELIVERED: number;
  READ: number;
  FAILED: number;
  SKIPPED: number;
  UNCERTAIN: number;
}
const emptyCounts = (): SendCounts => ({ QUEUED: 0, SENDING: 0, ACCEPTED: 0, DELIVERED: 0, READ: 0, FAILED: 0, SKIPPED: 0, UNCERTAIN: 0 });

async function countsFor(sendIds: string[]): Promise<Map<string, SendCounts>> {
  const map = new Map<string, SendCounts>(sendIds.map((id) => [id, emptyCounts()]));
  if (!sendIds.length) return map;
  const rows = await prisma.whatsAppRecipient.groupBy({ by: ['sendId', 'status'], where: { sendId: { in: sendIds } }, _count: { _all: true } });
  for (const r of rows) {
    const c = map.get(r.sendId);
    if (c && r.status in c) c[r.status as keyof SendCounts] = r._count._all;
  }
  return map;
}

export const listInputSchema = z.object({
  q: z.string().trim().max(100).optional(),
  campaignId: z.string().optional(),
  status: z.string().optional(),
  tests: z.enum(['show', 'hide', 'only']).default('show'),
  page: z.number().int().min(1).default(1),
  pageSize: z.number().int().min(1).max(100).default(25),
});

export async function listSends(session: AppSession, rawInput: unknown) {
  const input = listInputSchema.parse(rawInput);
  const where: Prisma.WhatsAppSendWhereInput = {
    ...sendScope(session),
    ...(input.campaignId ? { campaignId: input.campaignId } : {}),
    ...(input.status ? { status: input.status } : {}),
    ...(input.tests === 'hide' ? { isTest: false } : input.tests === 'only' ? { isTest: true } : {}),
    ...(input.q
      ? { OR: [{ name: { contains: input.q, mode: 'insensitive' } }, { note: { contains: input.q, mode: 'insensitive' } }, { fileName: { contains: input.q, mode: 'insensitive' } }, { listLabel: { contains: input.q, mode: 'insensitive' } }] }
      : {}),
  };
  const [total, rows] = await Promise.all([
    prisma.whatsAppSend.count({ where }),
    prisma.whatsAppSend.findMany({ where, orderBy: [{ createdAt: 'desc' }, { id: 'asc' }], skip: (input.page - 1) * input.pageSize, take: input.pageSize, include: { campaign: { select: { name: true, category: true } } } }),
  ]);
  const [counts, users] = await Promise.all([countsFor(rows.map((r) => r.id)), prisma.user.findMany({ where: { id: { in: [...new Set(rows.map((r) => r.createdById))] } }, select: { id: true, name: true } })]);
  const who = new Map(users.map((u) => [u.id, u.name]));
  return {
    total,
    page: input.page,
    pageSize: input.pageSize,
    pages: Math.max(1, Math.ceil(total / input.pageSize)),
    sends: rows.map((s) => ({
      id: s.id,
      name: s.name,
      note: s.note,
      listLabel: s.listLabel,
      fileName: s.fileName,
      isTest: s.isTest,
      status: s.status,
      banner: s.banner,
      campaign: s.campaign ? { id: s.campaignId!, name: s.campaign.name } : null,
      mixed: !s.campaignId,
      total: s.total,
      counts: counts.get(s.id)!,
      estimatedCostInr: s.estimatedCostInr ? Number(s.estimatedCostInr) : null,
      by: who.get(s.createdById) ?? null,
      createdAt: s.createdAt.toISOString(),
      scheduledAt: s.scheduledAt?.toISOString() ?? null,
    })),
  };
}

export async function loadSend(session: AppSession, id: string) {
  const send = await prisma.whatsAppSend.findUnique({ where: { id } });
  if (!send || send.organizationId !== session.organizationId) return null;
  const scope = sendScope(session);
  if (scope.workspaceId && send.workspaceId !== scope.workspaceId) return null;
  return send;
}

/** One send for the detail page (also its live poll): header facts, the funnel counts, why rows did not go, and the money. */
export async function sendDetail(session: AppSession, id: string) {
  const send = await loadSend(session, id);
  if (!send) return null;
  const [counts, reasons, ceiling, soFar, by, campaign] = await Promise.all([
    countsFor([id]),
    prisma.whatsAppRecipient.groupBy({ by: ['reasonCode'], where: { sendId: id, status: { in: ['FAILED', 'SKIPPED', 'UNCERTAIN'] } }, _count: { _all: true } }),
    prisma.whatsAppRecipient.aggregate({ where: { sendId: id, status: { in: ['ACCEPTED', 'DELIVERED', 'READ'] } }, _sum: { rateInr: true } }),
    prisma.whatsAppRecipient.aggregate({ where: { sendId: id, status: { in: ['DELIVERED', 'READ'] } }, _sum: { rateInr: true } }),
    prisma.user.findUnique({ where: { id: send.createdById }, select: { name: true } }),
    send.campaignId ? prisma.whatsAppCampaign.findUnique({ where: { id: send.campaignId }, select: { id: true, name: true, category: true } }) : null,
  ]);
  const provider = await getProviderRow(send.organizationId);
  const gst = 1 + Number(provider.gstPercent) / 100;
  return {
    id: send.id,
    name: send.name,
    note: send.note,
    listLabel: send.listLabel,
    fileName: send.fileName,
    isTest: send.isTest,
    status: send.status,
    banner: send.banner,
    bannerKind: send.bannerKind,
    campaign,
    mixed: !send.campaignId,
    total: send.total,
    counts: counts.get(id)!,
    reasons: Object.fromEntries(reasons.map((r) => [r.reasonCode ?? 'OTHER', r._count._all])),
    /** The column holds the text 'OFF' or 'ON'; the page needs a true yes/no ('OFF' is truthy, which made the Delivered tiles show 0 for an untracked send). */
    deliveryTracking: send.deliveryTracking === 'ON',
    by: by?.name ?? null,
    createdAt: send.createdAt.toISOString(),
    startedAt: send.startedAt?.toISOString() ?? null,
    completedAt: send.completedAt?.toISOString() ?? null,
    scheduledAt: send.scheduledAt?.toISOString() ?? null,
    cost: {
      estimateInr: send.estimatedCostInr ? Number(send.estimatedCostInr) : null,
      /** Handed over x rate: the most it can cost (nothing is charged for what is not delivered). */
      atMostInr: Number(ceiling._sum.rateInr ?? 0),
      deliveredInr: Number(soFar._sum.rateInr ?? 0),
      gstFactor: gst,
    },
  };
}

export const recipientsInputSchema = z.object({
  filter: z.enum(['all', 'waiting', 'handed', 'failed', 'skipped', 'check', 'attention']).default('all'),
  q: z.string().trim().max(60).optional(),
  page: z.number().int().min(1).default(1),
  pageSize: z.number().int().min(1).max(200).default(50),
});

const FILTER_STATUS: Record<string, string[] | undefined> = {
  waiting: ['QUEUED', 'SENDING'],
  handed: ['ACCEPTED', 'DELIVERED', 'READ'],
  failed: ['FAILED'],
  skipped: ['SKIPPED'],
  check: ['UNCERTAIN'],
  attention: ['FAILED', 'SKIPPED', 'UNCERTAIN'],
};

export async function listRecipients(session: AppSession, sendId: string, rawInput: unknown) {
  const send = await loadSend(session, sendId);
  if (!send) return null;
  const input = recipientsInputSchema.parse(rawInput);
  const status = FILTER_STATUS[input.filter];
  const q = input.q;
  const where: Prisma.WhatsAppRecipientWhereInput = {
    sendId,
    ...(status ? { status: { in: status } } : {}),
    ...(q ? { OR: [{ name: { contains: q, mode: 'insensitive' } }, { phoneE164: { contains: q.replace(/\D/g, '') || q } }, { phoneRaw: { contains: q } }] } : {}),
  };
  const [total, rows] = await Promise.all([
    prisma.whatsAppRecipient.count({ where }),
    prisma.whatsAppRecipient.findMany({ where, orderBy: { rowNo: 'asc' }, skip: (input.page - 1) * input.pageSize, take: input.pageSize }),
  ]);
  const camps = new Map((await prisma.whatsAppCampaign.findMany({ where: { id: { in: [...new Set(rows.map((r) => r.campaignId))] } }, select: { id: true, name: true } })).map((c) => [c.id, c.name]));
  return {
    total,
    page: input.page,
    pageSize: input.pageSize,
    pages: Math.max(1, Math.ceil(total / input.pageSize)),
    recipients: rows.map((r) => ({
      id: r.id,
      rowNo: r.rowNo,
      name: r.name,
      phone: r.phoneE164 ? formatPhone(r.phoneE164) : r.phoneRaw,
      campaign: camps.get(r.campaignId) ?? null,
      status: r.status,
      statusLabel: statusLabel(r.status),
      reasonCode: r.reasonCode,
      reason: r.reason,
      text: r.renderedText,
      acceptedAt: r.acceptedAt?.toISOString() ?? null,
      attempts: r.attempts,
      retryable: r.status === 'FAILED' && RETRYABLE_REASONS.includes(r.reasonCode ?? ''),
    })),
  };
}

// ---- actions on a send ----------------------------------------------------------------------------------------------------------------

async function mustLoad(session: AppSession, id: string) {
  const send = await loadSend(session, id);
  if (!send) throw new SendError('Send not found', 404);
  return send;
}

export async function pauseSendByPerson(session: AppSession, id: string) {
  const send = await mustLoad(session, id);
  const r = await prisma.whatsAppSend.updateMany({ where: { id, status: { in: ['SENDING', 'SCHEDULED'] } }, data: { status: 'PAUSED', banner: `Paused by ${session.name}`, bannerKind: 'PERSON' } });
  if (!r.count) throw new SendError(`This send is ${send.status.toLowerCase()}, so it cannot be paused.`, 409);
  await audit(session, 'WHATSAPP_SEND_PAUSED', { targetType: 'WhatsAppSend', targetId: id, metadata: { name: send.name, by: 'person' } });
}

export async function resumeSend(session: AppSession, id: string) {
  const send = await mustLoad(session, id);
  const r = await prisma.whatsAppSend.updateMany({ where: { id, status: 'PAUSED' }, data: { status: 'SENDING', banner: null, bannerKind: null, startedAt: send.startedAt ?? new Date() } });
  if (!r.count) throw new SendError(`This send is ${send.status.toLowerCase()}, so it cannot be resumed.`, 409);
  await audit(session, 'WHATSAPP_SEND_RESUMED', { targetType: 'WhatsAppSend', targetId: id, metadata: { name: send.name } });
  await kickWhatsAppWorker('resume');
}

/** Stops a send for good: nothing waiting is sent. What was already handed over stays as it is. */
export async function cancelSend(session: AppSession, id: string) {
  const send = await mustLoad(session, id);
  const r = await prisma.whatsAppSend.updateMany({ where: { id, status: { in: ['SENDING', 'SCHEDULED', 'PAUSED'] } }, data: { status: 'CANCELLED', completedAt: new Date(), banner: null, bannerKind: null } });
  if (!r.count) throw new SendError(`This send is ${send.status.toLowerCase()}, so it cannot be cancelled.`, 409);
  const skipped = await prisma.whatsAppRecipient.updateMany({ where: { sendId: id, status: 'QUEUED' }, data: { status: 'SKIPPED', reasonCode: 'CANCELLED', reason: 'The send was cancelled before this message went out.', sendKey: null } });
  await audit(session, 'WHATSAPP_SEND_CANCELLED', { targetType: 'WhatsAppSend', targetId: id, metadata: { name: send.name, notSent: skipped.count } });
}

/** Failed rows whose cause was AiSensy's own error go back to waiting. Wrong numbers and refused data are not retried. */
export async function retryFailed(session: AppSession, id: string) {
  const send = await mustLoad(session, id);
  if (send.status === 'CANCELLED') throw new SendError('This send was cancelled.', 409);
  const r = await prisma.whatsAppRecipient.updateMany({ where: { sendId: id, status: 'FAILED', reasonCode: { in: RETRYABLE_REASONS } }, data: { status: 'QUEUED', attempts: 0, claimedAt: null, failedAt: null, reasonCode: null, reason: null } });
  if (!r.count) throw new SendError('No failed message can be retried: the others failed because of their own data (see the reason on each row).', 409);
  await reopen(send.id, send.status);
  await audit(session, 'WHATSAPP_SEND_RETRY_FAILED', { targetType: 'WhatsAppSend', targetId: id, metadata: { name: send.name, rows: r.count } });
  await kickWhatsAppWorker('retry');
  return r.count;
}

/** "Check needed" rows: the person looked in the AiSensy report and chose to send again. This may send a second message. */
export async function sendAgainUncertain(session: AppSession, id: string, rowIds?: string[]) {
  const send = await mustLoad(session, id);
  if (send.status === 'CANCELLED') throw new SendError('This send was cancelled.', 409);
  const r = await prisma.whatsAppRecipient.updateMany({ where: { sendId: id, status: 'UNCERTAIN', ...(rowIds?.length ? { id: { in: rowIds } } : {}) }, data: { status: 'QUEUED', attempts: 0, claimedAt: null, reasonCode: null, reason: null } });
  if (!r.count) throw new SendError('Nothing to send again.', 409);
  await reopen(send.id, send.status);
  await audit(session, 'WHATSAPP_SEND_AGAIN_UNCERTAIN', { targetType: 'WhatsAppSend', targetId: id, metadata: { name: send.name, rows: r.count } });
  await kickWhatsAppWorker('send-again');
  return r.count;
}

async function reopen(sendId: string, status: string) {
  if (status === 'COMPLETED') await prisma.whatsAppSend.update({ where: { id: sendId }, data: { status: 'SENDING', completedAt: null } });
}

export async function renameSend(session: AppSession, id: string, newName: string) {
  const send = await mustLoad(session, id);
  const v = validateSendName(newName);
  if (!v.ok) throw new SendError(v.error);
  if (v.key !== send.nameKey) {
    const taken = await checkName(session, v.name);
    if (!taken.ok) throw new SendError(taken.message, 409);
  }
  try {
    await prisma.whatsAppSend.update({ where: { id }, data: { name: v.name, nameKey: v.key } });
  } catch (err) {
    if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === 'P2002') throw new SendError('Someone just used that name. Pick another.', 409);
    throw err;
  }
  await audit(session, 'WHATSAPP_SEND_RENAMED', { targetType: 'WhatsAppSend', targetId: id, metadata: { from: send.name, to: v.name } });
  return v.name;
}

// ---- export and look-up ---------------------------------------------------------------------------------------------------------------

const slug = (s: string) => tidyName(s).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 60) || 'whatsapp-send';

/** The send's results as one CSV file: one row per person, in words. */
export async function exportSend(session: AppSession, id: string): Promise<{ fileName: string; body: string } | null> {
  const send = await loadSend(session, id);
  if (!send) return null;
  const rows = await prisma.whatsAppRecipient.findMany({ where: { sendId: id }, orderBy: { rowNo: 'asc' }, take: 50_000 });
  const camps = new Map((await prisma.whatsAppCampaign.findMany({ where: { organizationId: send.organizationId }, select: { id: true, name: true } })).map((c) => [c.id, c.name]));
  const body = toCsv(
    ['Send', 'Row', 'Name', 'Phone', 'Campaign', 'Status', 'Reason', 'Handed to WhatsApp at', 'AiSensy message id', 'Rate (Rs, ex GST)', 'Message'],
    rows.map((r) => [send.name, r.rowNo, r.name, r.phoneE164 ?? r.phoneRaw, camps.get(r.campaignId) ?? '', statusLabel(r.status), r.reason ?? '', r.acceptedAt ? istDateTime(r.acceptedAt) : '', r.providerMessageId ?? '', r.rateInr ? Number(r.rateInr) : '', r.renderedText ?? '']),
  );
  const day = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(send.createdAt);
  return { fileName: `${slug(send.name)}-${day}.csv`, body };
}

/** Every WhatsApp message ever sent to one number, from which send, and what happened. */
export async function lookupPhone(session: AppSession, raw: string) {
  const phone = cleanPhone(raw);
  if (!phone.ok) throw new SendError(phone.error);
  const scope = sendScope(session);
  const rows = await prisma.whatsAppRecipient.findMany({
    where: { organizationId: session.organizationId, phoneE164: phone.e164, send: scope.workspaceId ? { workspaceId: scope.workspaceId } : {} },
    orderBy: { createdAt: 'desc' },
    take: 100,
    select: { id: true, status: true, reason: true, campaignId: true, acceptedAt: true, createdAt: true, send: { select: { id: true, name: true, isTest: true } } },
  });
  const camps = new Map((await prisma.whatsAppCampaign.findMany({ where: { id: { in: [...new Set(rows.map((r) => r.campaignId))] } }, select: { id: true, name: true } })).map((c) => [c.id, c.name]));
  const opted = await prisma.whatsAppOptOut.findUnique({ where: { organizationId_phoneE164: { organizationId: session.organizationId, phoneE164: phone.e164 } }, select: { reason: true, createdAt: true } });
  return {
    phone: formatPhone(phone.e164),
    optedOut: opted ? { reason: opted.reason, at: opted.createdAt.toISOString() } : null,
    messages: rows.map((r) => ({ sendId: r.send.id, sendName: r.send.name, isTest: r.send.isTest, campaign: camps.get(r.campaignId) ?? null, status: r.status, statusLabel: statusLabel(r.status), reason: r.reason, at: (r.acceptedAt ?? r.createdAt).toISOString() })),
  };
}

// ---- the opt-out list -----------------------------------------------------------------------------------------------------------------

export async function listOptOuts(organizationId: string) {
  const rows = await prisma.whatsAppOptOut.findMany({ where: { organizationId }, orderBy: { createdAt: 'desc' }, take: 500 });
  return rows.map((o) => ({ id: o.id, phone: formatPhone(o.phoneE164), reason: o.reason, detail: o.detail, at: o.createdAt.toISOString() }));
}

export async function addOptOut(session: AppSession, rawPhone: string, detail?: string) {
  const phone = cleanPhone(rawPhone);
  if (!phone.ok) throw new SendError(phone.error);
  await prisma.whatsAppOptOut.upsert({
    where: { organizationId_phoneE164: { organizationId: session.organizationId, phoneE164: phone.e164 } },
    update: {},
    create: { organizationId: session.organizationId, phoneE164: phone.e164, reason: 'MANUAL', detail: detail?.slice(0, 200) || null, addedById: session.userId },
  });
  await audit(session, 'WHATSAPP_OPTOUT_ADDED', { targetType: 'WhatsAppOptOut', targetId: phone.e164, metadata: { by: 'person' } });
}

export async function removeOptOut(session: AppSession, id: string) {
  const row = await prisma.whatsAppOptOut.findUnique({ where: { id } });
  if (!row || row.organizationId !== session.organizationId) throw new SendError('Not found', 404);
  await prisma.whatsAppOptOut.delete({ where: { id } });
  await audit(session, 'WHATSAPP_OPTOUT_REMOVED', { targetType: 'WhatsAppOptOut', targetId: row.phoneE164, metadata: { reason: row.reason } });
}
