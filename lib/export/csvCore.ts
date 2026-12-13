/**
 * The one CSV writer (no Next.js imports, so browser code can use it too). Every export in the app
 * goes through csvCell(): a cell that a spreadsheet could run as a formula is neutralised, and an
 * export that was cut short says so in the file (csvCapNotice), not only in its file name.
 *
 * Excel-friendly: a UTF-8 BOM so names in any script open correctly, CRLF line ends, every cell quoted.
 * Cells that start with = + - @ (or a tab/CR) get a leading apostrophe so a recruiter's name or a
 * respondent's note can't run as a formula. Real numbers are left alone (a negative number is not a formula).
 */

/** A drill-down CSV holds at most this many rows; the file, its name and the panel say "first N of M" beyond it. */
export const DRILL_CSV_ROWS = 5000;
/** Suppression list CSV cap. */
export const SUPPRESSION_CSV_ROWS = 50_000;

export type CsvValue = string | number | boolean | Date | null | undefined;

const IST = new Intl.DateTimeFormat('en-IN', { timeZone: 'Asia/Kolkata', day: '2-digit', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit', hour12: true });

/** "11 Nov 2026, 06:26 pm" in IST, or "" when there is no date. */
export function istDateTime(d: Date | null | undefined): string {
  return d ? IST.format(d) : '';
}

/** A text that starts with = + - @ (or a tab / CR) would run as a formula in a spreadsheet: prefix an apostrophe. */
export function neutraliseFormula(s: string): string {
  return /^[=+\-@\t\r]/.test(s) ? `'${s}` : s;
}

export function csvCell(value: CsvValue): string {
  if (typeof value === 'number' && Number.isFinite(value)) return `"${value}"`;
  const s = neutraliseFormula(value instanceof Date ? istDateTime(value) : value === null || value === undefined ? '' : String(value));
  return `"${s.replace(/"/g, '""')}"`;
}

/** One CSV line (no line end) from already-built cells. */
export function csvLine(cells: CsvValue[]): string {
  return cells.map(csvCell).join(',');
}

/**
 * The words for an export that holds only part of the list: "first 5,000 of 148,003 rows", or null when
 * it holds everything. `total` may be null when only "there is more" is known.
 */
export function csvCapText(shown: number, total: number | null, unit = 'rows'): string | null {
  if (total !== null && shown >= total) return null;
  const n = (v: number) => v.toLocaleString('en-IN');
  return total === null ? `first ${n(shown)} ${unit}, there are more` : `first ${n(shown)} of ${n(total)} ${unit}`;
}

/** The note that closes a capped file, so nobody mistakes it for the whole list. */
export function csvCapNotice(shown: number, total: number | null, unit = 'rows'): string | null {
  const text = csvCapText(shown, total, unit);
  return text ? `NOTE: this file has only the ${text}. Narrow the filters (dates, status, search) to get the rest.` : null;
}

export function toCsv(headers: string[], rows: CsvValue[][], opts: { notice?: string | null } = {}): string {
  const lines = [headers, ...rows].map(csvLine);
  if (opts.notice) lines.push(csvLine([]), csvLine([opts.notice]));
  return '﻿' + lines.join('\r\n') + '\r\n';
}
