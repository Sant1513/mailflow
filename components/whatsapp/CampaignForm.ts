import type { z, ZodIssue } from 'zod';
import { CATEGORIES, campaignInputSchema, campaignProblems, needsRetest, syncParams, type Category, type CampaignView } from '@/lib/whatsapp/campaign';
import { placeholderProblem } from '@/lib/whatsapp/render';
import { exampleRow, type CampaignParam } from '@/lib/whatsapp/values';
import type { ProviderSummary } from '@/lib/whatsapp/providerConfig';

/**
 * The Campaign editor's form: what is on screen, how it becomes the request body of the API (exactly `campaignInputSchema`), the plain-words
 * checks, and the sample sheet. Pure, so it can be tested without a browser. The key is write-only: `apiKey` only ever holds what the person
 * just typed, never a saved value.
 */

export interface CampaignForm {
  name: string;
  sheetName: string;
  providerCampaignName: string;
  providerTemplate: string;
  category: Category;
  keyMode: 'DEFAULT' | 'OWN';
  /** Only what the person typed in this visit. */
  apiKey: string;
  endpoint: string;
  userName: string;
  source: string;
  tagSend: boolean;
  repeatDays: number;
  language: string;
  bodyText: string;
  header: string;
  footer: string;
  buttonText: string;
  params: CampaignParam[];
}

export type CampaignBody = z.input<typeof campaignInputSchema>;

export const LIMITS = { name: 60, sheetName: 60, providerCampaignName: 120, providerTemplate: 120, bodyText: 1024, header: 60, footer: 60, buttonText: 25, userName: 60, source: 80 } as const;

export function blankForm(provider: ProviderSummary | null): CampaignForm {
  return {
    name: '',
    sheetName: '',
    providerCampaignName: '',
    providerTemplate: '',
    category: CATEGORIES[1],
    keyMode: 'DEFAULT',
    apiKey: '',
    endpoint: '',
    userName: '',
    source: '',
    tagSend: false,
    repeatDays: provider?.repeatDays ?? 0,
    language: 'en',
    bodyText: '',
    header: '',
    footer: '',
    buttonText: '',
    params: [],
  };
}

export function formFromCampaign(c: CampaignView): CampaignForm {
  return {
    name: c.name,
    sheetName: c.sheetName ?? '',
    providerCampaignName: c.providerCampaignName,
    providerTemplate: c.providerTemplate ?? '',
    category: c.category,
    keyMode: c.keyMode,
    apiKey: '',
    endpoint: c.endpoint ?? '',
    userName: c.userName ?? '',
    source: c.source ?? '',
    tagSend: c.tagSend,
    repeatDays: c.repeatDays,
    language: c.language,
    bodyText: c.bodyText,
    header: c.header ?? '',
    footer: c.footer ?? '',
    buttonText: c.buttonText ?? '',
    params: syncParams(c.bodyText, c.params),
  };
}

const orNull = (v: string): string | null => (v.trim() ? v.trim() : null);

/** The request body. `apiKey` is sent only when a new one was typed for an own-key campaign. */
export function toBody(f: CampaignForm): CampaignBody {
  const own = f.keyMode === 'OWN';
  const typedKey = f.apiKey.trim();
  return {
    name: f.name.trim(),
    sheetName: orNull(f.sheetName),
    providerCampaignName: f.providerCampaignName.trim(),
    providerTemplate: orNull(f.providerTemplate),
    category: f.category,
    keyMode: f.keyMode,
    ...(own && typedKey ? { apiKey: typedKey } : {}),
    endpoint: own ? orNull(f.endpoint) : null,
    userName: orNull(f.userName),
    source: orNull(f.source),
    tagSend: f.tagSend,
    repeatDays: f.repeatDays,
    language: f.language || 'en',
    bodyText: f.bodyText.replace(/\s+$/, ''),
    header: orNull(f.header),
    footer: orNull(f.footer),
    buttonText: orNull(f.buttonText),
    params: syncParams(f.bodyText, f.params),
  };
}

// ---- plain-words checks ---------------------------------------------------------------------------------------------------------------------

const FIELD: Record<string, string> = {
  name: 'The campaign name',
  sheetName: 'The name in the Template column',
  providerCampaignName: 'The AiSensy campaign name',
  providerTemplate: 'The AiSensy template name',
  userName: 'The name shown in WhatsApp',
  source: 'The source',
  bodyText: 'The approved text',
  header: 'The header',
  footer: 'The footer',
  buttonText: 'The button text',
  apiKey: 'The key',
  endpoint: 'The address',
  repeatDays: 'The repeat warning',
  language: 'The language',
};
const PARAM_FIELD: Record<string, string> = { col: 'the column name', alias: 'the other column names', label: '"Shown as"', prefix: 'the text before the value', fallback: 'the fixed text', example: 'the example' };

/** One validation issue of the schema, in words a person can act on. */
export function issueWords(issue: ZodIssue, params: CampaignParam[] = []): string {
  const [head, idx, leaf] = issue.path;
  if (head === 'params' && typeof idx === 'number') {
    const n = params[idx]?.n ?? idx + 1;
    if (leaf === 'n') return 'The text can have {{1}} to {{20}} at most.';
    const what = typeof leaf === 'string' ? PARAM_FIELD[leaf] ?? leaf : 'the setting';
    if (issue.code === 'too_big') return `{{${n}}}: ${what} is too long (${issue.maximum} characters at most).`;
    return `{{${n}}}: ${what} is not valid.`;
  }
  const label = typeof head === 'string' ? FIELD[head] ?? 'This field' : 'This field';
  if (issue.code === 'too_big') return `${label} is too long (${issue.maximum} characters at most).`;
  if (issue.code === 'too_small' && issue.message.startsWith('String must')) return `${label} is too short (at least ${issue.minimum} characters).`;
  return issue.message;
}

/** A key typed by a person, checked with the same two rules as the server (Setup uses them too). */
export function keyWords(key: string): string | null {
  const k = key.trim();
  if (!k) return null;
  if (k.length < 20) return 'That looks too short to be an AiSensy key. Copy the whole key from AiSensy (Manage > API key).';
  if (/\s/.test(k)) return 'The key must not contain spaces or new lines.';
  return null;
}

/** Everything that would make the server refuse the save, in plain words. Empty = can be saved. */
export function saveIssues(f: CampaignForm, hasSavedKey: boolean): string[] {
  const out: string[] = [];
  const body = toBody(f);
  const parsed = campaignInputSchema.safeParse(body);
  if (!parsed.success) for (const i of parsed.error.issues) out.push(issueWords(i, body.params as CampaignParam[]));
  if (f.keyMode === 'OWN') {
    const typed = f.apiKey.trim();
    if (!typed && !hasSavedKey) out.push('Paste the key for this campaign, or choose the key saved in Setup.');
    const bad = keyWords(f.apiKey);
    if (bad) out.push(bad);
  }
  return [...new Set(out)];
}

/** The problems that stop this campaign from sending (the same list the server uses). */
export function sendingProblems(f: CampaignForm): string[] {
  return campaignProblems({ bodyText: f.bodyText, params: syncParams(f.bodyText, f.params), providerCampaignName: f.providerCampaignName });
}

/** The problems that belong to one {{n}} (the numbering problem concerns the whole text and is shown elsewhere). */
export function problemsForSlot(problems: string[], bodyText: string, n: number): string[] {
  const numbering = placeholderProblem(bodyText);
  return problems.filter((p) => p !== numbering && p.includes(`{{${n}}}`));
}

/**
 * Why saving this would send a READY campaign back to "Not tested yet": the AiSensy name, the key, the address or the mapping changed
 * ('retest'), or it still has problems that stop sending ('problems'). null = it stays as it is.
 */
export function backToDraftReason(saved: CampaignView, f: CampaignForm): 'retest' | 'problems' | null {
  if (saved.status !== 'READY') return null;
  const body = toBody(f);
  const params = syncParams(f.bodyText, f.params);
  const keyReplaced = f.keyMode === 'OWN' && !!f.apiKey.trim();
  const before = { providerCampaignName: saved.providerCampaignName, keyMode: saved.keyMode, endpoint: saved.endpoint, params: saved.params };
  const after = { providerCampaignName: body.providerCampaignName, keyMode: f.keyMode, endpoint: body.endpoint ?? null, params };
  if (needsRetest(before, after, keyReplaced)) return 'retest';
  return sendingProblems(f).length ? 'problems' : null;
}

export const BACK_TO_DRAFT_TEXT = {
  retest: 'This changes what AiSensy receives, so the campaign goes back to Not tested yet until a test is accepted again.\n\nSave anyway?',
  problems: 'This campaign still has problems that stop sending, so it goes back to Not tested yet until they are fixed and a test is accepted again.\n\nSave anyway?',
} as const;

// ---- the sample sheet -----------------------------------------------------------------------------------------------------------------------

const csvCell = (v: string) => (/[",\r\n]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v);

/** A sheet that fits this campaign: Phone, the Template column when the campaign has a name for it, then each column it reads; one invented row. */
export function sampleSheet(params: CampaignParam[], sheetName: string | null): { columns: string[]; csv: string } {
  const row = exampleRow(params.map((p) => ({ ...p, col: p.col.trim() })), sheetName);
  const columns: string[] = ['Phone'];
  if (sheetName) columns.push('Template');
  const seen = new Set(columns.map((c) => c.toLowerCase()));
  for (const p of params) {
    const col = p.col.trim();
    if (col && !seen.has(col.toLowerCase())) {
      seen.add(col.toLowerCase());
      columns.push(col);
    }
  }
  const csv = [columns.join(','), columns.map((c) => csvCell(row[c] ?? '')).join(',')].join('\r\n') + '\r\n';
  return { columns, csv };
}

/** "Prep call" → "prep-call", for the downloaded file's name. */
export const fileSlug = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '') || 'campaign';
