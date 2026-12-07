import { beforeEach, describe, expect, it, vi } from 'vitest';

const queryRaw = vi.hoisted(() => vi.fn());
vi.mock('@/lib/db/client', () => ({ prisma: { $queryRaw: queryRaw } }));

import { recruiterSentByDay } from '@/lib/analytics/metrics';

/** The dashboard chart's Recruiter colours: recruiters emailed per India-time day, first sends apart from follow-ups. */
/** Answer the two queries the series asks: per-day email counts, and the different-people counts (GROUPING SETS). */
const answer = (emails: unknown[], detail: unknown[] = []) =>
  queryRaw.mockImplementation(async (strings: string[]) => (strings.join('?').includes('GROUPING SETS') ? detail : emails));

describe('recruiterSentByDay', () => {
  beforeEach(() => {
    queryRaw.mockReset(); // (not returned: a function returned from beforeEach is run as a teardown)
  });
  const now = new Date('2026-12-04T10:00:00Z'); // 15:30 IST on 4 Dec

  it('zero-fills every day of the window and splits first sends from follow-ups', async () => {
    answer([
      { day: '2026-12-03', follow_up: false, n: 250 },
      { day: '2026-12-03', follow_up: true, n: 40 },
      { day: '2026-12-04', follow_up: false, n: BigInt(10) }, // Postgres may hand back a bigint
    ]);
    const r = await recruiterSentByDay({ workspaceId: 'w1' }, 7, now);
    expect(r.sendsByDay.map((p) => p.day)).toEqual(['2026-11-28', '2026-11-29', '2026-11-30', '2026-12-01', '2026-12-02', '2026-12-03', '2026-12-04']);
    expect(r.sendsByDay.map((p) => p.value)).toEqual([0, 0, 0, 0, 0, 250, 10]);
    expect(r.followUpsByDay.map((p) => p.value)).toEqual([0, 0, 0, 0, 0, 40, 0]);
    expect(r.sends).toBe(260);
    expect(r.followUps).toBe(40);
  });

  it('counts the partial first day in the totals (what the list opens) but not as a bar', async () => {
    answer([
      { day: '2026-11-27', follow_up: false, n: 5 }, // after "now minus 7 days" but before the first bar's day
      { day: '2026-12-01', follow_up: false, n: 3 },
    ]);
    const r = await recruiterSentByDay({ workspaceId: 'w1' }, 7, now);
    expect(r.sends).toBe(8);
    expect(r.sendsByDay.reduce((a, p) => a + p.value, 0)).toBe(3);
  });

  it('is empty, not an error, when nothing went out', async () => {
    answer([]);
    const r = await recruiterSentByDay({ workspaceId: 'w1' }, 30, now);
    expect(r.sends + r.followUps).toBe(0);
    expect(r.sendsByDay).toHaveLength(30);
  });

  it('asks for the workspace, or for the whole organization, and never mixes them', async () => {
    answer([]);
    await recruiterSentByDay({ workspaceId: 'w1' }, 7, now);
    const ws = queryRaw.mock.calls[0]![1] as { text: string; values: unknown[] };
    expect(ws.text).toContain('"workspaceId"');
    expect(ws.values).toEqual(['w1']);
    queryRaw.mockClear();
    await recruiterSentByDay({ organizationId: 'o1' }, 7, now);
    const org = queryRaw.mock.calls[0]![1] as { text: string; values: unknown[] };
    expect(org.text).toContain('"organizationId"');
    expect(org.values).toEqual(['o1']);
  });

  it('binds the window as UTC wall-clock (a bare Date shifts by the database zone)', async () => {
    answer([]);
    await recruiterSentByDay({ workspaceId: 'w1' }, 7, now);
    const sql = (queryRaw.mock.calls[0]![0] as string[]).join('?');
    expect(sql).toContain("AT TIME ZONE 'UTC') AT TIME ZONE 'Asia/Kolkata'");
    const since = queryRaw.mock.calls[0]![2] as { text: string };
    expect(since.text).toBe("($1::timestamptz AT TIME ZONE 'UTC')");
  });

  it('reads how many different recruiters and sends are behind each bar and the whole window', async () => {
    // 7 days ending 4 Dec: bars 28 Nov .. 4 Dec, one day each. bucket = days since 28 Nov. bucket null = whole window.
    answer(
      [],
      [
        { bucket: 5, follow_up: false, people: 240, refs: 2 }, // 3 Dec
        { bucket: 6, follow_up: false, people: BigInt(10), refs: 1 }, // 4 Dec (bigint tolerated)
        { bucket: null, follow_up: false, people: 245, refs: 3 }, // 245 people overall: one was emailed on both days
        { bucket: 5, follow_up: true, people: 40, refs: 1 },
        { bucket: null, follow_up: true, people: 40, refs: 1 },
        { bucket: -1, follow_up: false, people: 9, refs: 1 }, // the partial day before the first bar: no bar, no crash
      ]
    );
    const r = await recruiterSentByDay({ workspaceId: 'w1' }, 7, now);
    expect(r.sendsDetail!.byBar).toEqual({ '2026-12-03': { people: 240, refs: 2 }, '2026-12-04': { people: 10, refs: 1 } });
    expect(r.sendsDetail!.total).toEqual({ people: 245, refs: 3 });
    expect(r.followUpsDetail!.byBar).toEqual({ '2026-12-03': { people: 40, refs: 1 } });
    expect(r.followUpsDetail!.total).toEqual({ people: 40, refs: 1 });
  });

  it('keys a long window\'s bars by the first day of each week (bucket * 7 days from the first day shown)', async () => {
    answer([], [{ bucket: 1, follow_up: false, people: 7, refs: 2 }]);
    const r = await recruiterSentByDay({ workspaceId: 'w1' }, 30, now); // first day 5 Nov
    expect(Object.keys(r.sendsDetail!.byBar)).toEqual(['2026-11-12']);
    const sql = (queryRaw.mock.calls.find((c) => (c[0] as string[]).join('?').includes('GROUPING SETS'))![0] as string[]).join('?');
    expect(sql).toContain("IN ('SENT', 'BOUNCED')"); // the same recruiters the drill list opens
  });

  it('counts only emails that went out, in this workspace or organization, with the window bound as UTC', async () => {
    answer([], []);
    await recruiterSentByDay({ organizationId: 'o1' }, 7, now);
    const call = queryRaw.mock.calls.find((c) => (c[0] as string[]).join('?').includes('GROUPING SETS'))!;
    const sql = (call[0] as string[]).join('?');
    const owner = call.find((v) => typeof (v as { text?: string })?.text === 'string' && (v as { text: string }).text.includes('"organizationId"')) as { text: string; values: unknown[] } | undefined;
    expect(owner?.values).toEqual(['o1']);
    expect(sql).toContain("g.\"status\" = 'SENT'");
    expect(sql).toContain("AT TIME ZONE 'UTC') AT TIME ZONE 'Asia/Kolkata'");
    expect(call.some((v) => (v as { text?: string })?.text === "($1::timestamptz AT TIME ZONE 'UTC')")).toBe(true);
  });

  it('still shows the bars and totals when the people counts cannot be read', async () => {
    const err = vi.spyOn(console, 'error').mockImplementation(() => {});
    queryRaw.mockImplementation(async (strings: string[]) => {
      if (strings.join('?').includes('GROUPING SETS')) throw new Error('boom');
      return [{ day: '2026-12-04', follow_up: false, n: 7 }];
    });
    const r = await recruiterSentByDay({ workspaceId: 'w1' }, 7, now);
    expect(r.sends).toBe(7);
    expect(r.sendsDetail).toBeUndefined();
    expect(r.followUpsDetail).toBeUndefined();
    err.mockRestore();
  });
});
