import { describe, expect, it } from 'vitest';
// @ts-expect-error plain JavaScript module of the laptop server, no type declarations
import * as S from '../../laptop-server/schedule.mjs';

type Job = { name: string; path: string; everyMin?: number; dailyAt?: number[]; weekday?: number; windowUtc?: number[][] };
const JOBS: Job[] = S.JOBS;
const isDue: (job: Job, last: number | undefined, now: number) => boolean = S.isDue;
const job = (name: string): Job => {
  const j = JOBS.find((x) => x.name === name);
  if (!j) throw new Error(`no job ${name}`);
  return j;
};
const at = (iso: string) => Date.parse(iso);
const MIN = 60_000;

describe('job schedule: the existing rules are unchanged', () => {
  it('runs an every-N-minutes job when it has never run, and again only after N minutes (5 s of slack)', () => {
    const j = job('reply-scan'); // every 10 minutes
    const now = at('2026-12-14T10:00:00Z');
    expect(isDue(j, undefined, now)).toBe(true);
    expect(isDue(j, now - 9 * MIN, now)).toBe(false);
    expect(isDue(j, now - 10 * MIN + 5_000, now)).toBe(true);
  });

  it('runs a daily job once a day at its time, never twice, and catches up for up to 12 hours', () => {
    const j = job('sla-check'); // 08:00
    expect(isDue(j, at('2026-12-13T08:00:10Z'), at('2026-12-14T07:59:00Z'))).toBe(false); // not yet: yesterday's run still counts
    expect(isDue(j, undefined, at('2026-12-14T08:00:20Z'))).toBe(true); // never ran, its time has just passed
    expect(isDue(j, at('2026-12-13T08:00:10Z'), at('2026-12-14T08:00:20Z'))).toBe(true);
    expect(isDue(j, at('2026-12-14T08:00:20Z'), at('2026-12-14T09:30:00Z'))).toBe(false); // already ran today
    // the laptop was off at 08:00 and is back at 15:00: still runs (7 hours late)
    expect(isDue(j, at('2026-12-13T08:00:10Z'), at('2026-12-14T15:00:00Z'))).toBe(true);
    // back at 21:00 (13 hours late): skipped
    expect(isDue(j, at('2026-12-13T08:00:10Z'), at('2026-12-14T21:00:00Z'))).toBe(false);
  });

  it('runs the weekly report on Mondays only', () => {
    const j = job('weekly-report'); // Mondays 03:30
    expect(new Date('2026-12-14T00:00:00Z').getUTCDay()).toBe(1); // 14 Dec 2026 is a Monday
    expect(isDue(j, at('2026-12-07T03:30:10Z'), at('2026-12-14T03:31:00Z'))).toBe(true);
    expect(isDue(j, at('2026-12-14T03:31:00Z'), at('2026-12-14T03:32:00Z'))).toBe(false);
    expect(isDue(j, at('2026-12-14T03:31:00Z'), at('2026-12-15T03:31:00Z'))).toBe(false); // Tuesday
  });
});

describe('job schedule: the two report jobs (dashboard audit package E)', () => {
  const digest = job('deliverability-digest');
  const exceptions = job('exceptions-report');

  it('are in the list, with the endpoints that exist', () => {
    expect(digest.path).toBe('/api/cron/deliverability-digest');
    expect(exceptions.path).toBe('/api/cron/exceptions-report');
    expect(digest.everyMin).toBe(30);
    expect(exceptions.everyMin).toBe(30);
  });

  it('never run outside their morning window, even when they have never run', () => {
    for (const j of [digest, exceptions]) {
      expect(isDue(j, undefined, at('2026-12-14T00:00:00Z'))).toBe(false); // midnight UTC = 05:30 IST
      expect(isDue(j, undefined, at('2026-12-14T02:59:00Z'))).toBe(false); // before 08:30 IST
      expect(isDue(j, undefined, at('2026-12-14T09:00:00Z'))).toBe(false); // after the window
      expect(isDue(j, undefined, at('2026-12-14T21:00:00Z'))).toBe(false); // night
    }
  });

  it('start when the window opens (08:30 IST for the digest, 08:45 IST for the exceptions report)', () => {
    expect(isDue(digest, at('2026-12-13T08:30:00Z'), at('2026-12-14T03:00:00Z'))).toBe(true);
    expect(isDue(digest, at('2026-12-13T08:30:00Z'), at('2026-12-14T02:59:40Z'))).toBe(false);
    expect(isDue(exceptions, at('2026-12-13T08:45:00Z'), at('2026-12-14T03:15:00Z'))).toBe(true);
    expect(isDue(exceptions, at('2026-12-13T08:45:00Z'), at('2026-12-14T03:14:40Z'))).toBe(false);
  });

  it('are called every 30 minutes, not more often', () => {
    const run = at('2026-12-14T03:00:05Z');
    expect(isDue(digest, run, run + 29 * MIN)).toBe(false);
    expect(isDue(digest, run, run + 30 * MIN - 5_000)).toBe(true);
  });

  it('over a whole day with the 20 second tick: 12 calls each, all inside the window, the last one at the end of the morning', () => {
    for (const [j, startHm, endHm] of [[digest, '03:00', '08:35'], [exceptions, '03:15', '08:50']] as const) {
      let last: number | undefined; // yesterday's run does not matter: it is far outside the window
      const runs: number[] = [];
      for (let t = at('2026-12-14T00:00:00Z'); t < at('2026-12-15T00:00:00Z'); t += 20_000) {
        if (isDue(j, last, t)) { last = t; runs.push(t); }
      }
      const hm = (ms: number) => new Date(ms).toISOString().slice(11, 16);
      expect(runs.length).toBe(12);
      expect(hm(runs[0]!) >= startHm).toBe(true);
      expect(hm(runs[runs.length - 1]!) <= endHm).toBe(true);
      expect(hm(runs[runs.length - 1]!) >= '08:25').toBe(true); // the last slot of the morning is not lost to drift
    }
  });

  it('a laptop restarted in the middle of the window does not call twice in a row', () => {
    const lastRun = at('2026-12-14T05:00:10Z'); // kept in the state file across the restart
    expect(isDue(digest, lastRun, at('2026-12-14T05:05:00Z'))).toBe(false);
    expect(isDue(digest, lastRun, at('2026-12-14T05:30:20Z'))).toBe(true);
  });
});

describe('job schedule: the job list itself', () => {
  it('has unique job names and every path is a cron endpoint', () => {
    const names = JOBS.map((j) => j.name);
    expect(new Set(names).size).toBe(names.length);
    for (const j of JOBS) {
      expect(j.path.startsWith('/api/cron/')).toBe(true);
      expect(Boolean(j.everyMin) !== Boolean(j.dailyAt)).toBe(true); // exactly one kind of schedule
      if (j.windowUtc) expect(j.everyMin).toBeTruthy(); // a window only makes sense for an every-N-minutes job
    }
  });
});
