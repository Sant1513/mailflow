/**
 * A small in-process cache for slow lookups that many page views repeat (audit VIS-21, VIS-23):
 *  - an entry lives `ttlMs` (a function of the value, so "could not check" can be remembered for less time),
 *  - at most `max` entries are kept (oldest dropped), so a long-running server cannot grow without limit,
 *  - concurrent callers for the same key share one in-flight call (no pile-up of five 5-second DNS timeouts),
 *  - a call that throws is not cached.
 * It lives in one server process; after a restart, or on the other server, the first call is simply slow again.
 */
export type TtlCache<V> = {
  get(key: string, load: () => Promise<V>): Promise<V>;
  clear(): void;
  size(): number;
};

export function createTtlCache<V>(opts: { ttlMs: number | ((value: V) => number); max?: number; now?: () => number }): TtlCache<V> {
  const now = opts.now ?? Date.now;
  const max = opts.max ?? 200;
  const done = new Map<string, { value: V; expires: number }>();
  const inflight = new Map<string, Promise<V>>();
  const ttlOf = (v: V) => (typeof opts.ttlMs === 'function' ? opts.ttlMs(v) : opts.ttlMs);

  return {
    async get(key, load) {
      const hit = done.get(key);
      if (hit && hit.expires > now()) return hit.value;
      if (hit) done.delete(key);
      const running = inflight.get(key);
      if (running) return running;
      const p = load().then(
        (value) => {
          inflight.delete(key);
          const ttl = ttlOf(value);
          if (ttl > 0) {
            done.set(key, { value, expires: now() + ttl });
            while (done.size > max) done.delete(done.keys().next().value as string);
          }
          return value;
        },
        (err) => {
          inflight.delete(key);
          throw err;
        },
      );
      inflight.set(key, p);
      return p;
    },
    clear() {
      done.clear();
      inflight.clear();
    },
    size: () => done.size,
  };
}
