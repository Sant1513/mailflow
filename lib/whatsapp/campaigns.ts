import type { Prisma, WhatsAppCampaign } from '@prisma/client';
import { prisma } from '@/lib/db/client';
import { audit } from '@/lib/audit/log';
import { encryptSecret } from '@/lib/crypto/secretBox';
import type { AppSession } from '@/lib/auth/session';
import {
  campaignInputSchema,
  campaignProblems,
  changeSummary,
  needsRetest,
  snapshotOf,
  syncParams,
  type CampaignInput,
  type CampaignStatus,
  type CampaignView,
} from '@/lib/whatsapp/campaign';
import { APPROVED_CAMPAIGNS } from '@/lib/whatsapp/seeds';
import { keyProblem } from '@/lib/whatsapp/providerConfig';
import { WhatsAppError } from '@/lib/whatsapp/errors';
import type { CampaignParam } from '@/lib/whatsapp/values';

/** Database side of the WhatsApp Campaigns (the saved setups). The pure rules are in lib/whatsapp/campaign.ts. */

export class CampaignError extends WhatsAppError {}

export function toView(row: WhatsAppCampaign): CampaignView {
  const parsed = campaignInputSchema.shape.params.safeParse(row.params);
  return {
    id: row.id,
    name: row.name,
    sheetName: row.sheetName,
    providerCampaignName: row.providerCampaignName,
    providerTemplate: row.providerTemplate,
    category: row.category as CampaignView['category'],
    keyMode: row.keyMode === 'OWN' ? 'OWN' : 'DEFAULT',
    apiKeyLast4: row.keyMode === 'OWN' ? row.apiKeyLast4 : null,
    endpoint: row.keyMode === 'OWN' ? row.endpoint : null,
    userName: row.userName,
    source: row.source,
    tagSend: row.tagSend,
    repeatDays: row.repeatDays,
    language: row.language,
    bodyText: row.bodyText,
    header: row.header,
    footer: row.footer,
    buttonText: row.buttonText,
    params: parsed.success ? (parsed.data as CampaignParam[]) : [],
    status: row.status as CampaignStatus,
    testedAt: row.testedAt?.toISOString() ?? null,
    version: row.version,
  };
}

/** The editable fields of a saved campaign, as the schema sees them (for the before/after comparison). */
function inputOf(row: WhatsAppCampaign): CampaignInput {
  const v = toView(row);
  return {
    name: v.name,
    sheetName: v.sheetName,
    providerCampaignName: v.providerCampaignName,
    providerTemplate: v.providerTemplate,
    category: v.category,
    keyMode: v.keyMode,
    endpoint: v.endpoint,
    userName: v.userName,
    source: v.source,
    tagSend: v.tagSend,
    repeatDays: v.repeatDays,
    language: v.language,
    bodyText: v.bodyText,
    header: v.header,
    footer: v.footer,
    buttonText: v.buttonText,
    params: v.params,
  };
}

export async function listCampaigns(organizationId: string, opts: { includeArchived?: boolean } = {}): Promise<CampaignView[]> {
  const rows = await prisma.whatsAppCampaign.findMany({
    where: { organizationId, ...(opts.includeArchived ? {} : { status: { not: 'ARCHIVED' } }) },
    orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
  });
  return rows.map(toView);
}

export async function getCampaignRow(organizationId: string, id: string): Promise<WhatsAppCampaign | null> {
  const row = await prisma.whatsAppCampaign.findUnique({ where: { id } });
  return row && row.organizationId === organizationId ? row : null;
}

/** Another active campaign already answers to this Template-column name: a mixed sheet could not tell them apart. */
async function assertSheetNameFree(organizationId: string, sheetName: string | null, exceptId: string | null): Promise<void> {
  if (!sheetName) return;
  const others = await prisma.whatsAppCampaign.findMany({ where: { organizationId, status: { not: 'ARCHIVED' }, ...(exceptId ? { id: { not: exceptId } } : {}) }, select: { name: true, sheetName: true } });
  const clash = others.find((o) => (o.sheetName ?? '').trim().toLowerCase() === sheetName.trim().toLowerCase());
  if (clash) throw new CampaignError(`"${clash.name}" already uses "${sheetName}" in the Template column. Use another name, or archive that campaign.`);
}

/**
 * Creates (id = null) or saves a campaign. Every save is a version. A new campaign is DRAFT (tests only until one message has been accepted);
 * changing the AiSensy name, the key, the address or the payload mapping of a READY one puts it back to DRAFT.
 */
export async function saveCampaign(session: AppSession, id: string | null, rawInput: unknown): Promise<CampaignView> {
  const input = campaignInputSchema.parse(rawInput);
  input.params = syncParams(input.bodyText, input.params);
  const before = id ? await getCampaignRow(session.organizationId, id) : null;
  if (id && !before) throw new CampaignError('Campaign not found');
  if (before?.status === 'ARCHIVED') throw new CampaignError('This campaign is archived. Restore it first.');
  await assertSheetNameFree(session.organizationId, input.sheetName, id);

  // The key: write-only. A new one is encrypted here and never returned. Back to the Setup key = the own key and address are dropped.
  let apiKeyEnc = before?.apiKeyEnc ?? null;
  let apiKeyLast4 = before?.apiKeyLast4 ?? null;
  let endpoint = input.endpoint;
  const keyReplaced = input.keyMode === 'OWN' && !!input.apiKey;
  if (input.keyMode === 'OWN') {
    if (input.apiKey) {
      const problem = keyProblem(input.apiKey);
      if (problem) throw new CampaignError(problem);
      apiKeyEnc = encryptSecret(input.apiKey);
      apiKeyLast4 = input.apiKey.slice(-4);
    } else if (!apiKeyEnc) throw new CampaignError('Paste the key for this campaign, or choose the key saved in Setup.');
  } else {
    apiKeyEnc = null;
    apiKeyLast4 = null;
    endpoint = null;
  }

  const data = {
    name: input.name,
    sheetName: input.sheetName,
    providerCampaignName: input.providerCampaignName,
    providerTemplate: input.providerTemplate,
    category: input.category,
    keyMode: input.keyMode,
    apiKeyEnc,
    apiKeyLast4,
    endpoint,
    userName: input.userName,
    source: input.source,
    tagSend: input.tagSend,
    repeatDays: input.repeatDays,
    language: input.language,
    bodyText: input.bodyText,
    header: input.header,
    footer: input.footer,
    buttonText: input.buttonText,
    params: input.params as unknown as Prisma.InputJsonValue,
  };

  const beforeInput = before ? inputOf(before) : null;
  const summary = changeSummary(beforeInput, input, keyReplaced);
  const retest = !!before && before.status === 'READY' && needsRetest(beforeInput!, { ...input, endpoint }, keyReplaced);
  const problems = campaignProblems(input);

  const saved = await prisma.$transaction(async (tx) => {
    const row = before
      ? await tx.whatsAppCampaign.update({
          where: { id: before.id },
          data: { ...data, version: before.version + 1, ...(retest || problems.length ? { status: 'DRAFT', testedAt: retest ? null : before.testedAt } : {}) },
        })
      : await tx.whatsAppCampaign.create({ data: { ...data, organizationId: session.organizationId, createdById: session.userId, status: 'DRAFT', version: 1 } });
    await tx.whatsAppCampaignVersion.create({ data: { campaignId: row.id, version: row.version, snapshot: snapshotOf(input) as Prisma.InputJsonValue, summary, savedById: session.userId } });
    return row;
  });

  await audit(session, before ? 'WHATSAPP_CAMPAIGN_SAVED' : 'WHATSAPP_CAMPAIGN_CREATED', {
    targetType: 'WhatsAppCampaign',
    targetId: saved.id,
    metadata: { name: saved.name, version: saved.version, summary, backToDraft: retest, keyReplaced },
  });
  return toView(saved);
}

/** One accepted message proves the AiSensy name, the key and the parameter count: the campaign may now send for real. */
/** How many sends each campaign has had (tests left out) and when the last one was made: the Campaigns list shows it. */
export async function campaignUsage(organizationId: string): Promise<Map<string, { sends: number; lastAt: string | null }>> {
  const rows = await prisma.whatsAppSend.groupBy({ by: ['campaignId'], where: { organizationId, isTest: false, campaignId: { not: null } }, _count: { _all: true }, _max: { createdAt: true } });
  return new Map(rows.map((r) => [r.campaignId!, { sends: r._count._all, lastAt: r._max.createdAt?.toISOString() ?? null }]));
}

export async function markTested(campaignId: string): Promise<void> {
  const row = await prisma.whatsAppCampaign.findUnique({ where: { id: campaignId } });
  if (!row || row.status !== 'DRAFT') return;
  if (campaignProblems(inputOf(row)).length) return;
  await prisma.whatsAppCampaign.updateMany({ where: { id: campaignId, status: 'DRAFT' }, data: { status: 'READY', testedAt: new Date() } });
}

export async function archiveCampaign(session: AppSession, id: string): Promise<void> {
  const row = await getCampaignRow(session.organizationId, id);
  if (!row) throw new CampaignError('Campaign not found');
  await prisma.whatsAppCampaign.update({ where: { id }, data: { status: 'ARCHIVED' } });
  await audit(session, 'WHATSAPP_CAMPAIGN_ARCHIVED', { targetType: 'WhatsAppCampaign', targetId: id, metadata: { name: row.name } });
}

/** An archived campaign comes back as READY when it had been tested before, else as DRAFT. */
export async function restoreCampaign(session: AppSession, id: string): Promise<void> {
  const row = await getCampaignRow(session.organizationId, id);
  if (!row) throw new CampaignError('Campaign not found');
  await assertSheetNameFree(session.organizationId, row.sheetName, id);
  await prisma.whatsAppCampaign.update({ where: { id }, data: { status: row.testedAt ? 'READY' : 'DRAFT' } });
  await audit(session, 'WHATSAPP_CAMPAIGN_RESTORED', { targetType: 'WhatsAppCampaign', targetId: id, metadata: { name: row.name } });
}

/** "Copy of X": a new DRAFT with the same words and mapping. The own key is never copied (the copy asks for one if it needs it). */
export async function copyCampaign(session: AppSession, id: string): Promise<CampaignView> {
  const row = await getCampaignRow(session.organizationId, id);
  if (!row) throw new CampaignError('Campaign not found');
  const input = inputOf(row);
  const name = `Copy of ${row.name}`.slice(0, 60);
  return saveCampaign(session, null, { ...input, name, sheetName: null, keyMode: 'DEFAULT', endpoint: null });
}

/** The history panel: every save, newest first. */
export async function campaignHistory(organizationId: string, id: string) {
  const row = await getCampaignRow(organizationId, id);
  if (!row) return null;
  const versions = await prisma.whatsAppCampaignVersion.findMany({ where: { campaignId: id }, orderBy: { version: 'desc' }, take: 50, select: { version: true, summary: true, createdAt: true, savedById: true } });
  const users = await prisma.user.findMany({ where: { id: { in: [...new Set(versions.map((v) => v.savedById).filter((x): x is string => !!x))] } }, select: { id: true, name: true } });
  const name = new Map(users.map((u) => [u.id, u.name]));
  return versions.map((v) => ({ version: v.version, summary: v.summary, at: v.createdAt.toISOString(), by: v.savedById ? name.get(v.savedById) ?? null : null }));
}

/** Adds the three approved campaigns to a company that has none yet (one click on an empty Campaigns page). */
export async function seedApprovedCampaigns(session: AppSession): Promise<CampaignView[]> {
  if (await prisma.whatsAppCampaign.count({ where: { organizationId: session.organizationId } })) throw new CampaignError('This company already has campaigns.');
  const out: CampaignView[] = [];
  for (const c of APPROVED_CAMPAIGNS) out.push(await saveCampaign(session, null, c));
  return out;
}
