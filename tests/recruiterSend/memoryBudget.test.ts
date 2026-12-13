import { describe, expect, it } from 'vitest';
import { ByteBudget, ByteLruCache } from '@/lib/recruiterSend/memoryBudget';

const tick = () => new Promise((r) => setTimeout(r, 5));

describe('ByteBudget', () => {
  it('lets small work run at once and never waits for zero-byte work', async () => {
    const b = new ByteBudget(100);
    let running = 0;
    let peak = 0;
    const job = async () => { running++; peak = Math.max(peak, running); await tick(); running--; };
    await Promise.all([1, 2, 3, 4, 5].map(() => b.run(0, job)));
    expect(peak).toBe(5);
    expect(b.inFlightBytes).toBe(0);
  });

  it('keeps the bytes in flight within the limit and runs the rest as room frees up', async () => {
    const b = new ByteBudget(100);
    let peakBytes = 0;
    let done = 0;
    const job = async () => { peakBytes = Math.max(peakBytes, b.inFlightBytes); await tick(); done++; };
    await Promise.all(Array.from({ length: 10 }, () => b.run(40, job))); // two fit at a time (80 <= 100)
    expect(done).toBe(10);
    expect(peakBytes).toBeLessThanOrEqual(100);
    expect(b.inFlightBytes).toBe(0);
    expect(b.waiting).toBe(0);
  });

  it('runs a job bigger than the whole budget, alone', async () => {
    const b = new ByteBudget(100);
    const order: string[] = [];
    const big = b.run(500, async () => { order.push('big-start'); await tick(); order.push('big-end'); });
    const small = b.run(10, async () => { order.push('small'); });
    await Promise.all([big, small]);
    expect(order).toEqual(['big-start', 'big-end', 'small']);
  });

  it('releases the bytes when the work throws', async () => {
    const b = new ByteBudget(100);
    await expect(b.run(60, async () => { throw new Error('boom'); })).rejects.toThrow('boom');
    expect(b.inFlightBytes).toBe(0);
    await b.run(100, async () => undefined);
  });

  it('goes ahead after maxWaitMs instead of stalling', async () => {
    const b = new ByteBudget(100);
    let release!: () => void;
    const holder = b.run(100, () => new Promise<void>((r) => { release = r; }));
    const started = Date.now();
    await b.run(50, async () => undefined, { maxWaitMs: 30 });
    expect(Date.now() - started).toBeGreaterThanOrEqual(25);
    release();
    await holder;
    expect(b.inFlightBytes).toBe(0);
    expect(b.waiting).toBe(0);
  });
});

describe('ByteLruCache', () => {
  const buf = (n: number) => Buffer.alloc(n);

  it('keeps the most recently used entries within the byte limit', () => {
    const c = new ByteLruCache<Buffer>(100);
    c.set('a', buf(40));
    c.set('b', buf(40));
    expect(c.get('a')).toBeDefined(); // a is now the most recently used
    c.set('c', buf(40)); // over the limit: b (least recently used) goes
    expect(c.get('b')).toBeUndefined();
    expect(c.get('a')).toBeDefined();
    expect(c.get('c')).toBeDefined();
    expect(c.totalBytes).toBe(80);
  });

  it('always keeps the newest entry, even when it alone is over the limit', () => {
    const c = new ByteLruCache<Buffer>(100);
    c.set('a', buf(30));
    c.set('big', buf(500));
    expect(c.size).toBe(1);
    expect(c.get('big')).toBeDefined();
    expect(c.totalBytes).toBe(500);
  });

  it('replacing an entry does not double count it', () => {
    const c = new ByteLruCache<Buffer>(100);
    c.set('a', buf(40));
    c.set('a', buf(60));
    expect(c.totalBytes).toBe(60);
    expect(c.size).toBe(1);
  });
});
