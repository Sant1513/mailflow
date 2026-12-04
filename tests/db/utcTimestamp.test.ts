import { describe, expect, it } from 'vitest';
import { utcTimestamp } from '@/lib/db/utcTimestamp';

describe('utcTimestamp', () => {
  it('binds the Date as timestamptz and reads it back as the UTC wall-clock the columns store', () => {
    const d = new Date('2026-11-27T11:49:53.626Z');
    const q = utcTimestamp(d);
    expect(q.text).toBe("($1::timestamptz AT TIME ZONE 'UTC')");
    expect(q.values).toEqual([d]);
  });
});
