/**
 * Tells a sync that is really failing from a connection that merely dropped.
 *
 * The follower's error counter (apply errors + table-copy errors) goes up by one every time the link to the other
 * server is cut, for example when that server restarts, and then the sync recovers by itself. A real problem (a
 * change that cannot be applied, a copy that keeps failing) makes the count rise again and again, check after check.
 * So: report "failing" only after the count has risen on `needed` checks in a row.
 */
export function createErrorWatch(needed = 4) {
  let last = null;
  let streak = 0;
  return {
    /** @param {number} count the follower's current error count */
    observe(count) {
      const rose = last !== null && count > last;
      last = count;
      streak = rose ? streak + 1 : 0;
      return { rose, streak, failing: streak >= needed };
    },
  };
}
