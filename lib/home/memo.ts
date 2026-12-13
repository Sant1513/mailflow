/**
 * A tiny in-process cache for the heavy Home aggregates (a pass over a month of sends takes seconds on the real data).
 * Same key within `ttlMs` → the same answer, and two people asking at the same moment share one query. A failed query is
 * never kept. The page prints the time the numbers were computed, so a cached answer is never passed off as live.
 * Per process: a restart or a second server starts empty, which only costs one slow load.
 */
const store = new Map<string, { at: number; value: Promise<unknown> }>();
const MAX_ENTRIES = 200;

export function memo<T>(key: string, ttlMs: number, fn: () => Promise<T>, now = Date.now()): Promise<T> {
  const hit = store.get(key);
  if (hit && now - hit.at < ttlMs) return hit.value as Promise<T>;
  const value = fn();
  store.set(key, { at: now, value });
  value.catch(() => {
    if (store.get(key)?.value === value) store.delete(key);
  });
  if (store.size > MAX_ENTRIES) {
    for (const [k, v] of store) {
      if (now - v.at >= ttlMs || store.size > MAX_ENTRIES) store.delete(k);
      if (store.size <= MAX_ENTRIES * 0.8) break;
    }
  }
  return value;
}

/** Test hook. */
export function clearMemo(): void {
  store.clear();
}
