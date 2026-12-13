/**
 * The browser-tab title of each signed-in page (VIS-14). Every page was titled "MailFlow — Masai School", so
 * ten open tabs were indistinguishable and a screen reader announced the same name on every navigation.
 * Pages are client components (they cannot export `metadata`), so the app shell sets the title from the path.
 */
interface Entry {
  path: string;
  title: string;
  /** Title for a page one level below (…/[id]); defaults to `title`. */
  detail?: string;
}

const PAGES: Entry[] = [
  { path: '/dashboard', title: 'Dashboard' },
  { path: '/inbox', title: 'Inbox' },
  { path: '/quick-send-follow-up', title: 'Quick Send follow-up' },
  { path: '/quick-send', title: 'Quick Send' },
  { path: '/campaigns', title: 'Campaigns', detail: 'Campaign' },
  { path: '/templates', title: 'Templates', detail: 'Template' },
  { path: '/automations', title: 'Automations', detail: 'Automation' },
  { path: '/batches', title: 'Batches' },
  { path: '/data', title: 'Data', detail: 'Dataset' },
  { path: '/contacts', title: 'Contacts', detail: 'Contact' },
  { path: '/suppressions', title: 'Suppression list' },
  { path: '/deliverability', title: 'Deliverability' },
  { path: '/performance', title: 'Performance' },
  { path: '/reports', title: 'Reports' },
  { path: '/history', title: 'History' },
  { path: '/documents/library', title: 'Document library' },
  { path: '/documents/analytics', title: 'Signing analytics' },
  { path: '/documents/templates', title: 'Signing templates', detail: 'Signing template' },
  { path: '/documents/bulk', title: 'Bulk signing' },
  { path: '/documents/new', title: 'New document' },
  { path: '/documents', title: 'Documents', detail: 'Document' },
  { path: '/approvals', title: 'Approvals' },
  { path: '/recruiter-follow-up', title: 'Recruiter follow-up' },
  { path: '/recruiter-send', title: 'Recruiter Bulk Send', detail: 'Recruiter send' },
  { path: '/mailbox-usage', title: 'Mailbox usage' },
  { path: '/settings/sla', title: 'SLA settings' },
  { path: '/settings/webhooks', title: 'Webhooks' },
  { path: '/settings/server', title: 'Server' },
  { path: '/settings', title: 'Settings' },
  { path: '/admin/organization', title: 'Company overview' },
  { path: '/admin/organisations', title: 'Organisations', detail: 'Organisation' },
  { path: '/admin/users', title: 'Users', detail: 'User' },
  { path: '/admin/workspaces', title: 'Workspaces', detail: 'Workspace' },
  { path: '/admin/all-data', title: 'All data' },
  { path: '/admin/conversations', title: 'All conversations' },
  { path: '/admin/audit-logs', title: 'Audit logs' },
  { path: '/admin/system-settings', title: 'System settings' },
].sort((a, b) => b.path.length - a.path.length);

export const APP_NAME = 'MailFlow';

/** "Campaigns — MailFlow"; just "MailFlow" for a path no page claims. */
export function pageTitle(pathname: string | null | undefined): string {
  const path = (pathname ?? '').replace(/\/+$/, '') || '/';
  for (const p of PAGES) {
    if (path === p.path) return `${p.title} — ${APP_NAME}`;
    if (path.startsWith(`${p.path}/`)) return `${p.detail ?? p.title} — ${APP_NAME}`;
  }
  return APP_NAME;
}
