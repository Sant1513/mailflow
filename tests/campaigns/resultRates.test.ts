import { describe, expect, it } from 'vitest';
import { resultMeasures, type ResultStats } from '@/lib/campaigns/resultRates';

// The rendered check's campaign: audience 2,100, sent 2,035, failed 40, 734 openers, none clicked or replied yet.
const stats: ResultStats = { audience: 2100, sent: 2035, failed: 40, skipped: 25, opens: 734, clicks: 0, replied: 0, bounced: 0, delivered: 2035, unopened: 1301 };

describe('resultMeasures: every percentage states its base', () => {
  const m = resultMeasures(stats);
  it('sent is a share of the audience, not "100% of audience"', () => {
    expect(m.sent.text).toBe('97% of 2,100 in the audience');
    expect(m.sent.count).toBe(2035);
  });
  it('failed divides by the audience; opened, clicked, replied and not opened divide by delivered (the metric dictionary)', () => {
    expect(m.failed.text).toBe('2% of 2,100 in the audience');
    expect(m.opened.text).toBe('36% of 2,035 delivered');
    expect(m.clicked.text).toBe('0% of 2,035 delivered');
    expect(m.unopened.text).toBe('64% of 2,035 delivered');
    expect(m.opened.base).toBe('delivered');
  });
  it('the percentage equals the same division done by hand (tile = label)', () => {
    expect(m.opened.pct).toBe(Math.round((734 / 2035) * 100));
    expect(m.sent.pct).toBe(Math.round((2035 / 2100) * 100));
  });
  it('a missing base gives words without a made-up percentage', () => {
    const empty = resultMeasures({ ...stats, audience: 0, sent: 0, opens: 0, failed: 0, unopened: 0, delivered: 0 });
    expect(empty.opened.pct).toBeNull();
    expect(empty.opened.text).toBe('of 0 delivered');
    expect(empty.sent.text).toBe('of 0 in the audience');
  });
  it('the rate is over delivered emails, and the tooltip says how many bounced (CAMP-23: 302 of 674 delivered = 45%, not 302 of 950 sent = 32%)', () => {
    const bouncy = resultMeasures({ audience: 950, sent: 950, failed: 0, opens: 302, clicks: 0, replied: 0, bounced: 276, delivered: 674, unopened: 648 });
    expect(bouncy.opened.text).toBe('45% of 674 delivered');
    expect(bouncy.opened.tooltip).toContain('302 people opened, divided by 674 emails delivered = 45%');
    expect(bouncy.opened.tooltip).toContain('Delivered is sent minus the 276 that bounced.');
    // no bounces: no extra sentence
    expect(m.opened.tooltip).not.toContain('bounced');
  });
});
