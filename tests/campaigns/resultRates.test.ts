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
  it('failed divides by the audience; opened, clicked, replied and not opened divide by sent', () => {
    expect(m.failed.text).toBe('2% of 2,100 in the audience');
    expect(m.opened.text).toBe('36% of 2,035 sent');
    expect(m.clicked.text).toBe('0% of 2,035 sent');
    expect(m.unopened.text).toBe('64% of 2,035 sent');
    expect(m.opened.base).toBe('sent');
  });
  it('the percentage equals the same division done by hand (tile = label)', () => {
    expect(m.opened.pct).toBe(Math.round((734 / 2035) * 100));
    expect(m.sent.pct).toBe(Math.round((2035 / 2100) * 100));
  });
  it('a missing base gives words without a made-up percentage', () => {
    const empty = resultMeasures({ ...stats, audience: 0, sent: 0, opens: 0, failed: 0, unopened: 0, delivered: 0 });
    expect(empty.opened.pct).toBeNull();
    expect(empty.opened.text).toBe('of 0 sent');
    expect(empty.sent.text).toBe('of 0 in the audience');
  });
  it('tooltip adds the over-delivered rate when some emails bounced (CAMP-23: 302 of 950 sent = 32%, of 674 delivered = 45%)', () => {
    const bouncy = resultMeasures({ audience: 950, sent: 950, failed: 0, opens: 302, clicks: 0, replied: 0, bounced: 276, delivered: 674, unopened: 648 });
    expect(bouncy.opened.text).toBe('32% of 950 sent');
    expect(bouncy.opened.tooltip).toContain('302 people opened, divided by 950 emails sent = 32%');
    expect(bouncy.opened.tooltip).toContain('Sent includes 276 that bounced; out of 674 delivered it is 45%.');
    // no bounces: no second rate
    expect(m.opened.tooltip).not.toContain('delivered');
  });
});
