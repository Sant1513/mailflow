import { Role } from '@prisma/client';
import { emailsForRoles } from '@/lib/notify/system';
import type { OrgSettings } from '@/lib/settings/org-schema';

/**
 * Who the two new alerts email: the daily report's recipients (Settings → Daily report), the same way lib/digest/dispatch.ts
 * resolves them, so "who gets reports" has one answer. In Slack they are a private message to the alert recipient, not the report's
 * channel. ASSUMPTION flagged in the hand-over: no separate recipient list for the alerts yet.
 */
export async function alertRecipients(organizationId: string, settings: OrgSettings): Promise<{ to: string[]; cc: string[]; visible: boolean }> {
  const d = settings.digest;
  const visible = d.to.length > 0;
  const to = visible ? d.to : [...(d.emailAdmins ? await emailsForRoles(organizationId, [Role.SUPER_ADMIN, Role.ADMIN]) : []), ...d.extraEmails];
  return { to, cc: visible ? d.cc : [], visible };
}
