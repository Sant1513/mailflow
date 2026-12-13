import { fmtNumber, fmtPercent } from '@/lib/format';

/**
 * The percentages on a campaign's results, each with the number it divides by written next to it
 * (audit VIS-07, CAMP-23). The same measure has one name on every screen (Opened, not Read / Unique
 * opens / Opened) and a rate never appears without its base ("36% of 2,035 sent"), so a percentage can
 * always be checked against the tile beneath it.
 *
 * This file does not decide what counts as an open or a reply (that is the metric dictionary); it
 * only turns the counts the analytics call returns into labelled rates.
 */
export interface ResultStats {
  audience: number;
  sent: number;
  failed: number;
  skipped?: number;
  opens: number;
  clicks: number;
  replied: number;
  bounced: number;
  delivered: number;
  unopened: number;
  totalOpens?: number;
  totalClicks?: number;
}

export type MeasureKey = 'sent' | 'failed' | 'opened' | 'clicked' | 'replied' | 'unopened';

export interface Measure {
  key: MeasureKey;
  /** The one name used for this measure everywhere. */
  label: string;
  count: number;
  /** Whole percent (rounded), or null when there is nothing to divide by. */
  pct: number | null;
  base: 'audience' | 'sent';
  baseCount: number;
  /** "of 2,035 sent" */
  baseLabel: string;
  /** "36% of 2,035 sent" (or "of 2,035 sent" with no percentage when the base is 0) */
  text: string;
  /** Longer plain explanation for a hover or screen reader. */
  tooltip: string;
}

function rate(n: number, of: number): number | null {
  return of > 0 ? Math.round((n / of) * 100) : null;
}

export function resultMeasures(s: ResultStats): Record<MeasureKey, Measure> {
  const make = (key: MeasureKey, label: string, count: number, base: 'audience' | 'sent', verb: string): Measure => {
    const baseCount = base === 'audience' ? s.audience : s.sent;
    const pct = rate(count, baseCount);
    const baseLabel = `of ${fmtNumber(baseCount)} ${base === 'audience' ? 'in the audience' : 'sent'}`;
    const text = pct === null ? baseLabel : `${fmtPercent(pct)} ${baseLabel}`;
    let tooltip = `${fmtNumber(count)} ${verb}, divided by ${fmtNumber(baseCount)} ${base === 'audience' ? 'people in the audience' : 'emails sent'}${pct === null ? '.' : ` = ${fmtPercent(pct)}.`}`;
    // CAMP-23: sent includes bounced emails; show the rate over delivered as information, not as the headline.
    if (base === 'sent' && s.bounced > 0 && s.delivered > 0 && s.delivered !== s.sent) {
      const dp = rate(count, s.delivered);
      tooltip += ` Sent includes ${fmtNumber(s.bounced)} that bounced; out of ${fmtNumber(s.delivered)} delivered it is ${fmtPercent(dp)}.`;
    }
    return { key, label, count, pct, base, baseCount, baseLabel, text, tooltip };
  };
  return {
    sent: make('sent', 'Sent', s.sent, 'audience', 'sent'),
    failed: make('failed', 'Failed', s.failed, 'audience', 'failed'),
    opened: make('opened', 'Opened', s.opens, 'sent', 'people opened'),
    clicked: make('clicked', 'Clicked', s.clicks, 'sent', 'people clicked'),
    replied: make('replied', 'Replied', s.replied, 'sent', 'conversations got a reply'),
    unopened: make('unopened', 'Not opened', s.unopened, 'sent', 'sent with no open recorded'),
  };
}
