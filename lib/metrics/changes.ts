import { DEFINITIONS_CHANGED_ON } from '@/lib/metrics/types';

/**
 * Numbers whose definition changed in Package B of the dashboard audit (doc 06 rule 6: a visible, dated note).
 * A page shows the entries of its own `page` in a small "what changed" panel (components/metrics/DefinitionChanges.tsx),
 * so nobody reads a moved number as a real change in the business.
 */
export type ChangePage = 'dashboard' | 'campaigns' | 'recruiter' | 'deliverability' | 'reports' | 'performance' | 'organization' | 'admin';

export interface DefinitionChange {
  id: string;
  pages: ChangePage[];
  /** The tile or column. */
  what: string;
  was: string;
  now: string;
  /** The audit finding(s) behind it. */
  findings: string;
}

export const DEFINITION_CHANGES: DefinitionChange[] = [
  {
    id: 'unsubscribes',
    pages: ['dashboard', 'organization', 'admin'],
    what: 'Unsubscribes',
    was: 'Every address on the blocked list, bounces included (8,955 in 30 days for one workspace).',
    now: 'Only people who unsubscribed (151 for the same workspace). Addresses blocked because they bounced have their own tile, "Bounced addresses blocked".',
    findings: 'DASH-01',
  },
  {
    id: 'replies',
    pages: ['dashboard', 'campaigns'],
    what: 'Replies received and Reply rate',
    was: 'Dashboard: all human reply messages, Recruiter Bulk Send included, divided by campaign emails sent (about 1%). A campaign page counted every conversation on its threads, including our own sent copy, and could show 100% replied.',
    now: 'Replies received counts campaign and Quick Send replies only. Reply rate is emails that got a reply from a person (in the same thread and mailbox) divided by delivered emails (about 0.1%). Recruiter Bulk replies are shown on their own.',
    findings: 'DASH-02, CAMP-01',
  },
  {
    id: 'opens',
    pages: ['dashboard', 'campaigns', 'deliverability'],
    what: 'Opened, Open rate, Click rate',
    was: 'Open events divided by emails sent. One email opened five times counted five times, so a campaign could show over 100%.',
    now: 'Delivered emails a person opened (once per email) divided by delivered emails. Opens in the first 60 seconds (link scanners) and emails that bounced are not counted. Total opens (with repeats) is still shown, labelled "Total opens".',
    findings: 'DASH-03, DASH-07, CAMP-03, CAMP-04, CAMP-08, CAMP-14, INS-03',
  },
  {
    id: 'opens-recruiter',
    pages: ['dashboard'],
    what: 'Emails opened and Open rate (from 15 Dec 2026)',
    was: 'Campaign and Quick Send emails only. In a period with no campaign mail they showed 0 while thousands of Recruiter Bulk Send emails were opened, and the list behind them left those out.',
    now: 'For admins, Campaign and Quick Send emails plus the Recruiter Bulk Send individual copies a person opened (same counted-open rule as the Recruiter pages; a Bcc message cannot say who opened it, so it is not in the count or in the rate). The list behind the tile holds both, newest send first, and each tile\'s note shows the split. Everyone else still sees the campaign-only number.',
    findings: 'DASH-03',
  },
  {
    id: 'funnel',
    pages: ['dashboard'],
    what: 'Email outcomes',
    was: 'A ring of Sent, Failed, Queued and Replied that double-counted (a replied email was also sent).',
    now: 'A delivery funnel: every sent email sits in exactly one slice (Bounced, Replied, Opened no reply, Delivered not opened). Failed and Queued are shown beside it.',
    findings: 'DASH-06',
  },
  {
    id: 'conversations',
    pages: ['dashboard', 'performance', 'organization', 'admin', 'reports'],
    what: 'Open conversations',
    was: 'Open, in progress and waiting together (3,547): almost all of it was waiting for a first answer.',
    now: 'Needs reply (open or in progress, 137: the Inbox Open list) and Awaiting reply (waiting for the other person, 3,410) are shown apart. Threads that only hold bounce notices are left out everywhere.',
    findings: 'DASH-04, ADM-03, INS-04, ADM-29',
  },
  {
    id: 'resolution',
    pages: ['dashboard', 'performance'],
    what: 'Resolution rate',
    was: 'Resolved divided by all conversations, including every campaign thread nobody answered (about 2%).',
    now: 'Resolved conversations a person wrote in divided by all conversations a person wrote in.',
    findings: 'DASH-04, INS-04',
  },
  {
    id: 'resolution-time',
    pages: ['performance'],
    what: 'Average resolution time',
    was: 'Created to the conversation\u2019s last edit, labelled approximate (a conversation edited after it was resolved looked slower).',
    now: 'Created to the moment it was resolved (recorded since 14 Dec 2026). A conversation resolved before that has no recorded moment and is left out of the average; the tile says how many of the resolved conversations are in it.',
    findings: 'INS-16',
  },
  {
    id: 'response-times',
    pages: ['dashboard', 'performance', 'admin'],
    what: 'First response, Average response',
    was: 'Time from the first message of any kind to our first outbound message (usually our own campaign email), on a handful of threads.',
    now: 'Time from a person\u2019s first reply to our next message after it. Median and P90 are shown with the number of conversations behind them. The "Avg response" tile is replaced by the median and P90.',
    findings: 'DASH-05, INS-04, INS-08',
  },
  {
    id: 'recruiter-vocabulary',
    pages: ['recruiter', 'dashboard'],
    what: 'Recruiter Bulk Send counts',
    was: '"Sent" meant different things on different screens (141,002 or 165,568) and bounced recruiters were not counted as sent.',
    now: 'Accepted (Gmail took it), Delivered so far (accepted and not bounced), Bounced, Skipped and Waiting, the same on every Recruiter screen.',
    findings: 'REC-02, REC-05, REC-07',
  },
  {
    id: 'recruiter-replies',
    pages: ['recruiter', 'dashboard', 'reports', 'organization'],
    what: 'Recruiters who replied',
    was: 'Three pages counted it three ways: by the exact address emailed, by Gmail thread (a reply from a colleague or an alias counted), and per recruiter. A reply to a follow-up round was credited to every round (about twice the real number).',
    now: 'One definition on the Recruiter pages, the Outreach report and Home: a delivered recruiter whose own address wrote back, once per recruiter per send, out of the recruiters delivered. A reply from a colleague\'s or an alias address is not counted (it is in the Inbox). Recruiter numbers by period count each email by when it was sent, so a send that straddles the edge of a period is split between the two.',
    findings: 'REC-03, REC-08',
  },
  {
    id: 'deliverability',
    pages: ['deliverability', 'reports'],
    what: 'Deliverability and Reports',
    was: 'Campaign emails only (5,084), with Recruiter Bulk Send missing and Quick Send mixed in.',
    now: 'Each channel on its own line (Campaign, Quick Send and, for admins, Recruiter Bulk Send), all from the same cohort.',
    findings: 'INS-01, INS-02, INS-06',
  },
  {
    id: 'org-emails',
    pages: ['organization'],
    what: 'Emails sent per user',
    was: 'Only campaign emails, credited to the campaign\u2019s creator (3% of all sends).',
    now: 'Every email in the send ledger (campaigns, Quick Send, Recruiter Bulk Send and follow-ups), credited to the person who launched it. The total matches the ledger.',
    findings: 'ADM-02',
  },
];

export const changesFor = (page: ChangePage, ids?: string[]): DefinitionChange[] => DEFINITION_CHANGES.filter((c) => c.pages.includes(page) && (!ids || ids.includes(c.id)));

export { DEFINITIONS_CHANGED_ON };
