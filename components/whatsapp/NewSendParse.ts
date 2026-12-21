import Papa from 'papaparse';
import type { CampaignView } from '@/lib/whatsapp/campaign';
import { cleanText, exampleRow } from '@/lib/whatsapp/values';

/**
 * Pure helpers of the New send screen: reading the pasted or uploaded list, matching its columns to what the campaign needs, and building the
 * sample sheet. No React, no network.
 *
 * Why this does not import `lib/imports/parse.ts`: that file also pulls in the spreadsheet reader (xlsx) and the Prisma client, which have no
 * business in the browser bundle of this page. The reading here is the same call (papaparse, first row = column names, a tab means "copied from
 * a sheet") on the same package.
 */

/** The server refuses more rows than this in one send (lib/whatsapp/sends.ts MAX_ROWS). */
export const MAX_ROWS = 5000;
/** The server refuses a cell longer than this. */
export const MAX_CELL = 2000;

export interface ParsedList {
  headers: string[];
  rows: Array<Record<string, string>>;
  /** Plain-words reason the list cannot be used yet (empty, too long, ...). null = fine. */
  problem: string | null;
}

export const EMPTY_LIST: ParsedList = { headers: [], rows: [], problem: null };

const PHONE_LIKE = /^\+?\d[\d\s-]{6,}$/;

/** Reads rows copied from a sheet (tabs) or a CSV text (commas). The first row holds the column names. */
export function parseList(input: string): ParsedList {
  const text = input.replace(/^\uFEFF/, '').trim();
  if (!text) return EMPTY_LIST;
  // The first line decides: a tab means "copied from a sheet"; a semicolon is a CSV from a spreadsheet set to another region.
  const firstLine = text.split(/\r?\n/, 1)[0] ?? '';
  const delimiter = firstLine.includes('\t') ? '\t' : !firstLine.includes(',') && firstLine.includes(';') ? ';' : ',';
  const result = Papa.parse<Record<string, unknown>>(text, {
    header: true,
    delimiter,
    skipEmptyLines: 'greedy',
    transformHeader: (h) => h.replace(/^\uFEFF/, '').trim(),
  });
  const headers = (result.meta.fields ?? []).filter((h) => h !== '');
  if (!headers.length) return { headers: [], rows: [], problem: 'I could not find the column names. The first row must hold them (Phone, Name, ...).' };
  if (headers.some((h) => PHONE_LIKE.test(h))) {
    return { headers, rows: [], problem: 'The first row looks like a phone number. The first row must hold the column names (Phone, Name, ...), with the people under it.' };
  }

  const rows: Array<Record<string, string>> = [];
  let longCell: number | null = null;
  for (const raw of result.data) {
    const row: Record<string, string> = {};
    for (const h of headers) {
      const v = raw[h];
      const s = (typeof v === 'string' ? v : v == null ? '' : String(v)).trim();
      if (s.length > MAX_CELL && longCell === null) longCell = rows.length + 1;
      row[h] = s;
    }
    rows.push(row);
  }

  if (!rows.length) return { headers, rows, problem: 'I found the column names but no people under them. Paste the people below the first row.' };
  if (rows.length > MAX_ROWS) {
    return { headers, rows, problem: `This list has ${rows.length.toLocaleString('en-IN')} rows. One send takes at most ${MAX_ROWS.toLocaleString('en-IN')}. Split it into smaller lists and send them one after the other.` };
  }
  if (longCell !== null) return { headers, rows, problem: `Row ${longCell} has a cell longer than ${MAX_CELL.toLocaleString('en-IN')} characters. Shorten it and add the list again.` };
  return { headers, rows, problem: null };
}

// ---- matching the list's columns to the campaign --------------------------------------------------------------------------------------

const norm = (s: string) => s.replace(/^\uFEFF/, '').trim().toLowerCase();

/** The names the server accepts for the phone and template columns (lib/whatsapp/check.ts). */
const PHONE_NAMES = ['phone', 'mobile', 'whatsapp', 'number', 'phone number', 'mobile number', 'whatsapp number'];
const TEMPLATE_NAMES = ['template', 'campaign'];
/** Read for the name shown in lists, even when the campaign does not use it: never reported as "not used". */
const PERSON_NAMES = ['name', 'full name', 'student', 'candidate'];

/** The value of the Template column of a row ('' when there is none). */
export function templateOf(row: Record<string, string>): string {
  for (const k of Object.keys(row)) if (TEMPLATE_NAMES.includes(norm(k))) return cleanText(row[k]);
  return '';
}

/** The campaign a row names in its Template column (the same rule as the server's check). */
export function campaignOfRow(row: Record<string, string>, campaigns: CampaignView[]): CampaignView | null {
  const wanted = templateOf(row).toLowerCase();
  if (!wanted) return null;
  return campaigns.find((c) => cleanText(c.sheetName ?? c.name).toLowerCase() === wanted || cleanText(c.name).toLowerCase() === wanted) ?? null;
}

/** Which campaigns a mixed list really uses (in order of first appearance). */
export function campaignsUsedBy(rows: Array<Record<string, string>>, campaigns: CampaignView[]): CampaignView[] {
  const seen = new Map<string, CampaignView>();
  for (const r of rows) {
    const c = campaignOfRow(r, campaigns);
    if (c && !seen.has(c.id)) seen.set(c.id, c);
    if (seen.size === campaigns.length) break;
  }
  return [...seen.values()];
}

export interface ColumnNeed {
  label: string;
  names: string[];
  kind: 'phone' | 'template' | 'value';
  /** A missing column is harmless: every campaign using it has fixed text for empty cells. */
  fallback: boolean;
}

/** The columns the chosen campaign(s) read, from their setup. */
export function columnsNeeded(scope: CampaignView[], mixed: boolean): ColumnNeed[] {
  const needs: ColumnNeed[] = [{ label: 'Phone', names: PHONE_NAMES, kind: 'phone', fallback: false }];
  if (mixed) needs.push({ label: 'Template', names: TEMPLATE_NAMES, kind: 'template', fallback: false });
  for (const c of scope) {
    for (const p of c.params) {
      const col = p.col.trim();
      if (!col) continue;
      const names = [col, ...p.alias.split(',')].map(norm).filter(Boolean);
      const fallback = p.onEmpty === 'text' && p.fallback.trim() !== '';
      const same = needs.find((n) => n.kind === 'value' && norm(n.label) === norm(col));
      if (same) {
        same.names = [...new Set([...same.names, ...names])];
        same.fallback = same.fallback && fallback;
      } else needs.push({ label: col, names, kind: 'value', fallback });
    }
  }
  return needs;
}

export interface ColumnMatch {
  found: Array<{ label: string; header: string }>;
  missing: ColumnNeed[];
  /** Columns in the list that nothing reads. */
  ignored: string[];
}

export function matchColumns(headers: string[], needs: ColumnNeed[]): ColumnMatch {
  const found: ColumnMatch['found'] = [];
  const missing: ColumnNeed[] = [];
  const used = new Set<string>();
  for (const n of needs) {
    const header = headers.find((h) => n.names.includes(norm(h)));
    if (header !== undefined) {
      found.push({ label: n.label, header });
      for (const h of headers) if (n.names.includes(norm(h))) used.add(h);
    } else missing.push(n);
  }
  const ignored = headers.filter((h) => !used.has(h) && !PERSON_NAMES.includes(norm(h)) && !TEMPLATE_NAMES.includes(norm(h)));
  return { found, missing, ignored };
}

// ---- the sample sheet ------------------------------------------------------------------------------------------------------------------

const csvCell = (v: string) => (/[",\r\n]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v);

/** A small sheet for one campaign: Phone, Name, Template, then the columns its {{n}} read, with one example row (invented person). */
export function sampleCsv(c: Pick<CampaignView, 'params' | 'sheetName' | 'name'>): string {
  const example = exampleRow(c.params, c.sheetName ?? c.name);
  const columns: string[] = ['Phone', 'Name', 'Template'];
  for (const p of c.params) {
    const col = p.col.trim();
    if (col && !columns.some((x) => norm(x) === norm(col))) columns.push(col);
  }
  const valueOf = (col: string): string => {
    const hit = Object.keys(example).find((k) => norm(k) === norm(col));
    if (hit !== undefined) return example[hit] ?? '';
    return norm(col) === 'name' ? 'Asha Verma' : '';
  };
  return '\uFEFF' + [columns.map(csvCell).join(','), columns.map((x) => csvCell(valueOf(x))).join(',')].join('\r\n') + '\r\n';
}

export function sampleFileName(c: Pick<CampaignView, 'name'>): string {
  const slug = c.name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');
  return `sample-${slug || 'campaign'}.csv`;
}

/** Offers a text file to download (browser only). */
export function downloadTextFile(fileName: string, text: string) {
  const url = URL.createObjectURL(new Blob([text], { type: 'text/csv;charset=utf-8' }));
  const a = document.createElement('a');
  a.href = url;
  a.download = fileName;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 2000);
}

// ---- schedule (India time) ------------------------------------------------------------------------------------------------------------

const IST_OFFSET_MS = 330 * 60_000;

/** A time as the value of a datetime-local input, read on India's clock ("2026-12-25T18:00"). */
export function istInputValue(ms: number): string {
  return new Date(ms + IST_OFFSET_MS).toISOString().slice(0, 16);
}

/** What a datetime-local value typed in India time means, as an ISO string. null when it is not a real time. */
export function istInputToIso(value: string): string | null {
  if (!value) return null;
  const withSeconds = value.length === 16 ? `${value}:00` : value;
  const d = new Date(`${withSeconds}+05:30`);
  return Number.isNaN(d.getTime()) ? null : d.toISOString();
}

// ---- shapes of the API answers this screen reads ---------------------------------------------------------------------------------------

/** One entry of GET /api/whatsapp/campaigns. */
export type CampaignItem = CampaignView & { usage?: { sends: number; lastAt: string | null } };
