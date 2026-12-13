import { prisma } from '@/lib/db/client';

/**
 * User.lastSeenAt (dashboard audit ADM-09): the last time a person made an authenticated request.
 *
 * `lastLoginAt` is written at sign-in only and a database session lasts about 30 days, so "Active users (7 d)"
 * read 0 while two people were working every day. This is written from the one place identity is derived
 * (lib/auth/session.ts), at most once every 5 minutes per person: a process remembers when it last wrote, and the
 * UPDATE itself only matches a row that is older than that, so several server processes cost one write, not several.
 * Never throws, never waits for the database, never counts a Super Admin's "view as" target (userId is the real person).
 */
export const LAST_SEEN_EVERY_MS = 5 * 60_000;

const wrote = new Map<string, number>();
let warned = false;

export function touchLastSeen(userId: string, now: number = Date.now()): void {
  try {
    const before = wrote.get(userId);
    if (before !== undefined && now - before < LAST_SEEN_EVERY_MS) return;
    if (wrote.size > 5000) wrote.clear();
    wrote.set(userId, now);
    void Promise.resolve(
      prisma.user.updateMany({
        where: { id: userId, OR: [{ lastSeenAt: null }, { lastSeenAt: { lt: new Date(now - LAST_SEEN_EVERY_MS) } }] },
        data: { lastSeenAt: new Date(now) },
      }),
    ).catch((err: unknown) => {
      // Once, so a database that does not have the column yet (migration not applied) does not fill the log.
      if (!warned) {
        warned = true;
        console.error('[lastSeen] could not record the visit (is the lastSeenAt migration applied?)', err instanceof Error ? err.message : err);
      }
    });
  } catch {
    /* bookkeeping must never break a request */
  }
}

/** For tests: forget what this process has written. */
export function resetLastSeenForTests(): void {
  wrote.clear();
  warned = false;
}
