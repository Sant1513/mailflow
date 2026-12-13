/**
 * Reviewer remarks are internal notes between approvers (CAMP-11). The campaign page hid them from
 * everyone but admins, but the API sent them to any role, so an operator or viewer could read them in
 * the JSON. The people who may review (and so may read the remarks) are the same two roles that may
 * approve a campaign in app/api/campaigns/[id]/approval/route.ts.
 */
const REVIEWERS = new Set(['ADMIN', 'SUPER_ADMIN']);

export const canSeeReviewerRemarks = (role: string | null | undefined): boolean => !!role && REVIEWERS.has(role);

/** The campaign as the viewer may see it: without `approvalRemarks` unless they are a reviewer. The rejection reason stays (it is the feedback to the creator). */
export function forViewer<T extends { approvalRemarks?: unknown }>(campaign: T, role: string | null | undefined): T {
  if (canSeeReviewerRemarks(role)) return campaign;
  const { approvalRemarks: _hidden, ...rest } = campaign;
  return rest as T;
}
