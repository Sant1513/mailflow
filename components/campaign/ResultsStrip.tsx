'use client';

import { Drill, type DrillSpec } from '@/components/drill/Drill';
import { resultMeasures, type MeasureKey, type ResultStats } from '@/lib/campaigns/resultRates';
import { fmtNumber, fmtTime } from '@/lib/format';
import { DefinitionChangedNote } from '@/components/ui/DefinitionChangedNote';

/**
 * The results of a campaign at the top of its page, whichever view is open (audit VIS-06, VIS-07):
 * Sent / Failed / Opened / Clicked / Replied, each with the number its percentage divides by and a
 * click-through to the rows behind it. A running campaign says so and keeps itself up to date.
 */
const SHOWN: { key: MeasureKey; kind: string; title: string; params?: Record<string, string> }[] = [
  { key: 'sent', kind: 'emails-sent', title: 'Emails sent' },
  { key: 'failed', kind: 'emails-failed', title: 'Emails that failed' },
  { key: 'opened', kind: 'emails-sent', title: 'Emails a person opened', params: { outcome: 'opened' } },
  { key: 'clicked', kind: 'emails-sent', title: 'Emails with a link clicked', params: { outcome: 'clicked' } },
  { key: 'replied', kind: 'emails-sent', title: 'Emails a person replied to', params: { outcome: 'replied' } },
];

export function ResultsStrip({
  campaignId,
  stats,
  live,
  loading,
  asOf,
}: {
  campaignId: string;
  stats: ResultStats | null | undefined;
  /** The campaign is sending right now. */
  live: boolean;
  loading: boolean;
  asOf?: Date | null;
}) {
  const m = stats ? resultMeasures(stats) : null;
  return (
    <section aria-label="Results" className="mb-5 rounded-lg border bg-card p-4" data-campaign-results>
      <div className="mb-3 flex flex-wrap items-center gap-2">
        <h2 className="text-sm font-semibold">Results</h2>
        {live && (
          <span className="inline-flex items-center gap-1 rounded-full bg-success/15 px-2 py-0.5 text-[11px] text-success">
            <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-success" aria-hidden />
            Sending now · updates by itself
          </span>
        )}
        <span className="text-xs text-faint" role="status">
          {loading && !m ? 'Loading…' : asOf ? `as of ${fmtTime(asOf)} India time` : ''}
        </span>
      </div>
      <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-5">
        {SHOWN.map((s) => {
          const x = m?.[s.key];
          const spec: DrillSpec = { kind: s.kind, title: s.title, params: { campaignId, ...(s.params ?? {}) } };
          const tile = (
            <div className="h-full rounded-lg border p-3 transition hover:border-foreground/30" title={x?.tooltip}>
              <div className="text-xs font-medium text-muted-foreground">{x?.label ?? '—'}</div>
              <div className={`mt-0.5 text-2xl font-bold tabular-nums ${s.key === 'failed' && x && x.count > 0 ? 'text-destructive' : 'text-foreground'}`}>
                {x ? fmtNumber(x.count) : '—'}
              </div>
              <div className="mt-0.5 text-xs text-faint">{x ? x.text : ''}</div>
            </div>
          );
          return x && x.count > 0 ? (
            <Drill key={s.key} spec={spec} block>
              {tile}
            </Drill>
          ) : (
            <div key={s.key}>{tile}</div>
          );
        })}
      </div>
      <DefinitionChangedNote date="2026-12-14" className="mt-3">Each percentage now says what it divides by (&quot;of 2,035 delivered&quot;: opened, clicked and replied are shares of the emails that arrived, not of everything sent), and the same measure has one name: Opened (before: Read, Unique opens).</DefinitionChangedNote>
    </section>
  );
}
