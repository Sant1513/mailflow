/**
 * The reports under Placement Reports. Each one is a static page in public/placement-reports/<slug>/ that reads its data from
 * /api/placement-reports/<slug>/data, and a menu item at /placement-reports/<slug>. Add a report by adding it here and dropping its page in.
 */
export interface PlacementReport {
  slug: string;
  name: string;
  description: string;
}

export const PLACEMENT_REPORTS: PlacementReport[] = [
  {
    slug: 'etl-rca',
    name: 'ETL RCA',
    description: 'The unplaced pool from the ETL RCA tab: funnel, role supply, call lists, engagement, cohorts and placement outcomes.',
  },
];

export const placementReport = (slug: string | null | undefined): PlacementReport | null => PLACEMENT_REPORTS.find((r) => r.slug === slug) ?? null;
