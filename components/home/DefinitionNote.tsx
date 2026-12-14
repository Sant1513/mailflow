import { Info } from 'lucide-react';
import { MIN_SAMPLE } from '@/lib/home/thresholds';

/** The date the numbers on the new Home and health pages were defined (shown next to every number that moved, doc 06 rule 6). */
export const HOME_DEFINITIONS_CHANGED_ON = '14 Dec 2026';

/**
 * "How these numbers are counted": the plain-words definitions and the dated note of what changed against the old Dashboard.
 * A person who sees a different number here than on the Dashboard finds the reason here.
 */
export function DefinitionNote({ health = false }: { health?: boolean }) {
  return (
    <details className="panel p-4 text-xs text-muted-foreground" data-testid="definitions">
      <summary className="flex cursor-pointer items-center gap-1.5 text-sm font-medium text-foreground">
        <Info size={14} aria-hidden /> How these numbers are counted
        <span className="ml-2 rounded-full bg-muted px-2 py-0.5 text-[10px] font-semibold text-muted-foreground">definitions set {HOME_DEFINITIONS_CHANGED_ON}</span>
      </summary>
      <div className="mt-3 space-y-3">
        <ul className="list-disc space-y-1 pl-5">
          <li>
            <strong className="text-foreground">The period</strong> is whole India-time days, today included; the dates are printed under the filters. A rolling window (the delivery strip) says so.
          </li>
          <li>
            <strong className="text-foreground">Emails sent</strong> are emails that left a mailbox in the period: one per person per send, from campaigns, Quick Send and (for admins) Recruiter Bulk Send.
          </li>
          <li>
            <strong className="text-foreground">Bounced</strong> are those same emails whose address then hard-bounced (found by the mailbox scan, even if it arrived after the period). <strong className="text-foreground">Delivered</strong> is sent minus bounced. A rate is always a count from these emails divided by these emails, so it cannot pass 100%.
          </li>
          <li>
            <strong className="text-foreground">Unsubscribed</strong> counts people who opted out after being emailed in the period, once per person.
          </li>
          {health && (
            <li>
              A mailbox or channel with fewer than {MIN_SAMPLE} sends shows &quot;too few sends&quot; instead of a percentage. Bands: 2% watch, 5% high, 10% rest the mailbox. Policy and spam blocks above 10% of the bounces mean the sender is distrusted: cleaning the list will not fix that.
            </li>
          )}
          <li>
            <strong className="text-foreground">Opened</strong> is delivered campaign and Quick Send emails a person opened (not a link scanner, not within a minute of sending) divided by delivered emails, and <strong className="text-foreground">Replies received</strong> are human replies in the period: both are the shared definitions the Dashboard, Reports and Deliverability use. In the Recruiter row, <strong className="text-foreground">Recruiters who replied</strong> counts delivered recruiters whose own address wrote back, once per recruiter per send, the same number as the Recruiter pages and the Outreach report; a reply from a colleague or an alias is not counted (it is in the Inbox).
          </li>
        </ul>
        <p>
          <strong className="text-foreground">Changed {HOME_DEFINITIONS_CHANGED_ON}:</strong> these pages count bounces and unsubscribes against the same emails across all channels (the old Deliverability page covered campaigns only, about 3% of the sends), by India-time days. Numbers here can differ from the Dashboard&apos;s, which still counts the last 30 days as a rolling window and shows replies and unsubscribes its own way.
        </p>
      </div>
    </details>
  );
}
