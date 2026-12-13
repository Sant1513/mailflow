/**
 * Memory guards for the Recruiter Bulk Send sender.
 *
 * Building one email with a big attachment (a video) copies it several times (base64, line wrapping,
 * the upload encoding). With up to 50 messages out at once on the laptop, that could add up to
 * gigabytes at the same moment, and nothing was holding the videos kept between messages back
 * either. So:
 *  - ByteBudget limits how many attachment bytes are being built into emails at once. Small
 *    messages (no big attachment) never wait; a message bigger than the whole budget still runs,
 *    alone; and nobody waits longer than maxWaitMs (then it goes ahead rather than stall a send).
 *  - ByteLruCache keeps the most recently used videos, up to a byte limit, instead of every video
 *    since the server started.
 */

export class ByteBudget {
  private used = 0;
  private waiters: { bytes: number; go: () => void; timer?: ReturnType<typeof setTimeout> }[] = [];

  constructor(private readonly limitBytes: number) {}

  /** Runs `fn` once `bytes` fit in the budget (or after maxWaitMs); the bytes are released when `fn` settles. */
  async run<T>(bytes: number, fn: () => Promise<T>, opts: { maxWaitMs?: number } = {}): Promise<T> {
    const n = Math.max(0, Math.floor(bytes) || 0);
    await this.acquire(n, opts.maxWaitMs);
    try {
      return await fn();
    } finally {
      this.release(n);
    }
  }

  get inFlightBytes(): number {
    return this.used;
  }

  get waiting(): number {
    return this.waiters.length;
  }

  private fits(n: number): boolean {
    return n === 0 || this.used === 0 || this.used + n <= this.limitBytes;
  }

  private acquire(n: number, maxWaitMs?: number): Promise<void> {
    if (this.waiters.length === 0 && this.fits(n)) {
      this.used += n;
      return Promise.resolve();
    }
    return new Promise<void>((resolve) => {
      const waiter = { bytes: n, go: () => resolve(), timer: undefined as ReturnType<typeof setTimeout> | undefined };
      if (maxWaitMs !== undefined && maxWaitMs > 0) {
        waiter.timer = setTimeout(() => {
          const i = this.waiters.indexOf(waiter);
          if (i >= 0) this.waiters.splice(i, 1);
          this.used += n; // the budget is exceeded for a moment rather than stalling the send
          resolve();
        }, maxWaitMs);
        waiter.timer.unref?.();
      }
      this.waiters.push(waiter);
    });
  }

  private release(n: number): void {
    this.used = Math.max(0, this.used - n);
    while (this.waiters.length && this.fits(this.waiters[0]!.bytes)) {
      const w = this.waiters.shift()!;
      if (w.timer) clearTimeout(w.timer);
      this.used += w.bytes;
      w.go();
    }
  }
}

/** A cache of byte buffers that keeps the most recently used ones within a byte limit (the newest entry is always kept). */
export class ByteLruCache<V extends { length: number }> {
  private map = new Map<string, V>();
  private bytes = 0;

  constructor(private readonly maxBytes: number) {}

  get(key: string): V | undefined {
    const v = this.map.get(key);
    if (v === undefined) return undefined;
    this.map.delete(key);
    this.map.set(key, v); // most recently used goes last
    return v;
  }

  set(key: string, value: V): void {
    const old = this.map.get(key);
    if (old !== undefined) {
      this.bytes -= old.length;
      this.map.delete(key);
    }
    this.map.set(key, value);
    this.bytes += value.length;
    while (this.bytes > this.maxBytes && this.map.size > 1) {
      const oldest = this.map.keys().next().value as string;
      this.bytes -= this.map.get(oldest)!.length;
      this.map.delete(oldest);
    }
  }

  get size(): number {
    return this.map.size;
  }

  get totalBytes(): number {
    return this.bytes;
  }
}
