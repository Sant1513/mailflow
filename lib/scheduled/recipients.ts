import { Role } from '@prisma/client';
import { emailsForRoles } from '@/lib/notify/system';
import type { OrgSettings } from '@/lib/settings/org-schema';

/**
 * Who the two new alerts go to: the daily report's recipients and Slack channel (Settings → Daily report), the same way
 * lib/digest/dispatch.ts resolves them, so "who gets reports" has one answer. ASSUMPTION flagged in the hand-over: no separate
 * recipient list for the alerts yet.
 */
export async function alertRecipients(organizationId: string, settings: OrgSettings): Promise<{ to: string[]; cc: string[]; visible: boolean }> {
  const d = settings.digest;
  const visible = d.to.length > 0;
  const to = visible ? d.to : [...(d.emailAdmins ? await emailsForRoles(organizationId, [Role.SUPER_ADMIN, Role.ADMIN]) : []), ...d.extraEmails];
  return { to, cc: visible ? d.cc : [], visible };
}
