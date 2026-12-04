import { OPEN_SESSION_GAP_MS, OPEN_TOO_FAST_MS } from '@/lib/email/botDetect';

/**
 * THE definition of an "open" of a Recruiter send. Every number the product shows about opens (the
 * Opened column, the "Recruiters who opened" tile, the Emails table, the sends list, the follow-up
 * audiences, the history page, the CSV export) goes through countedOpens(), so they cannot disagree.
 *
 * What the database holds per email is a counter (openCount) with the time of its first and last hit;
 * since December 2026 every hit is also stored whole (RecruiterBlastOpenEvent, with address and
 * browser). The counter has always been inflated by machines, so this rule is applied when reading:
 *
 *  1. An email that did not get delivered (bounced, blocked, failed, skipped, still queued) has no
 *     opens. The hits on it are a mail-security scanner that looked at the message before the bounce
 *     arrived, or the sender's own mailbox showing the bounce notice.
 *  2. A hit in the first minute after sending (OPEN_TOO_FAST_MS) is a scanner, not a reader. If every
 *     hit was that early, the email was not opened.
 *  3. Hits close together are one reading (OPEN_SESSION_GAP_MS): mail clients fetch the image again
 *     on every view. The count is the number of readings, at most one per 30 minutes.
 *
 * Old rows hold only a counter and two times, so rule 2 and 3 are estimates for them: the first hit
 * is taken as the scanner when it came in the first minute, and the count is capped at what fits
 * between the first real hit and the last one (an upper bound, exact for one reading). New rows are
 * filtered hit by hit when they arrive (app/api/track/rb), so for them the same arithmetic is exact.
 * Nothing is deleted or rewritten: this reads the same columns the pixel always wrote.
 */

export interface OpenInput {
  /** The recruiter's status (SENT, BOUNCED, FAILED, SKIPPED…); for a BCC group, the group's. */
  status: string;
  /** When the email went out. */
  sentAt: Date | null;
  /** The stored counter: hits that were let in. */
  openCount: number;
  /** Time of the first stored hit. */
  firstOpenedAt: Date | null;
  /** Time of the last stored hit. */
  lastOpenedAt: Date | null;
}

export type IgnoredWhy = 'NOT_DELIVERED' | 'SCANNER_ONLY';

export interface CountedOpens {
  /** Readings that count. 0 = not opened. */
  count: number;
  /** When it was opened (the first real hit when known, else the last one); null when not opened. */
  at: Date | null;
  /** Stored hits that do not count. */
  ignored: number;
  /** Why an email with hits shows none. */
  why: IgnoredWhy | null;
}

const NONE: CountedOpens = { count: 0, at: null, ignored: 0, why: null };

export function countedOpens(i: OpenInput): CountedOpens {
  const raw = Math.max(0, Math.floor(i.openCount || 0));
  if (raw === 0) return NONE;
  if (i.status !== 'SENT') return { count: 0, at: null, ignored: raw, why: 'NOT_DELIVERED' };

  const first = i.firstOpenedAt ?? i.lastOpenedAt;
  const last = i.lastOpenedAt ?? i.firstOpenedAt;
  // Without times nothing can be told apart: show what is stored.
  if (!i.sentAt || !first || !last) return { count: raw, at: first, ignored: 0, why: null };

  const windowEnd = i.sentAt.getTime() + OPEN_TOO_FAST_MS;
  if (last.getTime() < windowEnd) return { count: 0, at: null, ignored: raw, why: 'SCANNER_ONLY' };

  const firstWasScanner = first.getTime() < windowEnd;
  const hits = Math.max(1, firstWasScanner ? raw - 1 : raw);
  const from = firstWasScanner ? windowEnd : first.getTime();
  const readings = 1 + Math.floor(Math.max(0, last.getTime() - from) / OPEN_SESSION_GAP_MS);
  const count = Math.min(hits, readings);
  return { count, at: firstWasScanner ? last : first, ignored: raw - count, why: null };
}

/** The one yes/no behind "opened" (the tile, the filters, the follow-up audience). */
export const isOpened = (i: OpenInput): boolean => countedOpens(i).count > 0;

/** What the pages say under the tables, so nobody has to guess what an "open" is. */
export const OPENS_EXPLAINED =
  'Opens count readings, not downloads of the tracking image: an email that bounced or was blocked shows none, hits in the first minute after sending (mail-security scanners) are ignored, and views within 30 minutes of each other count once. Apple Mail Privacy Protection can still add opens that nobody read on emails sent before 4 Dec 2026.';
