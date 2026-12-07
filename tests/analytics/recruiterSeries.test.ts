import { beforeEach, describe, expect, it, vi } from 'vitest';

const queryRaw = vi.hoisted(() => vi.fn());
vi.mock('@/lib/db/client', () => ({ prisma: { $queryRaw: queryRaw } }));

import { recruiterSentByDay } from '@/lib/analytics/metrics';

/** The dashboard chart's Recruiter colours: recruiters emailed per India-time day, first sends apart from follow-ups. */
describe('recruiterSentByDay', () => {
  beforeEach(() => queryRaw.mockReset());
  const now = new Date('2026-12-04T10:00:00Z'); // 15:30 IST on 4 Dec

  it('zero-fills every day of the window and splits first sends from follow-ups', async () => {
    queryRaw.mockResolvedValue([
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
    queryRaw.mockResolvedValue([
      { day: '2026-11-27', follow_up: false, n: 5 }, // after "now minus 7 days" but before the first bar's day
      { day: '2026-12-01', follow_up: false, n: 3 },
    ]);
    const r = await recruiterSentByDay({ workspaceId: 'w1' }, 7, now);
    expect(r.sends).toBe(8);
    expect(r.sendsByDay.reduce((a, p) => a + p.value, 0)).toBe(3);
  });

  it('is empty, not an error, when nothing went out', async () => {
    queryRaw.mockResolvedValue([]);
    const r = await recruiterSentByDay({ workspaceId: 'w1' }, 30, now);
    expect(r.sends + r.followUps).toBe(0);
    expect(r.sendsByDay).toHaveLength(30);
  });

  it('asks for the workspace, or for the whole organization, and never mixes them', async () => {
    queryRaw.mockResolvedValue([]);
    await recruiterSentByDay({ workspaceId: 'w1' }, 7, now);
    const ws = queryRaw.mock.calls[0]![1] as { text: string; values: unknown[] };
    expect(ws.text).toContain('"workspaceId"');
    expect(ws.values).toEqual(['w1']);
    await recruiterSentByDay({ organizationId: 'o1' }, 7, now);
    const org = queryRaw.mock.calls[1]![1] as { text: string; values: unknown[] };
    expect(org.text).toContain('"organizationId"');
    expect(org.values).toEqual(['o1']);
  });

  it('binds the window as UTC wall-clock (a bare Date shifts by the database zone)', async () => {
    queryRaw.mockResolvedValue([]);
    await recruiterSentByDay({ workspaceId: 'w1' }, 7, now);
    const sql = (queryRaw.mock.calls[0]![0] as string[]).join('?');
    expect(sql).toContain("AT TIME ZONE 'UTC') AT TIME ZONE 'Asia/Kolkata'");
    const since = queryRaw.mock.calls[0]![2] as { text: string };
    expect(since.text).toBe("($1::timestamptz AT TIME ZONE 'UTC')");
  });
});
