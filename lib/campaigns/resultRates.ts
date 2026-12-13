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
  base: 'audience' | 'sent' | 'delivered';
  baseCount: number;
  /** "of 2,035 delivered" */
  baseLabel: string;
  /** "36% of 2,035 delivered" (or "of 2,035 delivered" with no percentage when the base is 0) */
  text: string;
  /** Longer plain explanation for a hover or screen reader. */
  tooltip: string;
}

function rate(n: number, of: number): number | null {
  return of > 0 ? Math.round((n / of) * 100) : null;
}

export function resultMeasures(s: ResultStats): Record<MeasureKey, Measure> {
  const make = (key: MeasureKey, label: string, count: number, base: 'audience' | 'sent' | 'delivered', verb: string): Measure => {
    const baseCount = base === 'audience' ? s.audience : base === 'delivered' ? s.delivered : s.sent;
    const pct = rate(count, baseCount);
    const baseLabel = `of ${fmtNumber(baseCount)} ${base === 'audience' ? 'in the audience' : base}`;
    const text = pct === null ? baseLabel : `${fmtPercent(pct)} ${baseLabel}`;
    let tooltip = `${fmtNumber(count)} ${verb}, divided by ${fmtNumber(baseCount)} ${base === 'audience' ? 'people in the audience' : base === 'delivered' ? 'emails delivered' : 'emails sent'}${pct === null ? '.' : ` = ${fmtPercent(pct)}.`}`;
    // The metric dictionary (lib/metrics/engagement.ts) divides opened, clicked and replied by delivered emails: sent minus bounced.
    if (base === 'delivered' && s.bounced > 0) tooltip += ` Delivered is sent minus the ${fmtNumber(s.bounced)} that bounced.`;
    return { key, label, count, pct, base, baseCount, baseLabel, text, tooltip };
  };
  return {
    sent: make('sent', 'Sent', s.sent, 'audience', 'sent'),
    failed: make('failed', 'Failed', s.failed, 'audience', 'failed'),
    opened: make('opened', 'Opened', s.opens, 'delivered', 'people opened'),
    clicked: make('clicked', 'Clicked', s.clicks, 'delivered', 'people clicked'),
    replied: make('replied', 'Replied', s.replied, 'delivered', 'delivered emails got a reply'),
    unopened: make('unopened', 'Not opened', s.unopened, 'delivered', 'delivered with no open recorded'),
  };
}
