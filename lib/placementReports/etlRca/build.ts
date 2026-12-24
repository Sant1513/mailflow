/**
 * Builds the ETL RCA report's data from the four tabs of the placement sheet (ETL RCA, Raw Sheet, ETL - IIT, Tickets Dump) and the daily
 * history MailFlow keeps. Pure: no database, no network, so it can be tested with small grids. Every tab is a grid of text cells with the
 * header row first, as Google Sheets returns them; columns are found by their header, so moving a column does not break it, and a missing
 * header is an error that names it.
 */

export type Grid = string[][];
export interface Tabs {
  etl: Grid;
  raw: Grid;
  iit: Grid;
  tickets: Grid;
}

/** One student's running totals at the end of a day, and risk tier: recommendations, opt-ins, opportunities, interviews, tier (0 Watch, 1 Amber, 2 Red). */
export type DayTotals = [number, number, number, number, number];
export type DayRecord = Record<string, DayTotals>;
export interface HistoryDay {
  day: string;
  data: DayRecord;
}

export class TabError extends Error {}

/** Headers each tab must have (matched after trimming; the first column with that name wins). */
export const REQUIRED_HEADERS = {
  etl: [
    'Epu ID', 'Username', 'Course', 'Date Of Clearance', 'Pap Flag', 'Subrole', 'Total Recommendations', 'Current Month Recommendations', 'Last Month Recommendations',
    'Last 2 Months Recommendations', 'Total Opt Ins', 'Current Month Opt Ins', 'Last Month Opt Ins', 'Last 2 Months Opt Ins', 'Total Opt In Percentage',
    'Total Opportunities', 'Current Month Opportunities', 'Last Month Opportunities', 'Last 2 Months Opportunities', 'Total Interviews', 'Current Month Interviews',
    'Last Month Interviews', 'Last 2 Months Interviews', 'Last 30 Days Opt Ins', 'Last 30 Days Opportunities', 'Last 30 Days Interviews', 'Persona', 'Tech Stack',
  ],
  raw: ['Student Code', 'Zones', 'notice_period', 'Experience Bucket', 'Salary Bucket', 'Employability Score', 'Recruiter Shortlist?'],
  iit: [
    'username', 'section_name', 'date_of_clearance', 'placement_status', 'tech_stack', 'subrole', 'placement_eligibility', 'placement_sub_status', 'last_active_at',
    'company_name', 'ctc', 'verbal_offer_date', 'position_created_by', 'isa_status',
  ],
  tickets: ['StudentCode', 'SupportCategory'],
} as const;

// ---------- small helpers ----------
const DAY_MS = 86_400_000;
const MONTHS: Record<string, number> = { jan: 0, feb: 1, mar: 2, apr: 3, may: 4, jun: 5, jul: 6, aug: 7, sep: 8, oct: 9, nov: 10, dec: 11 };

/** A calendar day as a whole number (days since 1970-01-01), so differences are exact whatever the time zone. */
export const dayNum = (iso: string): number => Math.round(Date.parse(`${iso}T00:00:00Z`) / DAY_MS);
export const isoOf = (n: number): string => new Date(n * DAY_MS).toISOString().slice(0, 10);
const monthStart = (y: number, m0: number): number => Math.round(Date.UTC(y, m0, 1) / DAY_MS);

/** Today's date in India (where the team works), as YYYY-MM-DD, whatever the server's clock zone. */
export function istDay(now: Date): string {
  return new Date(now.getTime() + 330 * 60_000).toISOString().slice(0, 10);
}

/** "Tue, May 19, 2026", "Wed, June 3, 2026, 18:12" or "Wed, Sep 23, 2026" to a day number, or null. */
export function parseSheetDate(text: string | undefined): number | null {
  const m = /([A-Za-z]{3})[a-z]*\.? (\d{1,2}), (\d{4})/.exec(String(text ?? ''));
  const mo = m ? MONTHS[m[1]!.toLowerCase()] : undefined;
  if (!m || mo === undefined) return null;
  return Math.round(Date.UTC(Number(m[3]), mo, Number(m[2])) / DAY_MS);
}

const cell = (v: unknown): string => (v === null || v === undefined ? '' : String(v).trim());
/** A count from a cell ("1,204", "87.67", "") as a number; anything else is 0. */
const count = (v: unknown): number => {
  const n = Number(cell(v).replace(/,/g, ''));
  return Number.isFinite(n) ? n : 0;
};
/** A strict number or null (for CTC). */
const strictNum = (v: unknown): number | null => (/^-?\d+(\.\d+)?$/.test(cell(v)) ? Number(cell(v)) : null);
/** A company id such as "right2vote_infotech" as a name: words capitalised, a letter after a digit or dot too ("Right2Vote Infotech"). */
const nice = (name: string): string =>
  name ? name.replace(/_/g, ' ').replace(/\s+/g, ' ').trim().toLowerCase().replace(/(^|[^a-z])([a-z])/g, (_m, pre: string, c: string) => pre + c.toUpperCase()) : '';

/** Row objects keyed by header, with a check that every needed header exists. */
function rows(grid: Grid, tab: string, needed: readonly string[]): { get: (r: string[], h: string) => string; body: string[][] } {
  const header = (grid[0] ?? []).map(cell);
  const at: Record<string, number> = {};
  header.forEach((h, i) => {
    if (h && at[h] === undefined) at[h] = i;
  });
  const missing = needed.filter((h) => at[h] === undefined);
  if (missing.length) throw new TabError(`The "${tab}" tab has no column headed ${missing.map((h) => `"${h}"`).join(', ')}. Was a column renamed or moved out of row 1?`);
  return { get: (r, h) => cell(r[at[h]!]), body: grid.slice(1) };
}

// ---------- the report's rules ----------
const PAP = ['PAP', 'New PAP', 'Old PAP'];
const RANK = { Watch: 0, Amber: 1, Red: 2 } as const;
const TIER = ['Watch', 'Amber', 'Red'] as const;
const gapBand = (d: number): string => (d <= 7 ? '0-7 days' : d <= 14 ? '8-14 days' : d <= 30 ? '15-30 days' : d <= 45 ? '31-45 days' : 'Over 45 days');
const recency = (c: number, w: number, l: number, two: number, t: number): number => (c > 0 ? 0 : w > 0 ? 1 : l > 0 ? 2 : two > 0 ? 3 : t > 0 ? 4 : 5);

export interface Student {
  id: string;
  u: string;
  course: string;
  stack: string;
  prog: string;
  pap: string;
  persona: string;
  days: number | null;
  tenure: string;
  exp: string;
  ctc: string;
  zone: string;
  rs: string;
  e2: number; e1: number; e30: number; ed: number; e7: number; e14: number;
  rec2: number; rec1: number; recd: number; opt2: number; opt1: number; opt30: number; optd: number;
  opp2: number; opp1: number; opp30: number; oppd: number; int2: number; int1: number; int30: number; intd: number;
  rect: number; optt: number; oppt: number; intt: number;
  notice: string;
  emp: number | null;
  risk: number;
  tier: 'Watch' | 'Amber' | 'Red';
  idle: number | null;
  idleB: string;
  tix: number;
  esc: number;
  optp: number;
  optB: string;
  lastApp: number; lastOpp: number; lastInt: number; lastAny: number;
  // from the daily history (absent until there is enough history)
  rec7?: number; rec14?: number; opt7?: number; opt14?: number; opp7?: number; opp14?: number; int7?: number; int14?: number; rec7p?: number;
  dOpp?: number | null; dInt?: number | null; dAny?: number | null; dOpt?: number | null;
  gapB?: string; tierPrev?: string | null; tierUp?: number; tierDown?: number; newWeek?: number;
}

export interface EtlRcaData {
  asOf: string;
  students: Student[];
  iit: { u: string; course: string; stack: string; prog: string; status: string; elig: string; sub: string }[];
  placed: { u: string; course: string; stack: string; prog: string; status: string; company: string; ctc: number | null; offer: string | null; clr: string | null; ttp: number | null; owner: string; type: string }[];
  weeks: { start: string; end: string }[];
  weekly: { stack: string; prog: string; w: number; rec: number; opt: number; opp: number; int: number }[];
  meta: { historyFrom: string | null; historyDays: number; weekFrom: string; entered7: number; exited7: number; refreshedAt: string };
}

export interface BuildResult {
  data: EtlRcaData;
  /** Today's end-of-day record, to be stored for tomorrow's differences. */
  today: DayRecord;
}

const WEEKS = 6;

export function buildEtlRca(tabs: Tabs, history: HistoryDay[], now: Date): BuildResult {
  const asOf = istDay(now);
  const todayN = dayNum(asOf);
  const [y, mo] = [Number(asOf.slice(0, 4)), Number(asOf.slice(5, 7)) - 1];
  const thisMonth = monthStart(y, mo), lastMonth = monthStart(y, mo - 1), twoMonths = monthStart(y, mo - 2);

  // ----- side tabs -----
  const raw = rows(tabs.raw, 'Raw Sheet', REQUIRED_HEADERS.raw);
  const profile = new Map<string, string[]>();
  for (const r of raw.body) {
    const code = raw.get(r, 'Student Code');
    if (code && !profile.has(code)) profile.set(code, r);
  }

  const iit = rows(tabs.iit, 'ETL - IIT', REQUIRED_HEADERS.iit);
  const lastActive = new Map<string, string>();
  const iitList: EtlRcaData['iit'] = [];
  const placed: EtlRcaData['placed'] = [];
  const iitSeen = new Set<string>();
  for (const r of iit.body) {
    const u = iit.get(r, 'username');
    if (!u) continue;
    const act = iit.get(r, 'last_active_at');
    if (act && !lastActive.has(u)) lastActive.set(u, act);
    if (iitSeen.has(u)) continue;
    iitSeen.add(u);
    const status = iit.get(r, 'placement_status'), stack = iit.get(r, 'tech_stack').toUpperCase(), prog = iit.get(r, 'subrole');
    const course = iit.get(r, 'section_name').split(' ')[0] ?? '';
    const sub = iit.get(r, 'placement_sub_status');
    iitList.push({ u, course, stack, prog, status, elig: iit.get(r, 'placement_eligibility') || 'Blank', sub: sub === 'nan' ? '' : sub });
    if (status === 'placed' || status === 'verballyplaced') {
      const off = parseSheetDate(iit.get(r, 'verbal_offer_date')), clr = parseSheetDate(iit.get(r, 'date_of_clearance')), c = strictNum(iit.get(r, 'ctc'));
      placed.push({
        u, course, stack, prog, status: status === 'verballyplaced' ? 'Verbal offer' : 'Placed', company: nice(iit.get(r, 'company_name')) || 'Not recorded',
        ctc: c !== null && c > 0 ? c : null, offer: off === null ? null : isoOf(off), clr: clr === null ? null : isoOf(clr),
        ttp: off !== null && clr !== null && off >= clr ? off - clr : null, owner: iit.get(r, 'position_created_by') || 'Not recorded',
        type: iit.get(r, 'isa_status') === 'only_intern' ? 'Internship' : 'Full time',
      });
    }
  }

  const tk = rows(tabs.tickets, 'Tickets Dump', REQUIRED_HEADERS.tickets);
  const tix = new Map<string, number>(), esc = new Map<string, number>();
  for (const r of tk.body) {
    const c = tk.get(r, 'StudentCode');
    if (!c) continue;
    tix.set(c, (tix.get(c) ?? 0) + 1);
    if (tk.get(r, 'SupportCategory') === 'ESCALATIONS') esc.set(c, (esc.get(c) ?? 0) + 1);
  }

  // ----- the main tab: one student per username and course -----
  const etl = rows(tabs.etl, 'ETL RCA', REQUIRED_HEADERS.etl);
  const seen = new Set<string>();
  const students: Student[] = [];
  for (const r of etl.body) {
    const g = (h: string) => etl.get(r, h);
    const u = g('Username');
    if (!u) continue;
    const key = `${u}|${g('Course')}`;
    if (seen.has(key)) continue;
    seen.add(key);
    const stack = g('Tech Stack');
    if (!stack || stack === '#REF!') continue;
    const pr = profile.get(u);
    const rv = (h: string) => (pr ? raw.get(pr, h) : '');
    const clr = parseSheetDate(g('Date Of Clearance'));
    const days = clr === null ? null : todayN - clr;
    const mature = days === null || days > 30;
    const persona = g('Persona');
    const s: Student = {
      id: g('Epu ID'), u, course: g('Course'), stack, prog: g('Subrole'), pap: g('Pap Flag'),
      persona: !persona ? 'Not profiled' : persona.startsWith('Studying') ? 'Studying' : persona,
      days,
      tenure: days === null ? 'No clearance date' : days <= 30 ? '0-30d' : days <= 90 ? '31-90d' : days <= 180 ? '91-180d' : days <= 365 ? '181-365d' : '365d+',
      exp: rv('Experience Bucket') || 'Not profiled', ctc: rv('Salary Bucket') || 'Not profiled', zone: rv('Zones') || 'Not profiled', rs: rv('Recruiter Shortlist?') || 'Not assessed',
      e2: clr === null || clr < twoMonths ? 1 : 0, e1: clr === null || clr < lastMonth ? 1 : 0, e30: mature ? 1 : 0, ed: clr === null || clr < thisMonth ? 1 : 0,
      e7: days === null || days >= 7 ? 1 : 0, e14: days === null || days >= 14 ? 1 : 0,
      rec2: count(g('Last 2 Months Recommendations')), rec1: count(g('Last Month Recommendations')), recd: count(g('Current Month Recommendations')),
      opt2: count(g('Last 2 Months Opt Ins')), opt1: count(g('Last Month Opt Ins')), opt30: count(g('Last 30 Days Opt Ins')), optd: count(g('Current Month Opt Ins')),
      opp2: count(g('Last 2 Months Opportunities')), opp1: count(g('Last Month Opportunities')), opp30: count(g('Last 30 Days Opportunities')), oppd: count(g('Current Month Opportunities')),
      int2: count(g('Last 2 Months Interviews')), int1: count(g('Last Month Interviews')), int30: count(g('Last 30 Days Interviews')), intd: count(g('Current Month Interviews')),
      rect: count(g('Total Recommendations')), optt: count(g('Total Opt Ins')), oppt: count(g('Total Opportunities')), intt: count(g('Total Interviews')),
      notice: '', emp: null, risk: 0, tier: 'Watch', idle: null, idleB: '', tix: tix.get(u) ?? 0, esc: esc.get(u) ?? 0, optp: 0, optB: '', lastApp: 0, lastOpp: 0, lastInt: 0, lastAny: 0,
    };
    const np = rv('notice_period') === '' ? NaN : Number(rv('notice_period'));
    s.notice = Number.isNaN(np) ? 'Not profiled' : np === 0 ? 'Immediate' : np <= 30 ? 'Up to 30 days' : np <= 60 ? '31-60 days' : 'Over 60 days';
    const es = rv('Employability Score');
    s.emp = es === '' || Number.isNaN(Number(es)) ? null : Number(es);
    const optp = count(g('Total Opt In Percentage')), paid = PAP.includes(s.pap), lowRec = mature && s.recd <= 3, d = days ?? 0;
    s.risk =
      (s.pap === 'Assurance' ? 3 : 0) + (paid ? 2 : 0) + (d > 365 ? 2 : 0) + (d > 180 && d <= 365 ? 1 : 0) +
      (s.optt >= 15 && s.oppt === 0 ? 3 : 0) + (s.opt30 >= 5 && s.opp30 === 0 ? 2 : 0) +
      (lowRec && optp >= 50 ? 2 : 0) + (lowRec && optp < 50 ? 1 : 0) +
      (s.intt >= 10 ? 2 : 0) + (s.intt >= 5 && s.intt < 10 ? 1 : 0) + (s.opt1 >= 3 && s.optd === 0 && s.recd >= 5 ? 1 : 0);
    s.tier = s.risk >= 6 ? 'Red' : s.risk >= 4 ? 'Amber' : 'Watch';
    const la = parseSheetDate(lastActive.get(u));
    s.idle = la === null ? null : Math.max(0, todayN - la);
    s.idleB = s.idle === null ? 'Not tracked' : gapBand(s.idle);
    s.optp = Math.round(optp);
    s.optB = optp <= 0 ? '0%' : optp <= 10 ? '1-10%' : optp <= 25 ? '11-25%' : optp <= 50 ? '26-50%' : optp <= 75 ? '51-75%' : 'Over 75%';
    s.lastApp = recency(s.optd, s.opt30, s.opt1, s.opt2, s.optt);
    s.lastOpp = recency(s.oppd, s.opp30, s.opp1, s.opp2, s.oppt);
    s.lastInt = recency(s.intd, s.int30, s.int1, s.int2, s.intt);
    s.lastAny = Math.min(s.lastOpp, s.lastInt);
    students.push(s);
  }

  // ----- today's record, and the history -----
  const today: DayRecord = {};
  for (const s of students) today[s.u] = [s.rect, s.optt, s.oppt, s.intt, RANK[s.tier]];

  const past = history.filter((h) => h.day < asOf).sort((a, b) => (a.day < b.day ? -1 : 1));
  const histDays = past.length ? todayN - dayNum(past[0]!.day) : 0;
  const series = new Map<string, { d: number[]; t: DayTotals[] }>();
  const push = (u: string, d: number, t: DayTotals) => {
    let e = series.get(u);
    if (!e) series.set(u, (e = { d: [], t: [] }));
    e.d.push(d);
    e.t.push(t);
  };
  for (const h of past) {
    const n = dayNum(h.day);
    for (const u of Object.keys(h.data)) push(u, n, h.data[u]!);
  }
  for (const u of Object.keys(today)) push(u, todayN, today[u]!);
  const histStart = past.length ? dayNum(past[0]!.day) : todayN;

  /** The student's total of one kind at the end of a day: the last record on or before it, or the first record if there is none that old. */
  const totalAt = (e: { d: number[]; t: DayTotals[] }, k: number, day: number): number => {
    let v = e.t[0]![k]!;
    for (let i = 0; i < e.d.length; i++) {
      if (e.d[i]! <= day) v = e.t[i]![k]!;
      else break;
    }
    return v;
  };
  const delta = (e: { d: number[]; t: DayTotals[] }, k: number, from: number, to: number): number => Math.max(0, totalAt(e, k, to) - totalAt(e, k, from));
  const lastRise = (e: { d: number[]; t: DayTotals[] }, k: number): number | null => {
    let last: number | null = null;
    for (let i = 1; i < e.d.length; i++) if (e.t[i]![k]! > e.t[i - 1]![k]!) last = e.d[i]!;
    return last === null ? null : todayN - last;
  };
  const ref7 = past.filter((h) => dayNum(h.day) <= todayN - 7).pop();
  const haveWeek = histDays >= 7, haveFort = histDays >= 14;

  if (histDays >= 1) {
    for (const s of students) {
      const e = series.get(s.u)!;
      const K = { rec: 0, opt: 1, opp: 2, int: 3 } as const;
      if (haveWeek) {
        (['rec', 'opt', 'opp', 'int'] as const).forEach((k) => {
          s[`${k}7` as 'rec7'] = delta(e, K[k], todayN - 7, todayN);
        });
        s.rec7p = delta(e, 0, todayN - 14, todayN - 7);
      }
      if (haveFort) (['rec', 'opt', 'opp', 'int'] as const).forEach((k) => { s[`${k}14` as 'rec14'] = delta(e, K[k], todayN - 14, todayN); });
      s.dOpp = lastRise(e, 2); s.dInt = lastRise(e, 3); s.dOpt = lastRise(e, 1);
      const both = [s.dOpp, s.dInt].filter((x): x is number => x !== null);
      s.dAny = both.length ? Math.min(...both) : null;
      if (s.dAny !== null && s.dAny !== undefined) s.gapB = gapBand(s.dAny);
      else if (s.oppt + s.intt === 0) s.gapB = 'Never';
      else {
        const tracked = todayN - Math.max(histStart, e.d[0]!);
        s.gapB = tracked >= 42 ? 'Over 45 days' : tracked > 30 ? gapBand(Math.max(tracked, 31)) : 'Not tracked long enough';
      }
      const prevTotals = ref7?.data[s.u];
      s.tierPrev = prevTotals ? TIER[prevTotals[4]] ?? null : null;
      s.tierUp = prevTotals && RANK[s.tier] > prevTotals[4] ? 1 : 0;
      s.tierDown = prevTotals && RANK[s.tier] < prevTotals[4] ? 1 : 0;
      s.newWeek = ref7 && !prevTotals ? 1 : 0;
    }
  }

  // ----- weekly activity: six blocks of seven days ending today, oldest first -----
  const weeks = Array.from({ length: WEEKS }, (_, i) => {
    const end = todayN - 7 * (WEEKS - 1 - i);
    return { start: isoOf(end - 6), end: isoOf(end) };
  });
  const who = new Map(students.map((s) => [s.u, s] as const));
  const agg = new Map<string, EtlRcaData['weekly'][number]>();
  for (const [u, e] of series) {
    const s = who.get(u);
    if (!s) continue;
    for (let i = 1; i < e.d.length; i++) {
      const back = todayN - e.d[i]!;
      if (back < 0 || back >= 7 * WEEKS) continue;
      const w = WEEKS - 1 - Math.floor(back / 7);
      const key = `${s.stack}|${s.prog}|${w}`;
      let a = agg.get(key);
      if (!a) agg.set(key, (a = { stack: s.stack, prog: s.prog, w, rec: 0, opt: 0, opp: 0, int: 0 }));
      a.rec += Math.max(0, e.t[i]![0]! - e.t[i - 1]![0]!);
      a.opt += Math.max(0, e.t[i]![1]! - e.t[i - 1]![1]!);
      a.opp += Math.max(0, e.t[i]![2]! - e.t[i - 1]![2]!);
      a.int += Math.max(0, e.t[i]![3]! - e.t[i - 1]![3]!);
    }
  }

  const exited7 = ref7 ? Object.keys(ref7.data).filter((u) => !today[u]).length : 0;
  const entered7 = ref7 ? Object.keys(today).filter((u) => !ref7.data[u]).length : 0;
  return {
    data: {
      asOf, students, iit: iitList, placed, weeks, weekly: [...agg.values()],
      meta: { historyFrom: past.length ? past[0]!.day : null, historyDays: histDays, weekFrom: isoOf(todayN - 6), entered7, exited7, refreshedAt: now.toISOString() },
    },
    today,
  };
}
