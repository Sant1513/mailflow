/**
 * What goes into each {{n}} of a WhatsApp message, from one row of the pasted sheet (docs/whatsapp-sender/DESIGN.md, 7.2.1).
 * The order of work for every slot is fixed: pick the column, clean new lines/tabs/long gaps, apply the format, then
 * if the value is empty either skip the person or use the fixed text, otherwise put the prefix in front.
 * An empty value is NEVER sent: Meta rejects it, and the old script sent "New Opportunity from - " with nothing after it.
 */

export type ParamFormat = 'asTyped' | 'title' | 'upper' | 'url';
export type OnEmpty = 'block' | 'text';

/** One {{n}} of a campaign: which column fills it and how. Stored as JSON on the campaign. */
export interface CampaignParam {
  n: number;
  /** Column in the sheet (the "key"). Matched without caring about capitals. */
  col: string;
  /** Other column names accepted for the same slot, separated by commas ("Full name, Student"). */
  alias: string;
  /** Shown in the check table and in "Missing Time". */
  label: string;
  fmt: ParamFormat;
  /** Text put in front of the value ("New Opportunity from - "). Not added to a fixed fallback text. */
  prefix: string;
  onEmpty: OnEmpty;
  /** Used when the cell is empty and onEmpty is 'text'. */
  fallback: string;
  /** Used only for the preview, the request body and the sample file. */
  example: string;
}

export interface BuiltValue {
  n: number;
  label: string;
  /** What is sent for this slot ('' when it is missing). */
  value: string;
  empty: boolean;
  /** A new line, tab or long gap in the sheet cell was replaced by one space. */
  dirty: boolean;
  /** True when the value came from the sheet (not from the fixed fallback text). */
  fromSheet: boolean;
  /** Longer than WhatsApp likes (over 200 characters): shown as a notice. */
  long: boolean;
  /** A "link" slot whose value does not start with http(s)://. */
  badLink: boolean;
}

export interface BuiltMessage {
  values: BuiltValue[];
  /** The ordered strings for templateParams. Meaningful only when `missing` is empty. */
  params: string[];
  /** Labels of the slots that are empty and cannot be filled. */
  missing: string[];
  dirty: boolean;
}

/** Replaces new lines, tabs and gaps of 4+ spaces by one space (WhatsApp rejects them inside a value) and trims. */
export function cleanText(v: unknown): string {
  return String(v ?? '')
    .replace(/\s*[\r\n\t]+\s*/g, ' ')
    .replace(/ {4,}/g, ' ')
    .trim();
}

/** True when the raw cell had something cleanText had to change (apart from edge spaces). */
export function wasDirty(raw: unknown): boolean {
  return /[\r\n\t]| {4,}/.test(String(raw ?? '').trim());
}

const norm = (k: string) => k.replace(/^\uFEFF/, '').trim().toLowerCase();

/** The cell of `row` whose header is `col` or one of the aliases (capitals and edge spaces ignored). '' when there is none. */
export function pickColumn(row: Record<string, unknown>, col: string, alias = ''): string {
  const wanted = new Set([col, ...alias.split(',')].map((k) => norm(k)).filter(Boolean));
  for (const key of Object.keys(row)) {
    if (wanted.has(norm(key))) return String(row[key] ?? '');
  }
  return '';
}

export function formatValue(v: string, fmt: ParamFormat): string {
  if (!v) return v;
  if (fmt === 'title') return v.toLowerCase().replace(/(^|[\s-])(\p{L})/gu, (_m, a: string, b: string) => a + b.toUpperCase());
  if (fmt === 'upper') return v.toUpperCase();
  return v;
}

export function buildMessage(params: CampaignParam[], row: Record<string, unknown>): BuiltMessage {
  const values: BuiltValue[] = params.map((p) => {
    const raw = pickColumn(row, p.col, p.alias);
    const cleaned = formatValue(cleanText(raw), p.fmt);
    let value = cleaned;
    let empty = !cleaned;
    if (empty && p.onEmpty === 'text' && p.fallback.trim()) {
      value = cleanText(p.fallback);
      empty = !value;
    } else if (!empty && p.prefix) {
      value = p.prefix + cleaned;
    }
    return {
      n: p.n,
      label: p.label || `Value ${p.n}`,
      value: empty ? '' : value,
      empty,
      dirty: wasDirty(raw),
      fromSheet: !!cleaned,
      long: value.length > 200,
      badLink: p.fmt === 'url' && !!cleaned && !/^https?:\/\//i.test(cleaned),
    };
  });
  return {
    values,
    params: values.map((v) => v.value),
    missing: values.filter((v) => v.empty).map((v) => v.label),
    dirty: values.some((v) => v.dirty),
  };
}

/** A row of example values for a campaign (the preview, the request body and the sample file). */
export function exampleRow(params: CampaignParam[], sheetName: string | null): Record<string, string> {
  const row: Record<string, string> = { Phone: '9000000001' };
  if (sheetName) row.Template = sheetName;
  for (const p of params) if (p.col) row[p.col] = p.example;
  return row;
}

/** Empty parameter block for a newly found {{n}}. */
export function blankParam(n: number): CampaignParam {
  return { n, col: '', alias: '', label: '', fmt: 'asTyped', prefix: '', onEmpty: 'block', fallback: '', example: '' };
}
