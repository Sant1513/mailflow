/**
 * The day an out-of-office answer says the person is back ("I am out of the office until 5 January", "Back on Monday 12th",
 * "on leave from 20/12/2026 to 04/01/2027"), so a follow-up can leave out recruiters who are still away.
 *
 * Plain rules, no AI: an out-of-office is a few fixed sentences. A date only counts when a word that says "back / until /
 * return / available" stands in front of it (or it ends a "from X to Y" range), so a phone number, a date from the email
 * that was answered, or an event date is never read as the return day. When nothing is certain the answer is null and the
 * recruiter is treated as not away: a missed pause costs one more out-of-office answer, a wrong one would cost a follow-up.
 *
 * Indian reading of numbers: 05/01/2027 is 5 January (day first); a second number above 12 is read as the day.
 */

const MONTHS: Record<string, number> = { jan: 0, feb: 1, mar: 2, apr: 3, may: 4, jun: 5, jul: 6, aug: 7, sep: 8, oct: 9, nov: 10, dec: 11 };
const WEEKDAYS: Record<string, number> = { sun: 0, mon: 1, tue: 2, wed: 3, thu: 4, fri: 5, sat: 6 };

const MON = '(jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?|sep(?:t(?:ember)?)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)';
const DAY = '(\\d{1,2})(?:st|nd|rd|th)?';
const WDAY = '(sun|mon|tue|wed|thu|fri|sat)(?:s|day|sday|nesday|rsday|urday)?';

/** Words that say "this is the day they are back", looked for just before a date. */
const CUE = /\b(until|till|thru|through|return(?:s|ing)?|be back|back (?:in|on|at|by|from|after|next|this)|resum\w*|rejoin\w*|available (?:from|on|after)|reachable (?:from|on|after)|reply (?:on|after)|respond (?:on|after)|get back to you (?:on|after)|in the office (?:on|from)|in office (?:on|from))\b[^.;!?\n]{0,45}$/i;
const RANGE_JOIN = /^(?:to|till|until|through|thru|-|–|—)$/i;

interface Found {
  start: number;
  end: number;
  /** Resolved to a calendar day, or just a weekday to be placed after the day the message came. */
  date: { y: number | null; m: number; d: number } | { weekday: number };
}

/** The text of the answer itself: the quoted email it answers is cut off (it holds our own dates, e.g. the drive's). */
export function ownTextOf(text: string): string {
  const cut = text.search(/^\s*(>|on .{5,120} wrote:|-{2,}\s*original message|from:\s|sent from my|________________)/im);
  return (cut > 0 ? text.slice(0, cut) : text).slice(0, 2000);
}

function yearOf(y: string | null | undefined): number | null {
  if (!y) return null;
  const n = Number(y);
  return y.length === 2 ? 2000 + n : n;
}

function findDates(text: string): Found[] {
  const out: Found[] = [];
  const take = (re: RegExp, make: (m: RegExpExecArray) => Found['date'] | null) => {
    for (const m of text.matchAll(new RegExp(re.source, 'gi'))) {
      const date = make(m as RegExpExecArray);
      const start = m.index ?? 0;
      const end = start + m[0].length;
      // The same words are not read twice by two patterns.
      if (date && !out.some((o) => start < o.end && end > o.start)) out.push({ start, end, date });
    }
  };
  take(/(\d{4})-(\d{2})-(\d{2})/, (m) => ({ y: Number(m[1]), m: Number(m[2]) - 1, d: Number(m[3]) }));
  // A two-digit year must not be the start of a time ("12 Jan 18:30") or a longer number.
  take(new RegExp(`\\b${DAY}(?:\\s+of)?[\\s\\-/.,]*${MON}\\b\\.?(?:[\\s\\-/.,]*(\\d{4}|\\d{2})(?![\\d:]))?`), (m) => ({ y: yearOf(m[3]), m: MONTHS[m[2]!.slice(0, 3).toLowerCase()]!, d: Number(m[1]) }));
  take(new RegExp(`\\b${MON}\\b\\.?[\\s\\-/.]*${DAY}(?![\\d:])(?:[\\s,\\-/.]+(\\d{4})\\b)?`), (m) => ({ y: yearOf(m[3]), m: MONTHS[m[1]!.slice(0, 3).toLowerCase()]!, d: Number(m[2]) }));
  take(/\b(\d{1,2})[/.\-](\d{1,2})[/.\-](\d{4}|\d{2})\b/, (m) => {
    const a = Number(m[1]);
    const b = Number(m[2]);
    // Day first (India); when the second number cannot be a month it is the day.
    const [d, mo] = b > 12 && a <= 12 ? [b, a] : [a, b];
    return mo >= 1 && mo <= 12 && d >= 1 && d <= 31 ? { y: yearOf(m[3]), m: mo - 1, d } : null;
  });
  take(new RegExp(`\\b${WDAY}\\b`), (m) => ({ weekday: WEEKDAYS[m[1]!.toLowerCase()]! }));
  out.sort((a, b) => a.start - b.start);
  // "Monday, 5 January" and "5 January (Monday)" are one day, the written date: the weekday beside it is dropped.
  const isDay = (f: Found) => !('weekday' in f.date);
  return out.filter((f, i) => {
    if (isDay(f)) return true;
    const next = out[i + 1];
    const prev = out[i - 1];
    const glued = (gap: string) => gap.length <= 5 && /^[\s,.()-]*$/.test(gap);
    return !((next && isDay(next) && glued(text.slice(f.end, next.start))) || (prev && isDay(prev) && glued(text.slice(prev.end, f.start))));
  });
}

const DAY_MS = 86_400_000;
const utcDay = (y: number, m: number, d: number) => new Date(Date.UTC(y, m, d));

function resolve(date: Found['date'], received: Date): Date | null {
  const today = utcDay(received.getUTCFullYear(), received.getUTCMonth(), received.getUTCDate());
  if ('weekday' in date) {
    // "Back on Monday": the first such day after the day the message came.
    const ahead = (date.weekday - today.getUTCDay() + 7) % 7 || 7;
    return new Date(today.getTime() + ahead * DAY_MS);
  }
  let year = date.y ?? today.getUTCFullYear();
  let out = utcDay(year, date.m, date.d);
  if (out.getUTCMonth() !== date.m) return null; // 31 February and the like
  // No year written: the next time that date comes round (a message in late December about 5 January means next year).
  if (date.y === null && out.getTime() < today.getTime() - 7 * DAY_MS) {
    year += 1;
    out = utcDay(year, date.m, date.d);
  }
  return out;
}

/**
 * The day the person is back, or null. `received` is when the answer came (it places a date written without a year, and a weekday).
 * Only dates from two days before it to about 13 months after it are believed.
 */
export function parseReturnDate(text: string, received: Date): Date | null {
  const body = ownTextOf(text).replace(/\s+/g, ' ');
  const found = findDates(body);
  for (let i = 0; i < found.length; i++) {
    const f = found[i]!;
    const before = body.slice(found[i - 1]?.end ?? Math.max(0, f.start - 70), f.start).trimEnd();
    // "from 20 Dec to 5 Jan" / "Mon 5 Jan - Fri 9 Jan": the second date ends a range (weekday words and commas between are ignored).
    const between = body.slice(found[i - 1]?.end ?? 0, f.start).replace(new RegExp(`\\b${WDAY}\\b`, 'gi'), '').replace(/[,.]/g, '').trim();
    const endsARange = i > 0 && RANGE_JOIN.test(between);
    const cued = CUE.test(`${before} `.slice(-90)) || endsARange;
    if (!cued) continue;
    const when = resolve(f.date, received);
    if (!when) continue;
    const delta = when.getTime() - received.getTime();
    if (delta < -2 * DAY_MS || delta > 400 * DAY_MS) continue;
    return when;
  }
  return null;
}

/** True when the person is still away at `now` (the return day itself counts as back). */
export const stillAway = (awayUntil: Date | null | undefined, now: Date): boolean => !!awayUntil && awayUntil.getTime() > now.getTime();
