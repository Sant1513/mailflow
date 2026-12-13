import { describe, expect, it } from 'vitest';
import { adviceFor, bounceLevel, categoryShare, MIN_SAMPLE, ratePct } from '@/lib/home/thresholds';

describe('bounceLevel / ratePct', () => {
  it('says "too few sends" under the minimum sample instead of a noisy percentage', () => {
    expect(bounceLevel(5, MIN_SAMPLE - 1)).toBe('none');
    expect(ratePct(5, MIN_SAMPLE - 1)).toBeNull();
    expect(ratePct(5, 50)).toBe(10);
  });

  it('bands: under 2% healthy, 2-5 watch, 5-10 high, 10 and over rest', () => {
    expect(bounceLevel(1, 100)).toBe('ok');
    expect(bounceLevel(2, 100)).toBe('watch');
    expect(bounceLevel(5, 100)).toBe('high');
    expect(bounceLevel(10, 100)).toBe('rest');
    expect(bounceLevel(169, 1000)).toBe('rest'); // the audit's 16.9% mailbox
  });
});

describe('categoryShare', () => {
  it('splits policy/spam blocks (reputation) from wrong addresses', () => {
    const s = categoryShare({ USER_UNKNOWN: 457, POLICY_BLOCK: 365, SPAM_BLOCK: 19, OTHER_HARD: 71, DOMAIN_NOT_FOUND: 55, MAILBOX_DISABLED: 29, LEFT_COMPANY: 3, MAILBOX_FULL: 1 });
    expect(s.total).toBe(1000);
    expect(s.reputation).toBe(384);
    expect(s.reputationPct).toBe(38.4); // INS-13: 38% today
    expect(s.addressPct).toBe(61.5);
  });
  it('has no percentages without bounces', () => {
    expect(categoryShare({})).toMatchObject({ total: 0, reputationPct: null, addressPct: null });
  });
});

describe('adviceFor (INS-13: the remedy depends on why mail bounces)', () => {
  it('policy and spam blocks above 10%: reputation advice, not "clean the list"', () => {
    const a = adviceFor({ bounced: 160, sent: 1000, counts: { POLICY_BLOCK: 60, USER_UNKNOWN: 100 } });
    expect(a.tone).toBe('bad');
    expect(a.headline).toMatch(/Rest the mailbox/);
    expect(a.body).toMatch(/Cleaning the list will not fix that/);
  });
  it('mostly wrong addresses: clean the list', () => {
    const a = adviceFor({ bounced: 70, sent: 1000, counts: { USER_UNKNOWN: 60, POLICY_BLOCK: 1, DOMAIN_NOT_FOUND: 9 } });
    expect(a.headline).toMatch(/Clean the list/);
    expect(a.body).toMatch(/do not exist/);
  });
  it('healthy rate with blocks showing up is a warning; healthy otherwise is good', () => {
    expect(adviceFor({ bounced: 10, sent: 1000, counts: { POLICY_BLOCK: 5, USER_UNKNOWN: 5 } }).tone).toBe('warn');
    expect(adviceFor({ bounced: 10, sent: 1000, counts: { USER_UNKNOWN: 10 } }).tone).toBe('good');
  });
  it('too few sends is not judged', () => {
    expect(adviceFor({ bounced: 3, sent: 10, counts: {} }).tone).toBe('info');
  });
  it('bounces without a recorded reason still give a safe instruction', () => {
    const a = adviceFor({ bounced: 100, sent: 500, counts: {} });
    expect(a.body).toMatch(/no recorded reason/);
  });
});
