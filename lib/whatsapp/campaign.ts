import { z } from 'zod';
import { blankParam, type CampaignParam } from '@/lib/whatsapp/values';
import { placeholderProblem, placeholdersOf } from '@/lib/whatsapp/render';

/**
 * A WhatsApp Campaign is the saved, reusable setup of one message (the owner's word; docs/whatsapp-sender/DESIGN.md, 7.2.1):
 * which AiSensy campaign it uses, which key, the approved words, and which sheet column fills each {{n}}.
 * Everything here is pure; the database side is lib/whatsapp/campaigns.ts.
 */

export const CATEGORIES = ['MARKETING', 'UTILITY', 'AUTHENTICATION'] as const;
export type Category = (typeof CATEGORIES)[number];
export const CATEGORY_LABEL: Record<Category, string> = { MARKETING: 'Marketing', UTILITY: 'Utility', AUTHENTICATION: 'Authentication' };

/** DRAFT = not tested yet (tests only), READY = one test went through, ARCHIVED = hidden from the pickers, kept for old sends. */
export type CampaignStatus = 'DRAFT' | 'READY' | 'ARCHIVED';

const paramSchema = z.object({
  n: z.number().int().min(1).max(20),
  col: z.string().trim().max(60),
  alias: z.string().trim().max(200).default(''),
  label: z.string().trim().max(40).default(''),
  fmt: z.enum(['asTyped', 'title', 'upper', 'url']).default('asTyped'),
  prefix: z.string().max(100).default(''),
  onEmpty: z.enum(['block', 'text']).default('block'),
  fallback: z.string().max(100).default(''),
  example: z.string().max(200).default(''),
});

const optionalText = (max: number) =>
  z
    .string()
    .trim()
    .max(max)
    .nullish()
    .transform((v) => (v ? v : null));

/** What the editor sends when it saves. The key is write-only: it is here only to be stored, and is never returned. */
export const campaignInputSchema = z.object({
  name: z.string().trim().min(2, 'Give the campaign a name').max(60),
  sheetName: optionalText(60),
  providerCampaignName: z.string().trim().min(1, 'Type the AiSensy campaign name exactly as it is in AiSensy').max(120),
  providerTemplate: optionalText(120),
  category: z.enum(CATEGORIES),
  keyMode: z.enum(['DEFAULT', 'OWN']).default('DEFAULT'),
  /** Only with keyMode OWN, and only when it is being set or replaced. */
  apiKey: z.string().trim().min(8).max(4000).optional(),
  /** Only with an own key; empty = the account's address. */
  endpoint: optionalText(300),
  userName: optionalText(60),
  source: optionalText(80),
  tagSend: z.boolean().default(false),
  repeatDays: z.number().int().min(0).max(90).default(0),
  language: z.string().trim().min(2).max(10).default('en'),
  // WhatsApp's own limits: body 1024, header and footer 60, button text 25.
  bodyText: z.string().min(1, 'Paste the approved text').max(1024),
  header: optionalText(60),
  footer: optionalText(60),
  buttonText: optionalText(25),
  params: z.array(paramSchema).max(20).default([]),
});
export type CampaignInput = z.infer<typeof campaignInputSchema>;

/** A saved campaign as the pages and the engine use it (never contains a key). */
export interface CampaignView {
  id: string;
  name: string;
  sheetName: string | null;
  providerCampaignName: string;
  providerTemplate: string | null;
  category: Category;
  keyMode: 'DEFAULT' | 'OWN';
  apiKeyLast4: string | null;
  endpoint: string | null;
  userName: string | null;
  source: string | null;
  tagSend: boolean;
  repeatDays: number;
  language: string;
  bodyText: string;
  header: string | null;
  footer: string | null;
  buttonText: string | null;
  params: CampaignParam[];
  status: CampaignStatus;
  testedAt: string | null;
  version: number;
}

/**
 * Makes `params` match the placeholders of the text exactly: one block per {{n}} (new ones blank, existing ones kept),
 * none for a placeholder that is gone, ordered 1..N.
 */
export function syncParams(bodyText: string, params: CampaignParam[]): CampaignParam[] {
  const wanted = placeholdersOf(bodyText).sort((a, b) => a - b);
  return wanted.map((n) => params.find((p) => p.n === n) ?? blankParam(n));
}

/** Plain-words problems that stop a campaign from sending (tests included). Empty = good to go. */
export function campaignProblems(c: Pick<CampaignInput, 'bodyText' | 'params' | 'providerCampaignName'>): string[] {
  const out: string[] = [];
  const numbering = placeholderProblem(c.bodyText);
  if (numbering) out.push(numbering);
  const wanted = placeholdersOf(c.bodyText).sort((a, b) => a - b);
  for (const n of wanted) {
    const p = c.params.find((x) => x.n === n);
    if (!p) out.push(`{{${n}}} has no setting`);
    else if (!p.col.trim()) out.push(`Pick the sheet column that fills {{${n}}}`);
    else if (p.onEmpty === 'text' && !p.fallback.trim()) out.push(`{{${n}}}: type the fixed text to send when the cell is empty, or choose to skip the person`);
  }
  for (const p of c.params) if (!wanted.includes(p.n)) out.push(`{{${p.n}}} is set up but not in the text`);
  if (!c.providerCampaignName.trim()) out.push('The AiSensy campaign name is missing');
  return out;
}

/** The parts of a campaign whose change means "test it again" (DESIGN 7.2.1): AiSensy name, key, address, and the payload mapping. */
export function retestFingerprint(c: Pick<CampaignInput, 'providerCampaignName' | 'keyMode' | 'endpoint' | 'params'>): string {
  return JSON.stringify({
    a: c.providerCampaignName.trim(),
    k: c.keyMode,
    e: c.endpoint ?? null,
    p: c.params.map((p) => [p.n, p.col.trim().toLowerCase(), p.alias.trim().toLowerCase(), p.fmt, p.prefix, p.onEmpty, p.fallback]),
  });
}

/** True when saving `after` over `before` must put a READY campaign back to DRAFT. `keyReplaced` = a new own key was typed. */
export function needsRetest(before: Parameters<typeof retestFingerprint>[0], after: Parameters<typeof retestFingerprint>[0], keyReplaced: boolean): boolean {
  return keyReplaced || retestFingerprint(before) !== retestFingerprint(after);
}

/** One line for the History panel: what changed between two saves. */
export function changeSummary(before: Partial<CampaignInput> | null, after: CampaignInput, keyReplaced: boolean): string {
  if (!before) return 'Created';
  const parts: string[] = [];
  if (before.providerCampaignName !== after.providerCampaignName) parts.push('AiSensy campaign name changed');
  if (keyReplaced) parts.push('own key replaced');
  else if (before.keyMode !== after.keyMode) parts.push(after.keyMode === 'OWN' ? 'now uses its own key' : 'now uses the Setup key');
  if (before.bodyText !== after.bodyText) parts.push('text changed');
  if (JSON.stringify(before.params ?? []) !== JSON.stringify(after.params)) parts.push('payload mapping changed');
  if (before.category !== after.category) parts.push(`category now ${CATEGORY_LABEL[after.category]}`);
  if (before.name !== after.name) parts.push('renamed');
  return parts.length ? parts.join('; ') : 'Saved without changes to the message';
}

/** What goes into a version snapshot: the campaign as saved, never any key. */
export function snapshotOf(c: CampaignInput): Record<string, unknown> {
  const { apiKey: _key, ...rest } = c;
  return rest;
}
