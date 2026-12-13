import { describe, expect, it } from 'vitest';
import { createTtlCache } from '@/lib/cache/ttl';

describe('createTtlCache', () => {
  it('calls the loader once while an entry is fresh, again after it expires', async () => {
    let t = 1000;
    let calls = 0;
    const c = createTtlCache<number>({ ttlMs: 100, now: () => t });
    const load = async () => ++calls;
    expect(await c.get('a', load)).toBe(1);
    expect(await c.get('a', load)).toBe(1);
    t += 101;
    expect(await c.get('a', load)).toBe(2);
  });

  it('shares one in-flight call between concurrent callers', async () => {
    let calls = 0;
    const c = createTtlCache<string>({ ttlMs: 1000 });
    const load = () => new Promise<string>((r) => setTimeout(() => r(`v${++calls}`), 10));
    const out = await Promise.all([c.get('k', load), c.get('k', load), c.get('k', load)]);
    expect(out).toEqual(['v1', 'v1', 'v1']);
    expect(calls).toBe(1);
  });

  it('does not cache a failure', async () => {
    const c = createTtlCache<number>({ ttlMs: 1000 });
    await expect(c.get('x', async () => { throw new Error('boom'); })).rejects.toThrow('boom');
    expect(await c.get('x', async () => 7)).toBe(7);
  });

  it('can remember a value for less time (or not at all) depending on the value', async () => {
    let t = 0;
    let calls = 0;
    const c = createTtlCache<{ ok: boolean }>({ ttlMs: (v) => (v.ok ? 1000 : 0), now: () => t });
    await c.get('d', async () => (calls++, { ok: false }));
    await c.get('d', async () => (calls++, { ok: false }));
    expect(calls).toBe(2); // a failed check is retried at once
    await c.get('e', async () => (calls++, { ok: true }));
    await c.get('e', async () => (calls++, { ok: true }));
    expect(calls).toBe(3);
  });

  it('keeps at most `max` entries, dropping the oldest', async () => {
    const c = createTtlCache<number>({ ttlMs: 1000, max: 2 });
    await c.get('a', async () => 1);
    await c.get('b', async () => 2);
    await c.get('c', async () => 3);
    expect(c.size()).toBe(2);
    let reloaded = false;
    await c.get('a', async () => ((reloaded = true), 1));
    expect(reloaded).toBe(true);
  });
});
