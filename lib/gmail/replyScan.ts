import type { EmailProviderAccount } from '@prisma/client';
import { prisma } from '@/lib/db/client';
import { gmailSourceFor, syncAccount, type GmailSource, type SyncResult } from '@/lib/gmail/sync';

/**
 * The reply scan: every connected mailbox's received mail is read for replies to MailFlow sends on a schedule, whether or not the
 * inbox sync (lib/gmail/sync.ts, driven by Gmail's history cursor) works for that mailbox. It is the safety net that makes
 * "a reply is never missed" true for every backup mailbox a Recruiter send, campaign or Quick Send goes out from.
 *
 * Why a second reader: the history sync depends on a stored cursor. A mailbox that never synced, whose history ran out, or
 * whose sync keeps failing on one message has no working cursor, and its replies just never appear (20+ backup mailboxes sat
 * like that for weeks, found 2026-12-01). This reader needs no cursor: it asks Gmail for what arrived after a time, and
 * every message goes through the same triage and storing as live sync, so what is stored is identical and a message that
 * both readers see is stored once (stored ids are skipped).
 *
 * Nothing is skipped or read twice more than needed (the same rules as the bounce scan, lib/email/bounceScan.ts):
 *   - each mailbox remembers how far it has read (EmailProviderAccount.replyScanAt) and asks only for what is newer, with a
 *     2-hour overlap (re-reading is harmless: stored messages are skipped);
 *   - time is read in windows of one day, oldest first, and the mark moves forward one finished window at a time, so a long
 *     gap or a run out of time resumes exactly where it stopped and never stalls on the same messages;
 *   - if a message in a window could not be handled, the mark stays before that window and the next run tries it again;
 *   - mailboxes are visited longest-unscanned first, a few at a time, so a slow mailbox cannot starve the rest;
 *   - a mailbox that cannot be read at all keeps its error (and the Team replies view says so).
 * A gap of more than a few hours (the first run, or after an outage) is stored quietly: no notification, webhook or AI per old
 * message (see IngestOptions.quiet); the replies are in the inbox, unread.
 */
export const OVERLAP_MS = 2 * 3_600_000;
export const WINDOW_MS = 24 * 3_600_000;
/**
 * A window that is too much for one run is cut into smaller slices, down to this size. (Was one hour: a mailbox that gets
 * thousands of messages an hour after a big send never finished even the smallest slice, so its mark stood still and the
 * same slice was read, and given up, every 10 minutes for weeks: found 2026-12-21, six mailboxes, the oldest stuck since 5 Dec.
 * Then 5 minutes: the catch-up the same day stood still again on 12 Dec 14:29 in one mailbox, where the auto-replies of a big send
 * come in at over 3 a second for minutes, so even a 5-minute slice held more than a run can read. Gmail's before/after take
 * whole seconds, and a slice only costs one cheap list call, so the floor is 10 seconds.)
 */
export const MIN_WINDOW_MS = 10_000;
/** Messages a second one mailbox's read gets through, until the run has measured its own pace. */
export const FIRST_RATE_PER_SECOND = 6;
/** Even with little time left, a slice this size is worth reading. */
export const MIN_SLICE_ENTRIES = 60;
/** The least time one mailbox gets in a run that visits several, so a backlog in one cannot use up the run for the rest. */
export const MIN_SHARE_MS = 10_000;
export const FIRST_WINDOW_DAYS = 3;
/** A gap longer than this is brought in quietly. */
export const QUIET_GAP_MS = 6 * 3_600_000;
export const MAX_PER_WINDOW = 5_000;
export const CONCURRENCY = 3;
/** Time kept at the end of a run to save progress. */
const SAFETY_MS = 3_000;

export interface ReplyScanDeps {
  source(account: EmailProviderAccount): GmailSource;
  sync(account: EmailProviderAccount, source: GmailSource, opts: Parameters<typeof syncAccount>[2]): Promise<SyncResult>;
}

const defaultDeps: ReplyScanDeps = { source: gmailSourceFor, sync: (a, s, o) => syncAccount(a, s, o) };

export interface ReplyScanMailbox {
  email: string;
  ok: boolean;
  listed: number;
  stored: number;
  errors: number;
  /** The run ended before the mailbox was read up to now; the next run continues. */
  more: boolean;
  from: string;
  error?: string;
}

export interface ReplyScanSummary {
  mailboxes: ReplyScanMailbox[];
  /** Connected mailboxes not reached this run (out of time); they go first next run. */
  notReached: string[];
  stored: number;
  errors: number;
}

export async function scanMailboxReplies(account: EmailProviderAccount, opts: { deadline: number; clock?: () => number; deps?: ReplyScanDeps; firstWindowDays?: number }): Promise<ReplyScanMailbox> {
  const deps = opts.deps ?? defaultDeps;
  const clock = opts.clock ?? Date.now;
  const scanStart = clock();
  const prev = account.replyScanAt?.getTime() ?? null;
  // The overlap is only a margin for mail that arrived late, so it is used when the last scan was recent. After a long gap everything
  // before the mark is already read (the mark is exact), and re-reading the two hours before it on every call, in a mailbox that gets
  // thousands of messages an hour, used the whole call and moved the mark back as often as forward (found 2026-12-21 in the catch-up).
  const overlap = prev !== null && scanStart - prev > QUIET_GAP_MS ? 0 : OVERLAP_MS;
  const from = prev !== null ? prev - overlap : scanStart - (opts.firstWindowDays ?? FIRST_WINDOW_DAYS) * 86_400_000;
  const quiet = prev === null || scanStart - prev > QUIET_GAP_MS;
  const result: ReplyScanMailbox = { email: account.emailAddress, ok: true, listed: 0, stored: 0, errors: 0, more: false, from: new Date(from).toISOString() };

  const source = deps.source(account);
  let readUpTo = prev; // the mark to save: everything before it is done
  let failure: string | null = null;
  try {
    let step = WINDOW_MS;
    let perMs = FIRST_RATE_PER_SECOND / 1000;
    for (let start = from; start < scanStart;) {
      if (clock() > opts.deadline - SAFETY_MS) { result.more = true; break; }
      const end = Math.min(start + step, scanStart);
      const entries = await source.listInboxSince(start, MAX_PER_WINDOW, end, { skipReports: true });
      // How many messages the time left can read. A slice with more is cut down BEFORE anything is fetched, from the count alone:
      // a slice that cannot be finished saves nothing (messages that are not replies are never stored, so they are fetched again
      // next run), and trying the whole day first used up the run and left the mark where it was, for ever.
      const capacity = Math.max(MIN_SLICE_ENTRIES, Math.floor((opts.deadline - SAFETY_MS - clock()) * perMs));
      // The margin before the old mark is not work: when it is dense (a big send's replies), reading it again every run would use the
      // whole run before reaching anything new, so it is left out; the history sync is the first reader and has seen it.
      if (prev !== null && end <= prev && entries.length > capacity / 4) {
        start = end;
        continue;
      }
      if (entries.length > capacity && end - start > MIN_WINDOW_MS) {
        // A window that holds the margin and the new mail is cut at the old mark first, so the margin is judged on its own.
        step = prev !== null && start < prev && prev < end
          ? prev - start
          : Math.max(MIN_WINDOW_MS, Math.floor(((end - start) * capacity) / entries.length / 1.25));
        continue;
      }
      result.listed += entries.length;
      if (entries.length > 0) {
        const syncStart = clock();
        const r = await deps.sync(account, source, { entries, quiet, budgetMs: Math.max(5_000, opts.deadline - clock() - SAFETY_MS), maxMessages: entries.length + 1 });
        // The pace this mailbox really reads at (Gmail latency differs by day and by link), for the next slice.
        const took = clock() - syncStart;
        const done = entries.length - r.remaining;
        if (took >= 1_000 && done >= 20) perMs = done / took;
        result.stored += r.stored;
        if (r.errors.length > 0) {
          result.errors += r.errors.length;
          result.more = true;
          failure = r.errors[0]!;
          break; // the mark stays before this window; it is read again next run
        }
        if (r.remaining > 0) {
          // More than the time left could take: the same period in smaller slices, so each finished slice moves the mark forward and
          // a busy day can never stall the mailbox on the same messages. Not an error; the next run carries on from the mark.
          result.more = true;
          if (step > MIN_WINDOW_MS && clock() < opts.deadline - SAFETY_MS) { step = Math.max(MIN_WINDOW_MS, Math.floor(step / 4)); result.more = false; continue; }
          break;
        }
      }
      readUpTo = Math.max(readUpTo ?? end, end); // never back past the old mark (a slice inside the overlap is not progress)
      start = end;
      // A quiet slice: the next one can be bigger again (a long gap is read in few calls, not thousands).
      if (entries.length < capacity / 4) step = Math.min(WINDOW_MS, step * 2);
    }
  } catch (err) {
    result.ok = false;
    result.more = true;
    failure = ((err as Error).message ?? 'unknown error').replace(/\s+/g, ' ');
    result.error = failure.slice(0, 300);
  }

  if (failure && !result.error) result.error = failure.slice(0, 300);
  // Moves only forward, and never past a window that failed. A first run that failed keeps no mark, so it starts over.
  await prisma.emailProviderAccount.update({
    where: { id: account.id },
    data: {
      ...(readUpTo !== null ? { replyScanAt: new Date(readUpTo) } : {}),
      replyScanError: failure ? `Could not read this mailbox's replies: ${failure}`.slice(0, 300) : null,
    },
  }).catch((err) => console.error('[reply-scan] could not save progress', (err as Error).message));
  return result;
}

/** Scans every connected mailbox, the one scanned longest ago first, a few at a time, until the time budget is used. */
export async function runReplyScan(opts: { budgetMs?: number; clock?: () => number; onlyMailbox?: string; deps?: ReplyScanDeps; concurrency?: number } = {}): Promise<ReplyScanSummary> {
  const clock = opts.clock ?? Date.now;
  const deadline = clock() + (opts.budgetMs ?? 50_000);
  const found = await prisma.emailProviderAccount.findMany({
    where: { status: 'CONNECTED', refreshTokenEnc: { not: null }, ...(opts.onlyMailbox ? { emailAddress: { equals: opts.onlyMailbox, mode: 'insensitive' as const } } : {}) },
    take: 500,
  });
  const accounts = found.sort((a, b) => (a.replyScanAt?.getTime() ?? 0) - (b.replyScanAt?.getTime() ?? 0) || a.emailAddress.localeCompare(b.emailAddress));
  const summary: ReplyScanSummary = { mailboxes: [], notReached: [], stored: 0, errors: 0 };
  const queue = [...accounts];
  const concurrency = Math.max(1, opts.concurrency ?? CONCURRENCY);
  // Each mailbox gets its fair share of the run (the first three longest-unscanned ones took all of it, every run, for six days, and the
  // other twenty were never reached). One asked for by name gets the whole run.
  const shareMs = opts.onlyMailbox ? Infinity : Math.max(MIN_SHARE_MS, Math.floor(((opts.budgetMs ?? 50_000) - SAFETY_MS) * concurrency / Math.max(accounts.length, concurrency)));
  const worker = async () => {
    for (let account = queue.shift(); account; account = queue.shift()) {
      if (clock() > deadline - SAFETY_MS - 2_000) { summary.notReached.push(account.emailAddress); continue; }
      const r = await scanMailboxReplies(account, { deadline: Math.min(deadline, clock() + shareMs), clock, deps: opts.deps });
      summary.mailboxes.push(r);
      summary.stored += r.stored;
      summary.errors += r.errors + (r.ok ? 0 : 1);
    }
  };
  await Promise.all(Array.from({ length: concurrency }, worker));
  return summary;
}

/**
 * True when some connected mailbox has been neither reply-scanned nor touched by any reader for `staleMs`. The cloud's timer and the
 * heartbeat only scan then: while the laptop's scan runner (laptop-server/scan-runner.ts) keeps every mailbox current, a cloud call is
 * one tiny query. When the laptop is off the mailboxes go stale and the cloud takes over by itself. (`updatedAt` counts as "touched":
 * a mailbox that keeps failing records its error on every attempt, so two readers don't keep retrying it.)
 */
export async function replyScanStale(staleMs = 25 * 60_000, now = Date.now()): Promise<boolean> {
  const cutoff = new Date(now - staleMs);
  const one = await prisma.emailProviderAccount.findFirst({
    where: { status: 'CONNECTED', refreshTokenEnc: { not: null }, updatedAt: { lt: cutoff }, OR: [{ replyScanAt: null }, { replyScanAt: { lt: cutoff } }] },
    select: { id: true },
  });
  return !!one;
}
