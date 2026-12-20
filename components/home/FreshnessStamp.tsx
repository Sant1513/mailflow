import Link from '@/components/ui/AppLink';
import { AlertTriangle, Clock } from 'lucide-react';
import type { Freshness } from '@/lib/home/homeData';
import { HOME_CACHE_MS } from '@/lib/home/homeData';
import { agoText, istStamp } from '@/components/home/format';

/**
 * When these numbers were computed and how fresh the mailboxes behind them are (DASH-12): the first thing to look at when a count
 * looks too low. Replies and bounces only appear after a mailbox has been read, so an unread mailbox means undercounted numbers.
 */
export function FreshnessStamp({ fresh }: { fresh: Freshness }) {
  const seconds = Math.round(HOME_CACHE_MS / 1000);
  return (
    <div className="flex flex-wrap items-center gap-x-4 gap-y-1.5 text-xs text-muted-foreground" data-testid="freshness">
      <span className="inline-flex items-center gap-1.5">
        <Clock size={12} aria-hidden /> Numbers as of <strong className="font-semibold text-foreground">{istStamp(fresh.generatedAt)}</strong> (India time), refreshed at most every {seconds} seconds
      </span>
      {fresh.mailboxes > 0 && (
        <span>
          {fresh.mailboxes} mailbox{fresh.mailboxes === 1 ? '' : 'es'} read for replies and bounces; the oldest was read {fresh.oldestReadAt ? agoText(fresh.oldestReadAt, fresh.generatedAt) : 'never'}
        </span>
      )}
      {fresh.unreadOver24h > 0 && (
        <Link href="/deliverability-health#mailboxes" className="inline-flex items-center gap-1 rounded-full bg-destructive/15 px-2 py-0.5 font-semibold text-destructive">
          <AlertTriangle size={11} aria-hidden /> {fresh.unreadOver24h} mailbox{fresh.unreadOver24h === 1 ? '' : 'es'} not read for over a day: replies and bounces from {fresh.unreadOver24h === 1 ? 'it' : 'them'} are missing
        </Link>
      )}
    </div>
  );
}
