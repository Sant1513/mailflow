import { dayNum, isoOf, istDay, parseSheetDate, TabError } from '@/lib/placementReports/etlRca/build';

/**
 * The Placement Outcomes report: one row of Metabase's "Etl Placement User" table is one placement episode (a student who is cleared again later has a
 * second row). This turns the rows into a compact list the report page works on; the page does all the counting, so thresholds can change without
 * a new build. Only what the report shows is kept: the student's name and code (username) and the placement columns. Email, mobile and every
 * profile or resume link are never read.
 */

/** The columns the reader asks Metabase for (display names, as the table shows them), and which of them a row cannot do without. */
export const OUTCOME_COLUMNS = [
  'Username', 'Name', 'Placement Status', 'Placement Sub Status', 'Tech Stack', 'Subrole', 'Pap Flag', 'Date Of Clearance', 'Offer Letter Date',
  'Verbal Offer Date', 'Date Of Joining', 'Company Name', 'Ctc', 'Ec Name', 'Pod', 'Placement Eligibility', 'Paused Till Date',
  'Work Experience Duration', 'Position Type', 'Workingmode', 'Revenue Case', 'Isa Status', 'Disbursal Status',
] as const;
export const OUTCOME_REQUIRED = ['Username', 'Placement Status', 'Tech Stack', 'Date Of Clearance'] as const;

export type OutcomeRow = Record<string, unknown>;

/** One episode as stored: short keys, empty values left out. Days are YYYY-MM-DD. */
export interface Episode {
  u: string; // student code (username)
  n?: string; // name
  st: string; // placement status
  stack: string;
  sb?: string; // subrole (type of student)
  pap?: string;
  c?: string; // date of clearance
  o?: string; // offer letter date
  v?: string; // verbal offer date
  j?: string; // joining date
  co?: string; // company
  ctc?: number;
  ec?: string;
  pod?: string;
  ss?: string; // placement sub status
  el?: string; // placement eligibility
  pd?: string; // paused till
  we?: number; // work experience, months
  pt?: string; // position type
  wm?: string; // working mode
  rv?: string; // revenue case
  isa?: string;
  ds?: string; // disbursal status
}

export interface OutcomesData {
  asOf: string;
  source: 'metabase';
  /** When the rows were read from Metabase (the file's save time for a downloaded file), so the report can say how old they are. */
  readAt: string;
  episodes: number;
  students: Episode[];
}

const text = (v: unknown): string => (v === null || v === undefined ? '' : String(v).trim());
/** "nan", "none" and "null" are what the export writes for an empty cell in some columns. */
const clean = (v: unknown): string => {
  const t = text(v);
  return /^(nan|none|null|undefined)$/i.test(t) ? '' : t;
};
const num = (v: unknown): number | undefined => {
  const t = text(v);
  if (!t) return undefined;
  const n = Number(t);
  return Number.isFinite(n) ? n : undefined;
};
const day = (v: unknown): string | undefined => {
  const n = parseSheetDate(text(v));
  return n === null ? undefined : isoOf(n);
};

/** Looks a column up by name ignoring case, spaces and underscores, so "Placement Status" and "placement_status" both work. */
const keyOf = (s: string) => s.toLowerCase().replace(/[\s_]+/g, '');
function lookup(row: OutcomeRow): (name: string) => unknown {
  const byKey = new Map(Object.keys(row).map((k) => [keyOf(k), k]));
  return (name) => {
    const k = byKey.get(keyOf(name));
    return k === undefined ? undefined : row[k];
  };
}

/** Which of the needed columns the rows do not have (so a renamed column is reported in words, not as an empty report). */
export function missingColumns(row: OutcomeRow | undefined): string[] {
  if (!row) return [...OUTCOME_REQUIRED];
  const get = lookup(row);
  return OUTCOME_REQUIRED.filter((c) => get(c) === undefined);
}

export function buildOutcomes(rows: OutcomeRow[], now: Date, readAt: Date = now): OutcomesData {
  const gone = missingColumns(rows[0]);
  if (gone.length) throw new TabError(`The Metabase table has no column named ${gone.map((c) => `"${c}"`).join(', ')}. Nothing was changed.`);
  const students: Episode[] = [];
  for (const row of rows) {
    const get = lookup(row);
    const u = text(get('Username'));
    const st = text(get('Placement Status'));
    if (!u || !st) continue;
    const e: Episode = { u, st, stack: text(get('Tech Stack')) || 'Unmapped' };
    const set = <K extends keyof Episode>(k: K, v: Episode[K] | '' | undefined) => {
      if (v !== undefined && v !== '') e[k] = v as Episode[K];
    };
    set('n', text(get('Name')));
    set('sb', text(get('Subrole')));
    set('pap', text(get('Pap Flag')));
    set('c', day(get('Date Of Clearance')));
    set('o', day(get('Offer Letter Date')));
    set('v', day(get('Verbal Offer Date')));
    set('j', day(get('Date Of Joining')));
    set('co', text(get('Company Name')));
    set('ctc', num(get('Ctc')));
    set('ec', text(get('Ec Name')));
    set('pod', text(get('Pod')));
    set('ss', clean(get('Placement Sub Status')));
    set('el', text(get('Placement Eligibility')));
    set('pd', day(get('Paused Till Date')));
    set('we', num(get('Work Experience Duration')));
    set('pt', text(get('Position Type')));
    set('wm', text(get('Workingmode')));
    set('rv', text(get('Revenue Case')));
    set('isa', text(get('Isa Status')));
    set('ds', text(get('Disbursal Status')));
    students.push(e);
  }
  if (!students.length) throw new TabError('The Metabase table has no rows with a username and a placement status. Nothing was changed.');
  return { asOf: istDay(readAt), source: 'metabase', readAt: readAt.toISOString(), episodes: students.length, students };
}

export { dayNum };
