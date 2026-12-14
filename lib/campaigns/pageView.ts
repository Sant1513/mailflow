/**
 * Which view of a campaign opens first, and what is shown on it (audit VIS-06): a campaign that has
 * sent anything opens on its results, the view is part of the address (?view=analytics&tab=read) so
 * it can be linked and survives a reload, and the "nothing has been sent" review only appears before
 * anything has gone out.
 */
export type CampaignView = 'details' | 'analytics';

export const ANALYTICS_TAB_KEYS = ['overview', 'sent', 'read', 'clicked', 'replied', 'unopened', 'failed'] as const;
export type AnalyticsTabKey = (typeof ANALYTICS_TAB_KEYS)[number];

/** Statuses a campaign has when emails have been sent. Only values that exist in the CampaignStatus enum (CAMP-10: `SENDING` and `FAILED` never did). */
const FINISHED = ['COMPLETED', 'PARTIALLY_FAILED'];
const IN_PROGRESS = ['RUNNING', 'PAUSED', 'CANCELLED'];

/**
 * True when there are results to look at: the campaign finished, or it is running / paused / cancelled
 * with at least one email already sent or failed (a running campaign shows live results; a paused one
 * keeps the results of what went out; before the first email there is nothing to show).
 */
export function hasResults(status: string | null | undefined, sentOrFailedSoFar: number): boolean {
  if (!status) return false;
  if (FINISHED.includes(status)) return true;
  return IN_PROGRESS.includes(status) && sentOrFailedSoFar > 0;
}

export function resolveView(param: string | null | undefined, results: boolean): CampaignView {
  if (!results) return 'details';
  return param === 'details' ? 'details' : 'analytics';
}

export function resolveTab(param: string | null | undefined): AnalyticsTabKey {
  return (ANALYTICS_TAB_KEYS as readonly string[]).includes(param ?? '') ? (param as AnalyticsTabKey) : 'overview';
}

/** The pre-send review ("N will receive, M skipped") only makes sense before the first email goes out. */
export function showPreSendReview(results: boolean, status: string | null | undefined): boolean {
  return !results && !FINISHED.includes(status ?? '') && !IN_PROGRESS.includes(status ?? '');
}

/** The address query for a view: the default view and the overview tab are left out so links stay short. */
export function viewQuery(view: CampaignView, tab: AnalyticsTabKey, results: boolean): string {
  const q = new URLSearchParams();
  if (results && view === 'details') q.set('view', 'details');
  if (view === 'analytics' && tab !== 'overview') q.set('tab', tab);
  const s = q.toString();
  return s ? `?${s}` : '';
}
