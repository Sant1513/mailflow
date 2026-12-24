import { describe, expect, it } from 'vitest';
import { buildEtlRca, dayNum, istDay, parseSheetDate, REQUIRED_HEADERS, TabError, type DayRecord, type Grid } from '@/lib/placementReports/etlRca/build';

/** Small grids in the shape Google Sheets returns: header row first, every cell text. */
const NOW = new Date('2026-12-24T06:00:00Z'); // 24 Dec 2026 11:30 in India

const grid = (headers: readonly string[], rows: Record<string, string>[]): Grid => [[...headers], ...rows.map((r) => headers.map((h) => r[h] ?? ''))];
const etlRow = (o: Record<string, string>): Record<string, string> => ({
  'Epu ID': '1', Course: 'MERN-1', 'Date Of Clearance': 'Tue, May 19, 2026', 'Pap Flag': 'Opportunity', Subrole: 'IIT', Persona: 'Working', 'Tech Stack': 'MERN',
  'Total Recommendations': '100', 'Current Month Recommendations': '10', 'Last Month Recommendations': '12', 'Last 2 Months Recommendations': '20',
  'Total Opt Ins': '40', 'Current Month Opt Ins': '2', 'Last Month Opt Ins': '3', 'Last 2 Months Opt Ins': '4', 'Total Opt In Percentage': '40',
  'Total Opportunities': '5', 'Current Month Opportunities': '1', 'Last Month Opportunities': '1', 'Last 2 Months Opportunities': '2',
  'Total Interviews': '3', 'Current Month Interviews': '0', 'Last Month Interviews': '1', 'Last 2 Months Interviews': '1',
  'Last 30 Days Opt Ins': '2', 'Last 30 Days Opportunities': '1', 'Last 30 Days Interviews': '0', ...o,
});
const tabs = (etl: Record<string, string>[], extra: Partial<{ raw: Record<string, string>[]; iit: Record<string, string>[]; tickets: Record<string, string>[] }> = {}) => ({
  etl: grid(REQUIRED_HEADERS.etl, etl),
  raw: grid(REQUIRED_HEADERS.raw, extra.raw ?? []),
  iit: grid(REQUIRED_HEADERS.iit, extra.iit ?? []),
  tickets: grid(REQUIRED_HEADERS.tickets, extra.tickets ?? []),
});

describe('dates', () => {
  it('reads the sheet dates and today in India', () => {
    expect(parseSheetDate('Tue, May 19, 2026')).toBe(dayNum('2026-05-19'));
    expect(parseSheetDate('Wed, June 3, 2026, 18:12')).toBe(dayNum('2026-06-03'));
    expect(parseSheetDate('Fri, September 4, 2026')).toBe(dayNum('2026-09-04'));
    expect(parseSheetDate('')).toBeNull();
    expect(parseSheetDate('not a date')).toBeNull();
    expect(istDay(new Date('2026-12-23T20:00:00Z'))).toBe('2026-12-24');
    expect(istDay(new Date('2026-12-23T18:00:00Z'))).toBe('2026-12-23');
  });
});

describe('the students', () => {
  it('one student per username and course; rows with no stack or a broken stack are left out', () => {
    const { data } = buildEtlRca(
      tabs([etlRow({ Username: 'a' }), etlRow({ Username: 'a' }), etlRow({ Username: 'a', Course: 'PM-2' }), etlRow({ Username: 'b', 'Tech Stack': '#REF!' }), etlRow({ Username: 'c', 'Tech Stack': '' }), etlRow({ Username: '' })]),
      [], NOW,
    );
    expect(data.students.map((s) => `${s.u}|${s.course}`)).toEqual(['a|MERN-1', 'a|PM-2']);
    expect(data.asOf).toBe('2026-12-24');
  });

  it('counts, windows, tenure and the risk tier follow the sheet (cleared on 5 Oct, so not in the pool for the whole of October and November)', () => {
    const { data } = buildEtlRca(
      tabs([
        etlRow({ Username: 'old', 'Date Of Clearance': 'Mon, Oct 5, 2026', 'Pap Flag': 'Assurance', 'Current Month Recommendations': '2', 'Total Interviews': '12', 'Total Opt In Percentage': '60' }),
        etlRow({ Username: 'new', 'Date Of Clearance': 'Sun, Dec 20, 2026', 'Current Month Recommendations': '0' }),
      ]),
      [], NOW,
    );
    const [old, fresh] = data.students;
    expect(old).toMatchObject({ days: 80, tenure: '31-90d', e30: 1, e7: 1, e14: 1, ed: 1, e1: 1, e2: 0, recd: 2, intt: 12, tier: 'Red' });
    expect(fresh).toMatchObject({ days: 4, tenure: '0-30d', e30: 0, e7: 0, e14: 0, ed: 0, tier: 'Watch' });
  });

  it('joins the profile tags, last active date and tickets by username', () => {
    const { data } = buildEtlRca(
      tabs([etlRow({ Username: 'a' })], {
        raw: [{ 'Student Code': 'a', Zones: 'South', notice_period: '60', 'Experience Bucket': 'Fresher', 'Salary Bucket': '0–3 LPA', 'Employability Score': '70', 'Recruiter Shortlist?': 'Yes' }],
        iit: [{ username: 'a', last_active_at: 'Wed, Dec 16, 2026, 09:16', section_name: 'MERN-1 x', placement_status: 'available' }],
        tickets: [{ StudentCode: 'a', SupportCategory: 'ESCALATIONS' }, { StudentCode: 'a', SupportCategory: 'OTHERS' }],
      }),
      [], NOW,
    );
    expect(data.students[0]).toMatchObject({ zone: 'South', notice: '31-60 days', exp: 'Fresher', ctc: '0–3 LPA', emp: 70, rs: 'Yes', idle: 8, idleB: '8-14 days', tix: 2, esc: 1 });
  });

  it('a student with no profile is "Not profiled" and "Not assessed"', () => {
    const { data } = buildEtlRca(tabs([etlRow({ Username: 'a', Persona: '' })]), [], NOW);
    expect(data.students[0]).toMatchObject({ persona: 'Not profiled', exp: 'Not profiled', zone: 'Not profiled', rs: 'Not assessed', notice: 'Not profiled', emp: null, idle: null, idleB: 'Not tracked' });
  });
});

describe('placement outcomes', () => {
  it('lists placed and verbally placed students with company, CTC, offer date and time to offer', () => {
    const { data } = buildEtlRca(
      tabs([etlRow({ Username: 'a' })], {
        iit: [
          { username: 'p1', section_name: 'PM-1 PM', tech_stack: 'pm', subrole: 'IIT', placement_status: 'placed', company_name: 'right2vote_infotech', ctc: '5', verbal_offer_date: 'Mon, Nov 16, 2026, 05:52', date_of_clearance: 'Mon, Aug 3, 2026', position_created_by: 'Asha', isa_status: 'no_revenue' },
          { username: 'p2', section_name: 'PM-1 PM', tech_stack: 'PM', placement_status: 'verballyplaced', company_name: '', ctc: '0', isa_status: 'only_intern' },
          { username: 'p3', section_name: 'PM-1 PM', tech_stack: 'PM', placement_status: 'available' },
        ],
      }),
      [], NOW,
    );
    expect(data.iit).toHaveLength(3);
    expect(data.placed).toHaveLength(2);
    expect(data.placed[0]).toMatchObject({ u: 'p1', stack: 'PM', company: 'Right2Vote Infotech', ctc: 5, offer: '2026-11-16', ttp: 105, owner: 'Asha', type: 'Full time', status: 'Placed' });
    expect(data.placed[1]).toMatchObject({ company: 'Not recorded', ctc: null, owner: 'Not recorded', type: 'Internship', status: 'Verbal offer' });
  });
});

describe('a missing or renamed column', () => {
  it('is an error that names the tab and the column', () => {
    const t = tabs([etlRow({ Username: 'a' })]);
    t.etl[0] = t.etl[0]!.map((h) => (h === 'Pap Flag' ? 'PAP' : h));
    expect(() => buildEtlRca(t, [], NOW)).toThrow(TabError);
    expect(() => buildEtlRca(t, [], NOW)).toThrow(/"ETL RCA" tab has no column headed "Pap Flag"/);
  });
});

describe('the daily history', () => {
  const day = (iso: string, rec: Record<string, [number, number, number, number, number]>): { day: string; data: DayRecord } => ({ day: iso, data: rec });

  it("today's record holds each student's totals and tier", () => {
    const { today } = buildEtlRca(tabs([etlRow({ Username: 'a' })]), [], NOW);
    expect(today.a).toEqual([100, 40, 5, 3, 0]);
  });

  it('with no history there are no week-on-week fields and the history is empty', () => {
    const { data } = buildEtlRca(tabs([etlRow({ Username: 'a' })]), [], NOW);
    expect(data.meta.historyDays).toBe(0);
    expect(data.students[0]!.rec7).toBeUndefined();
    expect(data.weekly).toEqual([]);
  });

  it('7 and 14-day figures, last opportunity or interview, tier changes and weekly activity are differences between days', () => {
    const history = [
      day('2026-12-08', { a: [60, 30, 3, 2, 0], gone: [1, 1, 1, 1, 0] }),
      day('2026-12-15', { a: [90, 38, 4, 3, 0], gone: [1, 1, 1, 1, 0] }),
      day('2026-12-17', { a: [92, 39, 4, 3, 0], gone: [1, 1, 1, 1, 0] }),
      day('2026-12-22', { a: [98, 40, 5, 3, 1] }),
    ];
    const { data } = buildEtlRca(tabs([etlRow({ Username: 'a' }), etlRow({ Username: 'n', Course: 'X' })]), history, NOW);
    const a = data.students.find((s) => s.u === 'a')!;
    // totals now: 100 / 40 / 5 / 3. A week ago (17 Dec): 92 / 39 / 4 / 3. Two weeks ago (10 Dec, nearest record 8 Dec): 60 / 30 / 3 / 2.
    expect(a).toMatchObject({ rec7: 8, opt7: 1, opp7: 1, int7: 0, rec14: 40, opt14: 10, opp14: 2, int14: 1, rec7p: 32 });
    expect(a.dOpp).toBe(2); // the opportunity total rose on 22 Dec
    expect(a.dInt).toBe(9); // the interview total last rose on 15 Dec
    expect(a.dAny).toBe(2);
    expect(a.gapB).toBe('0-7 days');
    expect(a.tierPrev).toBe('Watch');
    expect(data.meta).toMatchObject({ historyFrom: '2026-12-08', historyDays: 16, weekFrom: '2026-12-18', exited7: 1, entered7: 1 });
    const n = data.students.find((s) => s.u === 'n')!;
    expect(n.newWeek).toBe(1);
    expect(data.weeks).toHaveLength(6);
    expect(data.weeks[5]).toEqual({ start: '2026-12-18', end: '2026-12-24' });
    const wk = data.weekly.filter((w) => w.stack === 'MERN');
    expect(wk.reduce((t, w) => t + w.rec, 0)).toBeGreaterThan(0);
  });

  it('a tier that went up since a week ago is flagged, one that came down too', () => {
    const history = [day('2026-12-10', { a: [100, 40, 5, 3, 1], b: [100, 40, 5, 3, 0] }), day('2026-12-17', { a: [100, 40, 5, 3, 1], b: [100, 40, 5, 3, 0] })];
    const rows = [
      etlRow({ Username: 'a' }), // Watch now, was Amber: down
      etlRow({ Username: 'b', 'Pap Flag': 'Assurance', 'Total Interviews': '12', 'Date Of Clearance': 'Mon, Oct 5, 2026' }), // Red now, was Watch: up
    ];
    const { data } = buildEtlRca(tabs(rows), history, NOW);
    expect(data.students.find((s) => s.u === 'a')).toMatchObject({ tierDown: 1, tierUp: 0, tierPrev: 'Amber' });
    expect(data.students.find((s) => s.u === 'b')).toMatchObject({ tierUp: 1, tierDown: 0, tierPrev: 'Watch' });
  });

  it('a student never seen with an opportunity or interview is "Never"; one seen only recently is "Not tracked long enough"', () => {
    const history = [day('2026-12-20', { a: [10, 5, 0, 0, 0], b: [10, 5, 2, 1, 0] })];
    const { data } = buildEtlRca(tabs([etlRow({ Username: 'a', 'Total Opportunities': '0', 'Total Interviews': '0' }), etlRow({ Username: 'b', 'Total Opportunities': '2', 'Total Interviews': '1' })]), history, NOW);
    expect(data.students.find((s) => s.u === 'a')!.gapB).toBe('Never');
    expect(data.students.find((s) => s.u === 'b')!.gapB).toBe('Not tracked long enough');
  });
});
