/**
 * The reports under Placement Reports. Each one is a static page in public/placement-reports/<slug>/ that reads its data from
 * /api/placement-reports/<slug>/data, and a menu item at /placement-reports/<slug>. Add a report by adding it here and dropping its page in.
 */
export interface PlacementReport {
  slug: string;
  name: string;
  description: string;
  /** Where its data comes from: a Google Sheet connected on the Data page, or the company's Metabase (set up on the server). */
  kind: 'sheet' | 'metabase';
}

export const OUTCOMES_SLUG = 'placement-outcomes';

export const PLACEMENT_REPORTS: PlacementReport[] = [
  {
    slug: 'etl-rca',
    kind: 'sheet',
    name: 'ETL RCA',
    description: 'The unplaced pool from the ETL RCA tab: funnel, role supply, call lists, engagement, cohorts and placement outcomes.',
  },
  {
    slug: OUTCOMES_SLUG,
    kind: 'metabase',
    name: 'Placement Outcomes',
    description: 'Every placement episode from Metabase (Etl Placement User): status, waiting pool, offers, time to offer, stacks, cohorts, companies and pay, with names and student codes on every list.',
  },
];

export const placementReport = (slug: string | null | undefined): PlacementReport | null => PLACEMENT_REPORTS.find((r) => r.slug === slug) ?? null;
