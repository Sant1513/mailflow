/**
 * Plain-language names and groups for the audit log's action codes (audit ADM-17, ADM-18).
 *
 * The log holds about 80 raw codes ("RECRUITER_SEND_LIST_EDIT"); six of them, written by the system or one per
 * keystroke-sized edit, were about two thirds of the rows and buried the decisions a reviewer looks for. Each
 * code here has a label and a group. "Housekeeping" rows are hidden by default and left out of the per-user
 * "Actions" count; every other code, and every code that is not in this table (a new feature's), stays visible.
 * Pure module: the API, the page and the admin overview all read the same table.
 */
export type AuditCategory = 'sending' | 'approvals' | 'inbox' | 'data' | 'content' | 'people' | 'mailboxes' | 'housekeeping' | 'other';

export const AUDIT_CATEGORIES: { key: AuditCategory; label: string }[] = [
  { key: 'sending', label: 'Sending' },
  { key: 'approvals', label: 'Approvals' },
  { key: 'inbox', label: 'Inbox and conversations' },
  { key: 'data', label: 'Lists and data' },
  { key: 'content', label: 'Templates, documents, automations' },
  { key: 'people', label: 'People, roles and access' },
  { key: 'mailboxes', label: 'Mailboxes and integrations' },
  { key: 'housekeeping', label: 'Automatic housekeeping' },
  { key: 'other', label: 'Other' },
];

type Entry = { label: string; category: AuditCategory };

const T: Record<string, Entry> = {
  // Housekeeping: written by the system, or by every small edit (hidden by default)
  RECRUITER_SEND_LIST_EDIT: { label: 'Edited the recipient list of a recruiter send', category: 'housekeeping' },
  GMAIL_SYNC: { label: 'Mailbox synced', category: 'housekeeping' },
  CAMPAIGN_APPROVAL_EMAIL: { label: 'Approval email sent', category: 'housekeeping' },
  BATCH_DRAIN: { label: 'Send run processed', category: 'housekeeping' },
  CONVERSATION_NOTIFY: { label: 'Notification sent about a conversation', category: 'housekeeping' },
  RECRUITER_SEND_REPEAT_REVIEW: { label: 'Reviewed recently emailed recruiters', category: 'housekeeping' },
  // Sending
  CAMPAIGN_SEND: { label: 'Sent a campaign', category: 'sending' },
  CAMPAIGN_CANCEL: { label: 'Cancelled a campaign', category: 'sending' },
  CAMPAIGN_CREATE: { label: 'Created a campaign', category: 'sending' },
  CAMPAIGN_UPDATE: { label: 'Changed a campaign', category: 'sending' },
  CAMPAIGN_DELETE: { label: 'Deleted a campaign', category: 'sending' },
  CAMPAIGN_EXPORT: { label: 'Exported campaign data', category: 'sending' },
  CAMPAIGN_SIMULATE: { label: 'Ran a campaign simulation', category: 'sending' },
  CAMPAIGN_FALLBACK_MAILBOXES: { label: 'Chose fallback mailboxes for a campaign', category: 'sending' },
  CAMPAIGN_REPLY_RULES_UPDATE: { label: 'Changed a campaign’s reply rules', category: 'sending' },
  CAMPAIGN_RSVP_UPDATE: { label: 'Changed a campaign’s RSVP settings', category: 'sending' },
  CAMPAIGN_DOCUMENT_ADD: { label: 'Attached a document to a campaign', category: 'sending' },
  CAMPAIGN_DOCUMENT_REFRESH: { label: 'Refreshed a campaign’s attached document', category: 'sending' },
  CAMPAIGN_DOCUMENT_REMOVE: { label: 'Removed a document from a campaign', category: 'sending' },
  QUICK_SEND: { label: 'Sent a Quick Send', category: 'sending' },
  QUICK_SEND_TEST: { label: 'Sent a Quick Send test', category: 'sending' },
  QUICK_SEND_SEND_ON_APPROVAL: { label: 'Quick Send went out after approval', category: 'sending' },
  BATCH_CANCEL: { label: 'Cancelled a send run', category: 'sending' },
  BATCH_PAUSE: { label: 'Paused a send run', category: 'sending' },
  BATCH_RESUME: { label: 'Resumed a send run', category: 'sending' },
  BATCH_RETRY_FAILED: { label: 'Retried failed emails of a send run', category: 'sending' },
  RECRUITER_SEND_CREATE: { label: 'Created a recruiter send', category: 'sending' },
  RECRUITER_SEND_START: { label: 'Started a recruiter send', category: 'sending' },
  RECRUITER_SEND_PAUSE: { label: 'Paused a recruiter send', category: 'sending' },
  RECRUITER_SEND_RESUME: { label: 'Resumed a recruiter send', category: 'sending' },
  RECRUITER_SEND_COPY: { label: 'Copied a recruiter send', category: 'sending' },
  RECRUITER_SEND_DELETE: { label: 'Deleted a recruiter send', category: 'sending' },
  RECRUITER_SEND_EXPORT: { label: 'Exported a recruiter send', category: 'sending' },
  RECRUITER_SEND_TEST: { label: 'Sent a recruiter send test', category: 'sending' },
  RECRUITER_SEND_MOVED_TO_CLOUD: { label: 'Recruiter send moved to the cloud server', category: 'sending' },
  RECRUITER_FOLLOW_UP_CREATE: { label: 'Created a recruiter follow-up', category: 'sending' },
  UNSUBSCRIBE: { label: 'Someone unsubscribed', category: 'sending' },
  // Approvals
  CAMPAIGN_SUBMITTED_FOR_APPROVAL: { label: 'Submitted a campaign for approval', category: 'approvals' },
  CAMPAIGN_APPROVED: { label: 'Approved a campaign', category: 'approvals' },
  CAMPAIGN_REJECTED: { label: 'Rejected a campaign', category: 'approvals' },
  CAMPAIGN_CHANGES_REQUESTED: { label: 'Asked for changes to a campaign', category: 'approvals' },
  APPROVE: { label: 'Approved', category: 'approvals' },
  REJECT: { label: 'Rejected', category: 'approvals' },
  // Inbox
  CONVERSATION_STATUS_CHANGE: { label: 'Changed a conversation’s status', category: 'inbox' },
  CONVERSATION_ASSIGN: { label: 'Assigned a conversation', category: 'inbox' },
  CONVERSATION_REPLY: { label: 'Replied to a conversation', category: 'inbox' },
  CONVERSATION_NEW_EMAIL: { label: 'Wrote a new email', category: 'inbox' },
  CONVERSATION_NOTE: { label: 'Added a note to a conversation', category: 'inbox' },
  CONVERSATION_NOTE_DELETE: { label: 'Deleted a conversation note', category: 'inbox' },
  CONVERSATION_MERGE: { label: 'Merged conversations', category: 'inbox' },
  CONVERSATION_TAG_ADD: { label: 'Tagged a conversation', category: 'inbox' },
  CONVERSATION_TAG_REMOVE: { label: 'Removed a tag from a conversation', category: 'inbox' },
  CONVERSATION_FOLLOW_UP_CREATE: { label: 'Set a follow-up on a conversation', category: 'inbox' },
  CONVERSATION_FOLLOW_UP_UPDATE: { label: 'Changed a follow-up', category: 'inbox' },
  INBOX_BULK_ACTION: { label: 'Bulk action in the Inbox', category: 'inbox' },
  INBOX_SHARING_UPDATE: { label: 'Changed Inbox sharing', category: 'inbox' },
  // Lists and data
  DATASET_CREATE: { label: 'Created a list', category: 'data' },
  DATASET_IMPORT: { label: 'Imported into a list', category: 'data' },
  DATASET_UPDATE: { label: 'Changed a list', category: 'data' },
  DATASET_DELETE: { label: 'Deleted a list', category: 'data' },
  DATASET_COLUMN_CREATE: { label: 'Added a column to a list', category: 'data' },
  DATASET_COLUMN_UPDATE: { label: 'Changed a column of a list', category: 'data' },
  DATASET_COLUMN_DELETE: { label: 'Deleted a column of a list', category: 'data' },
  DATASET_COLUMN_REORDER: { label: 'Reordered the columns of a list', category: 'data' },
  RECORD_CREATE: { label: 'Added a record', category: 'data' },
  RECORD_UPDATE: { label: 'Changed a record', category: 'data' },
  RECORD_DELETE: { label: 'Deleted a record', category: 'data' },
  RECORD_BULK_UPDATE: { label: 'Changed many records', category: 'data' },
  RECORD_BULK_DELETE: { label: 'Deleted many records', category: 'data' },
  CONTACT_COOL_OFF_SET: { label: 'Set a do-not-contact date', category: 'data' },
  CONTACT_COOL_OFF_CLEARED: { label: 'Cleared a do-not-contact date', category: 'data' },
  CONTACT_NAMES_FILLED: { label: 'Filled in missing contact names', category: 'data' },
  SHEET_SYNC_CONNECTED: { label: 'Connected a Google Sheet', category: 'data' },
  SHEET_SYNC_DISCONNECTED: { label: 'Disconnected a Google Sheet', category: 'data' },
  SHEET_SYNC_PAUSED: { label: 'Paused a Google Sheet sync', category: 'data' },
  SHEET_SYNC_RESUMED: { label: 'Resumed a Google Sheet sync', category: 'data' },
  SHEET_SYNC_RUN: { label: 'Google Sheet synced', category: 'housekeeping' },
  SAVED_VIEW_CREATE: { label: 'Saved a view', category: 'data' },
  SAVED_VIEW_UPDATE: { label: 'Changed a saved view', category: 'data' },
  SAVED_VIEW_DELETE: { label: 'Deleted a saved view', category: 'data' },
  // Templates, documents, automations
  TEMPLATE_CREATE: { label: 'Created a template', category: 'content' },
  TEMPLATE_EDIT: { label: 'Edited a template', category: 'content' },
  TEMPLATE_VERSION_CREATE: { label: 'Saved a new template version', category: 'content' },
  TEMPLATE_DUPLICATE: { label: 'Duplicated a template', category: 'content' },
  TEMPLATE_ARCHIVE: { label: 'Archived a template', category: 'content' },
  TEMPLATE_DELETE: { label: 'Deleted a template', category: 'content' },
  TEMPLATE_TEST_SEND: { label: 'Sent a template test', category: 'content' },
  SNIPPET_CREATE: { label: 'Created a snippet', category: 'content' },
  SNIPPET_UPDATE: { label: 'Changed a snippet', category: 'content' },
  SNIPPET_DELETE: { label: 'Deleted a snippet', category: 'content' },
  DOCUMENT_DOWNLOAD: { label: 'Downloaded a document', category: 'content' },
  DOCUMENT_TEMPLATE_CREATE: { label: 'Added a document to the PDF Library', category: 'content' },
  DOCUMENT_TEMPLATE_UPDATE: { label: 'Changed a PDF Library document', category: 'content' },
  DOCUMENT_TEMPLATE_REPLACE_FILE: { label: 'Replaced a PDF Library file', category: 'content' },
  DOCUMENT_TEMPLATE_ARCHIVE: { label: 'Archived a PDF Library document', category: 'content' },
  DOCUMENT_TEMPLATE_DELETE: { label: 'Deleted a PDF Library document', category: 'content' },
  AUTOMATION_CREATE: { label: 'Created an automation', category: 'content' },
  AUTOMATION_UPDATE: { label: 'Changed an automation', category: 'content' },
  AUTOMATION_VERSION_CREATE: { label: 'Saved a new automation version', category: 'content' },
  AUTOMATION_ENABLE: { label: 'Turned an automation on', category: 'content' },
  AUTOMATION_DISABLE: { label: 'Turned an automation off', category: 'content' },
  AUTOMATION_DELETE: { label: 'Deleted an automation', category: 'content' },
  AUTOMATION_SETTINGS_UPDATE: { label: 'Changed automation settings', category: 'content' },
  REPLY_RULE_APPLIED: { label: 'A reply rule ran', category: 'housekeeping' },
  SIGNING_TEMPLATE_CREATE: { label: 'Created a signing template', category: 'content' },
  SIGNING_TEMPLATE_UPDATE: { label: 'Changed a signing template', category: 'content' },
  SIGNING_TEMPLATE_DELETE: { label: 'Deleted a signing template', category: 'content' },
  SIGNING_TEMPLATE_IMPORTED: { label: 'Imported a signing template', category: 'content' },
  SIGNING_REQUEST_SENT: { label: 'Sent a document for signing', category: 'sending' },
  SIGNING_REQUEST_RESENT: { label: 'Re-sent a signing request', category: 'sending' },
  SIGNING_REQUEST_RESTARTED: { label: 'Restarted a signing request', category: 'sending' },
  SIGNING_REQUEST_UPDATED: { label: 'Changed a signing request', category: 'sending' },
  SIGNING_REQUEST_VOIDED: { label: 'Cancelled a signing request', category: 'sending' },
  SIGNING_REQUEST_SIGNED: { label: 'A document was signed', category: 'sending' },
  SIGNING_BATCH_SENT: { label: 'Sent a batch for signing', category: 'sending' },
  SIGNING_BATCH_VOIDED: { label: 'Cancelled a signing batch', category: 'sending' },
  SIGNING_GROUP_ADVANCED: { label: 'A signing group moved to the next signer', category: 'sending' },
  SIGNING_GROUP_COMPLETED: { label: 'A signing group was completed', category: 'sending' },
  // People, roles and access
  ROLE_CHANGE: { label: 'Changed a person’s role', category: 'people' },
  USER_STATUS_CHANGE: { label: 'Activated or deactivated a person', category: 'people' },
  USER_ORG_ASSIGN: { label: 'Added a person to an organisation', category: 'people' },
  USER_ORG_CHANGE: { label: 'Moved a person to another organisation', category: 'people' },
  ADMIN_VIEW: { label: 'Admin looked at a page', category: 'people' },
  ADMIN_VIEW_WORKSPACE_ENTER: { label: 'Admin opened someone’s workspace (view as)', category: 'people' },
  ADMIN_VIEW_WORKSPACE_EXIT: { label: 'Admin left someone’s workspace (view as)', category: 'people' },
  ORG_ACTIVATE: { label: 'Activated an organisation', category: 'people' },
  ORG_ENABLE: { label: 'Enabled an organisation', category: 'people' },
  ORG_DISABLE: { label: 'Disabled an organisation', category: 'people' },
  ORG_EXTEND: { label: 'Extended an organisation’s access', category: 'people' },
  ORG_EXTENSION_REQUEST: { label: 'Requested more access time', category: 'people' },
  ORG_UNIT_CREATE: { label: 'Created a team', category: 'people' },
  ORG_UNIT_DELETE: { label: 'Deleted a team', category: 'people' },
  PROFILE_UPDATE: { label: 'Changed a profile', category: 'people' },
  RETENTION_POLICY_UPDATE: { label: 'Changed the data-retention policy', category: 'people' },
  // Mailboxes and integrations
  GMAIL_CONNECT_STARTED: { label: 'Started connecting a mailbox', category: 'mailboxes' },
  GMAIL_CONNECTED: { label: 'Connected a mailbox', category: 'mailboxes' },
  GMAIL_DISCONNECTED: { label: 'Disconnected a mailbox', category: 'mailboxes' },
  FALLBACK_MAILBOX_ALLOWED: { label: 'Allowed a fallback mailbox', category: 'mailboxes' },
  FALLBACK_MAILBOX_WITHDRAWN: { label: 'Withdrew a fallback mailbox', category: 'mailboxes' },
  INTEGRATION_SETTINGS_UPDATE: { label: 'Changed integration settings', category: 'mailboxes' },
  INTEGRATION_SLACK_TEST: { label: 'Tested the Slack connection', category: 'mailboxes' },
  SERVER_SWITCH: { label: 'Switched the server', category: 'mailboxes' },
  DIGEST_TEST_SENT: { label: 'Sent a test digest', category: 'mailboxes' },
  WEEKLY_REPORT_TEST_SENT: { label: 'Sent a test weekly report', category: 'mailboxes' },
  REPORT_SLACK_TEST_SENT: { label: 'Sent a test Slack report', category: 'mailboxes' },
};

/** The codes whose rows are hidden by default and not counted as a person's "Actions". */
export const HOUSEKEEPING_ACTIONS: string[] = Object.entries(T).filter(([, v]) => v.category === 'housekeeping').map(([k]) => k);

const KNOWN = Object.keys(T);

/** "CAMPAIGN_SEND" -> "Campaign send": a readable fallback for a code that is not in the table yet. */
export function humanizeAction(code: string): string {
  const s = code.toLowerCase().replace(/_/g, ' ').trim();
  return s ? s[0]!.toUpperCase() + s.slice(1) : code;
}

export function actionLabel(code: string): string {
  return T[code]?.label ?? humanizeAction(code);
}

export function actionCategory(code: string): AuditCategory {
  if (T[code]) return T[code].category;
  if (code.startsWith('DATA_CORRECTION_')) return 'data';
  return 'other';
}

export function categoryLabel(c: AuditCategory): string {
  return AUDIT_CATEGORIES.find((x) => x.key === c)?.label ?? 'Other';
}

/** The `where` fragment for the audit-log "view" filter: `important` (default) hides housekeeping, `all` shows everything, or one group. */
export function actionFilter(view: string | null | undefined): { notIn: string[] } | { in: string[] } | null {
  if (!view || view === 'important') return { notIn: HOUSEKEEPING_ACTIONS };
  if (view === 'all') return null;
  if (view === 'other') return { notIn: KNOWN };
  if (AUDIT_CATEGORIES.some((c) => c.key === view)) return { in: KNOWN.filter((k) => T[k]!.category === view) };
  return { notIn: HOUSEKEEPING_ACTIONS };
}

/**
 * A short human detail for a row from its metadata and target: the person, address, name or change that the raw row
 * hides behind an 8-character id. Returns '' when nothing readable is there.
 */
export function describeAudit(action: string, metadata: unknown): string {
  const m = (metadata && typeof metadata === 'object' ? metadata : {}) as Record<string, unknown>;
  const s = (v: unknown) => (typeof v === 'string' && v.trim() ? v.trim() : typeof v === 'number' ? String(v) : '');
  const parts: string[] = [];
  if (s(m.from) && s(m.to)) parts.push(`${s(m.from)} → ${s(m.to)}`);
  for (const k of ['emailAddress', 'email', 'name', 'subject', 'fileName', 'ownerEmail', 'page']) if (s(m[k])) { parts.push(s(m[k])); break; }
  if (s(m.recipients)) parts.push(`${s(m.recipients)} recipients`);
  else if (s(m.queued)) parts.push(`${s(m.queued)} queued`);
  else if (s(m.count)) parts.push(`${s(m.count)} items`);
  else if (s(m.rows)) parts.push(`${s(m.rows)} rows`);
  if (s(m.remarks)) parts.push(`“${s(m.remarks).slice(0, 80)}”`);
  void action;
  return parts.join(' · ');
}
