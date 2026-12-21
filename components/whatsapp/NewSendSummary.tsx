'use client';

import { Loader2 } from 'lucide-react';
import { CATEGORY_LABEL } from '@/lib/whatsapp/campaign';
import type { CostEstimate } from '@/lib/whatsapp/cost';
import { inr, istShort } from '@/lib/whatsapp/client';

const Line = ({ label, children, strong = false }: { label: React.ReactNode; children: React.ReactNode; strong?: boolean }) => (
  <div className="flex items-baseline justify-between gap-3 py-0.5 text-sm">
    <span className={strong ? 'font-semibold text-foreground' : 'text-muted-foreground'}>{label}</span>
    <b className={`text-right ${strong ? 'text-base text-foreground' : 'font-semibold text-foreground'}`}>{children}</b>
  </div>
);

/** Step 5, the sticky card: what will happen in numbers, what it costs, and the one button. */
export function NewSendSummary({ name, campaignLabel, willSend, skipped, needsLook, cost, hasResult, busy, stale, blocker, scheduledAt, onReview }: {
  name: string;
  campaignLabel: string | null;
  willSend: number;
  skipped: number;
  needsLook: number;
  cost: CostEstimate | null;
  /** A check has come back at least once. */
  hasResult: boolean;
  /** A check is running now. */
  busy: boolean;
  /** The numbers shown are from an earlier check. */
  stale: boolean;
  /** Why the button is off, in plain words; null = it is on. */
  blocker: string | null;
  scheduledAt: string | null;
  onReview: () => void;
}) {
  const dim = stale ? 'opacity-60' : '';
  return (
    <section className="panel p-4" aria-labelledby="newsend-summary-title">
      <h2 id="newsend-summary-title" className="mb-2 text-sm font-semibold text-foreground">5. Review and send</h2>
      <Line label="Send name"><span className="block max-w-[14rem] truncate" title={name}>{name || '—'}</span></Line>
      <Line label="Campaign"><span className="block max-w-[14rem] truncate" title={campaignLabel ?? ''}>{campaignLabel ?? '—'}</span></Line>

      <hr className="my-2 border-border-subtle" />
      <div className={`transition-opacity ${dim}`} aria-live="polite">
        {hasResult ? (
          <>
            <Line label="Will send">{willSend.toLocaleString('en-IN')}</Line>
            <Line label="Needs a look">{needsLook.toLocaleString('en-IN')}</Line>
            <Line label="Skipped (will not be sent)">{skipped.toLocaleString('en-IN')}</Line>
          </>
        ) : (
          <p className="py-1 text-sm text-muted-foreground">{busy ? 'Checking your list…' : 'Numbers appear here once your list is checked.'}</p>
        )}
      </div>

      {cost && hasResult && (
        <>
          <hr className="my-2 border-border-subtle" />
          <div className={`transition-opacity ${dim}`}>
            {cost.lines.length === 0 ? (
              <Line label="Nothing to send yet">{inr(0, 2)}</Line>
            ) : (
              cost.lines.map((l) => (
                <Line key={l.category} label={`${CATEGORY_LABEL[l.category]} · ${l.count.toLocaleString('en-IN')} × ${inr(l.rate)}`}>{inr(l.amount, 2)}</Line>
              ))
            )}
            <Line label={`GST ${cost.gstPercent}%`}>{inr(cost.gst, 2)}</Line>
            <Line label="At most" strong>{inr(cost.total, 2)}</Line>
            <p className="mt-1 text-xs text-muted-foreground">At most {inr(cost.total, 2)} incl. GST. You are charged only for the messages that are delivered.</p>
          </div>
        </>
      )}

      <p className="mt-3 text-xs text-muted-foreground">
        {scheduledAt ? <>Starts on <b className="text-foreground">{istShort(scheduledAt)}</b> (India time), one by one.</> : <>Sends <b className="text-foreground">when you press Send</b> in the next window, one by one.</>}
      </p>
      <button type="button" className="btn-primary mt-3 w-full" disabled={blocker !== null} onClick={onReview}>
        {busy && <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />}
        Review and send
      </button>
      {blocker && <p className="mt-2 text-xs text-warning" role="status">{blocker}</p>}
    </section>
  );
}
