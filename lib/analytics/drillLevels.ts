/**
 * The levels of the drill (doc 05 of the dashboard audit): a list of records (L3) can carry the levels around it.
 * Types only (the panel in components/drill/Drill.tsx imports them; nothing here touches the database).
 *
 *   crumbs      L0 > L1 > L2 > L3 as a path: every crumb is the whole set of facets that level stands for, so a click goes back
 *               to it and keeps what was chosen before it ("context survives").
 *   breakdown   L1/L2: the same numbers cut by one dimension (channel, send, mailbox…). The rows add up to `total`; the tail is one
 *               "Other (k)" row and `note` says "showing N of M" in words. A click on a row adds its facet and opens the records.
 *   why         L4: the root causes behind the current list (bounce categories with their status code and plain-English remark),
 *               each one clickable to the matching records.
 */
export interface DrillCrumb {
  label: string;
  /** The facets that make up this level. The panel sends these (plus the dates) as the list's parameters. */
  params: Record<string, string>;
}

export interface DrillBreakdownColumn {
  key: string;
  label: string;
}

export interface DrillBreakdownRow {
  /** null on the "Other" row, which cannot be opened as one segment. */
  key: string | null;
  label: string;
  counts: Record<string, number>;
  /** Facets to add when the row is clicked; null = not clickable. */
  params: Record<string, string> | null;
}

export interface DrillBreakdown {
  /** The dimension shown (`by` in the URL). */
  by: string;
  options: { value: string; label: string }[];
  columns: DrillBreakdownColumn[];
  /** The column that is the number the list was opened from (highlighted: its rows add up to the list). */
  focus: string | null;
  rows: DrillBreakdownRow[];
  /** The numbers of the whole level: what the rows add up to. */
  total: Record<string, number>;
  /** "Showing the 12 biggest of 340 mailboxes; the other 328 are added together in Other." */
  note: string | null;
}

export interface DrillWhy {
  title: string;
  total: number;
  rows: { key: string; label: string; remark: string | null; statusCode: string | null; count: number; params: Record<string, string> }[];
  note: string | null;
}

export interface DrillLevels {
  crumbs: DrillCrumb[];
  breakdown?: DrillBreakdown;
  why?: DrillWhy;
}
