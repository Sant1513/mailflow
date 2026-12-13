import { describe, expect, it } from 'vitest';
// @ts-expect-error plain JavaScript module of the laptop server, no type declarations
import { createErrorWatch } from '../../laptop-server/error-watch.mjs';

describe('sync error watch', () => {
  it('does not raise the alarm for one error counted when the other server restarted', () => {
    const w = createErrorWatch(4);
    expect(w.observe(5)).toMatchObject({ rose: false, failing: false }); // first look: nothing to compare with
    expect(w.observe(5).failing).toBe(false);
    expect(w.observe(6)).toMatchObject({ rose: true, streak: 1, failing: false }); // the link dropped
    expect(w.observe(6)).toMatchObject({ rose: false, streak: 0, failing: false }); // and recovered
    expect(w.observe(6).failing).toBe(false);
  });

  it('raises it when the count keeps rising, check after check', () => {
    const w = createErrorWatch(4);
    w.observe(10);
    expect(w.observe(11).failing).toBe(false);
    expect(w.observe(12).failing).toBe(false);
    expect(w.observe(13).failing).toBe(false);
    expect(w.observe(14)).toMatchObject({ rose: true, streak: 4, failing: true });
    expect(w.observe(15).failing).toBe(true); // keeps failing while it keeps rising
  });

  it('starts counting again from zero after a quiet check', () => {
    const w = createErrorWatch(3);
    w.observe(0);
    w.observe(1);
    w.observe(2);
    expect(w.observe(2).streak).toBe(0); // a quiet check ends the run
    expect(w.observe(3)).toMatchObject({ streak: 1, failing: false });
  });

  it('a count that drops (statistics reset after a restart of the database) is not a failure', () => {
    const w = createErrorWatch(2);
    w.observe(9);
    expect(w.observe(0)).toMatchObject({ rose: false, failing: false });
    expect(w.observe(1)).toMatchObject({ rose: true, streak: 1, failing: false });
  });
});
