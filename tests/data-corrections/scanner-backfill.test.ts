import { describe, expect, it } from 'vitest';
import { automatedReason } from '../../lib/email/botDetect';
import { RECRUITER_EXACT_FROM, judge, report, type Plan } from '../../scripts/data-corrections/scanner-backfill';

const T0 = Date.UTC(2026, 9, 1, 8, 0, 0);
const WIN109 = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/109.0.0.0 Safari/537.36';

describe('judge: the back-fill asks the same question the write path asks', () => {
  const cases: { name: string; type: 'OPEN' | 'CLICK'; ua: string | null; ageMs: number | null }[] = [
    { name: 'Apple Mail Privacy Protection', type: 'OPEN', ua: 'Mozilla/5.0', ageMs: 3_600_000 },
    { name: 'within a minute', type: 'OPEN', ua: 'Mozilla/5.0 (X11; Linux x86_64) Chrome/126.0', ageMs: 20_000 },
    { name: 'just before the send was stamped', type: 'OPEN', ua: 'Mozilla/5.0 (X11; Linux x86_64) Chrome/126.0', ageMs: -30_000 },
    { name: 'long before (wrong send time): a person', type: 'OPEN', ua: 'Mozilla/5.0 (X11; Linux x86_64) Chrome/126.0', ageMs: -300_000 },
    { name: 'Defender second pass', type: 'OPEN', ua: WIN109, ageMs: 300_000 },
    { name: 'Defender UA much later: a person', type: 'OPEN', ua: WIN109, ageMs: 7_200_000 },
    { name: 'Gmail image proxy, later: a person', type: 'OPEN', ua: 'Mozilla/5.0 (Windows NT 5.1; rv:11.0) Gecko Firefox/11.0 (via ggpht.com GoogleImageProxy)', ageMs: 7_200_000 },
    { name: 'no user agent', type: 'OPEN', ua: null, ageMs: 7_200_000 },
    { name: 'send time unknown', type: 'OPEN', ua: 'Mozilla/5.0 (X11; Linux x86_64) Chrome/126.0', ageMs: null },
    { name: 'click within seconds', type: 'CLICK', ua: 'Mozilla/5.0 (X11; Linux x86_64) Chrome/126.0', ageMs: 5_000 },
    { name: 'script click', type: 'CLICK', ua: 'python-requests/2.31', ageMs: 3_600_000 },
  ];
  for (const c of cases) {
    it(c.name, () => {
      const sentMs = c.ageMs === null ? null : T0;
      const createdMs = T0 + (c.ageMs ?? 0);
      const viaWritePath = automatedReason({ type: c.type, userAgent: c.ua, sentAt: sentMs === null ? null : new Date(sentMs), at: new Date(createdMs) });
      expect(judge({ type: c.type, userAgent: c.ua, createdMs, sentMs })).toBe(viaWritePath);
    });
  }
});

describe('cut-off', () => {
  it('is the first hit kept whole on production, as the database stores it (UTC wall clock)', () => {
    expect(RECRUITER_EXACT_FROM).toBe('2026-12-04 10:09:28.448');
  });
});

describe('report', () => {
  const plan: Plan = {
    includeClicks: false, cutoff: RECRUITER_EXACT_FROM, columnPresent: false, planHash: 'f'.repeat(64),
    events: {
      scanned: 5200, openScanned: 4940, clickScanned: 260, alreadyFlagged: 442, flaggedButRuleSaysPerson: 0,
      toFlag: Array.from({ length: 3 }, (_, i) => ({ id: `e${i}`, reason: 'opened within a minute of sending', org: 'o' })),
      clickWouldFlagNotApplied: 6, byReason: { 'opened within a minute of sending': 3 },
      before: { humanOpenEvents: 10, sendsOpenedByPerson: 8, recipientsOpenedByPerson: 7 }, after: { humanOpenEvents: 7, sendsOpenedByPerson: 5, recipientsOpenedByPerson: 4 },
      byMonth: { '2026-10': { before: 10, after: 7 } },
    },
    blasts: { total: 87, withGroups: 76, withOpens: 71, alreadyEstimated: 0, toFlag: [{ id: 'b', org: 'o' }], straddling: 20, preOnly: 37, postOnly: 14, preGroups: 42050, preOpenCount: 56796, firstStoredHit: RECRUITER_EXACT_FROM },
  };

  it('prints counts, before/after and the pending migration, and nothing personal', () => {
    const text = report(plan, 'TITLE');
    expect(text).toContain('TITLE');
    expect(text).toContain('WOULD BE FLAGGED NOW (OPEN only)');
    expect(text).toContain('10  ->         7');
    expect(text).toContain('MISSING (deploy migration 20261214100000 first; dry-run still works)');
    expect(text).toContain('42,050');
    expect(text).not.toContain('@');
    expect(text).not.toContain('WARNING'); // first stored hit equals the cut-off
  });

  it('warns when the cut-off is not the first stored hit', () => {
    expect(report({ ...plan, blasts: { ...plan.blasts, firstStoredHit: '2026-12-05 00:00:00.000' } }, 'T')).toContain('WARNING');
  });
});
