/**
 * One place for how numbers, percentages and dates are written on screen (audit VIS-16, CAMP-29,
 * REC-19, INS-29/30): English (India) grouping and India time, so the same value reads the same
 * on every page, on the server and in the browser (no dependence on the viewer's locale or zone).
 *
 *   fmtNumber(2035)            -> "2,035"          fmtNumber(165568) -> "1,65,568" (lakh grouping)
 *   fmtPct(734, 2035)          -> "36%"            fmtPct(1, 0)      -> "—"
 *   fmtDate(date)              -> "13 Dec 2026"
 *   fmtDateTime(date)          -> "13 Dec 2026, 11:06 pm"   (no seconds)
 *   fmtDayMonth(date | ymd)    -> "13 Dec"
 *   fmtYmd("2026-12-13")       -> "13 Dec 2026"    (a calendar day, never shifted by a time zone)
 *
 * Empty or unreadable input is shown as an em dash, never "NaN" or "Invalid Date".
 */

export const LOCALE = 'en-IN';
export const TIME_ZONE = 'Asia/Kolkata';
export const EMPTY = '—';

type DateInput = Date | string | number | null | undefined;

const numberFormats = new Map<string, Intl.NumberFormat>();
function numberFormat(minDigits: number, maxDigits: number): Intl.NumberFormat {
  const key = `${minDigits}-${maxDigits}`;
  let f = numberFormats.get(key);
  if (!f) {
    f = new Intl.NumberFormat(LOCALE, { minimumFractionDigits: minDigits, maximumFractionDigits: maxDigits });
    numberFormats.set(key, f);
  }
  return f;
}

/** A count or amount with thousands separators. Missing or non-finite values show as "—". */
export function fmtNumber(n: number | null | undefined, opts: { digits?: number; minDigits?: number } = {}): string {
  if (n === null || n === undefined || typeof n !== 'number' || !Number.isFinite(n)) return EMPTY;
  const max = opts.digits ?? 0;
  const min = Math.min(opts.minDigits ?? 0, max);
  return numberFormat(min, max).format(n);
}

/** An already-computed percentage (36.4 -> "36%"). */
export function fmtPercent(pct: number | null | undefined, digits = 0): string {
  if (pct === null || pct === undefined || !Number.isFinite(pct)) return EMPTY;
  return `${numberFormat(0, digits).format(pct)}%`;
}

/** part / whole as a percentage; "—" when the whole is zero (never "0%" for "nothing to divide by"). */
export function fmtPct(part: number | null | undefined, whole: number | null | undefined, digits = 0): string {
  if (part === null || part === undefined || whole === null || whole === undefined || !whole) return EMPTY;
  return fmtPercent((part / whole) * 100, digits);
}

/** part / whole as a number of percent (for charts and tests), or null when there is no whole. */
export function pctOf(part: number, whole: number): number | null {
  return whole > 0 ? (part / whole) * 100 : null;
}

function toDate(v: DateInput): Date | null {
  if (v === null || v === undefined || v === '') return null;
  const d = v instanceof Date ? v : new Date(v);
  return Number.isNaN(d.getTime()) ? null : d;
}

const dateFormats: Record<string, Intl.DateTimeFormat> = {};
function dateFormat(kind: 'date' | 'datetime' | 'time' | 'daymonth' | 'datetimeshort' | 'weekday', zone = TIME_ZONE): Intl.DateTimeFormat {
  const key = `${kind}|${zone}`;
  let f = dateFormats[key];
  if (!f) {
    const o: Intl.DateTimeFormatOptions = { timeZone: zone };
    if (kind === 'date') Object.assign(o, { day: 'numeric', month: 'short', year: 'numeric' });
    else if (kind === 'datetime') Object.assign(o, { day: 'numeric', month: 'short', year: 'numeric', hour: 'numeric', minute: '2-digit', hour12: true });
    else if (kind === 'datetimeshort') Object.assign(o, { day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit', hour12: true });
    else if (kind === 'time') Object.assign(o, { hour: 'numeric', minute: '2-digit', hour12: true });
    else if (kind === 'daymonth') Object.assign(o, { day: 'numeric', month: 'short' });
    else Object.assign(o, { weekday: 'short', day: 'numeric', month: 'short' });
    f = new Intl.DateTimeFormat(LOCALE, o);
    dateFormats[key] = f;
  }
  return f;
}

/** "13 Dec 2026" in India time. */
export function fmtDate(v: DateInput): string {
  const d = toDate(v);
  return d ? dateFormat('date').format(d) : EMPTY;
}

/** "13 Dec 2026, 11:06 pm" in India time (no seconds). */
export function fmtDateTime(v: DateInput): string {
  const d = toDate(v);
  return d ? dateFormat('datetime').format(d) : EMPTY;
}

/** "13 Dec, 11:06 pm" — for lists where the year is obvious. */
export function fmtDateTimeShort(v: DateInput): string {
  const d = toDate(v);
  return d ? dateFormat('datetimeshort').format(d) : EMPTY;
}

/** "11:06 pm" in India time. */
export function fmtTime(v: DateInput): string {
  const d = toDate(v);
  return d ? dateFormat('time').format(d) : EMPTY;
}

/** "13 Dec" in India time. Accepts a Date or a YYYY-MM-DD calendar day (which is not shifted). */
export function fmtDayMonth(v: DateInput): string {
  if (typeof v === 'string' && YMD.test(v)) return dateFormat('daymonth', 'UTC').format(ymdToUtcNoon(v));
  const d = toDate(v);
  return d ? dateFormat('daymonth').format(d) : EMPTY;
}

/** "Sun, 13 Dec" in India time (or for a YYYY-MM-DD day). */
export function fmtWeekdayDay(v: DateInput): string {
  if (typeof v === 'string' && YMD.test(v)) return dateFormat('weekday', 'UTC').format(ymdToUtcNoon(v));
  const d = toDate(v);
  return d ? dateFormat('weekday').format(d) : EMPTY;
}

const YMD = /^\d{4}-\d{2}-\d{2}$/;
function ymdToUtcNoon(ymd: string): Date {
  // Noon UTC so that formatting in UTC (or any zone within +-11 h) lands on the same calendar day.
  return new Date(`${ymd}T12:00:00Z`);
}

/** "13 Dec 2026" for a YYYY-MM-DD calendar day. */
export function fmtYmd(ymd: string | null | undefined): string {
  if (!ymd || !YMD.test(ymd)) return EMPTY;
  return dateFormat('date', 'UTC').format(ymdToUtcNoon(ymd));
}

/** Today's calendar day in India as YYYY-MM-DD (the same value on the server and in any browser). */
export function todayIstYmd(now: Date = new Date()): string {
  return new Date(now.getTime() + 330 * 60_000).toISOString().slice(0, 10);
}

/** The India calendar day (YYYY-MM-DD) an instant falls on. */
export function istDayOf(v: Date | string | number): string | null {
  const d = toDate(v);
  return d ? new Date(d.getTime() + 330 * 60_000).toISOString().slice(0, 10) : null;
}

/** "3h 20m", "45s", "2d 4h" — a length of time from milliseconds. */
export function fmtDuration(ms: number | null | undefined): string {
  if (ms === null || ms === undefined || !Number.isFinite(ms) || ms < 0) return EMPTY;
  const s = Math.round(ms / 1000);
  if (s < 60) return `${s}s`;
  const m = Math.floor(s / 60);
  if (m < 60) return `${m}m`;
  const h = Math.floor(m / 60);
  if (h < 48) return m % 60 ? `${h}h ${m % 60}m` : `${h}h`;
  const d = Math.floor(h / 24);
  return h % 24 ? `${d}d ${h % 24}h` : `${d}d`;
}
