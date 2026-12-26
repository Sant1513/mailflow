import { describe, expect, it } from 'vitest';
import { FOLLOW_UP_DUE_AFTER_DAYS, FOLLOW_UP_DUE_UNTIL_DAYS, followUpDue } from '@/lib/recruiterSend/followUpDue';

const NOW = new Date('2026-12-26T10:00:00Z');
const daysAgo = (d: number) => new Date(NOW.getTime() - d * 86_400_000 - 60_000);
const base = { round: 1, followUps: 0, sent: 100, replied: 10 };

describe('followUpDue', () => {
  it('is due once a first email finished the set number of days ago and recruiters have not replied', () => {
    const r = followUpDue({ ...base, completedAt: daysAgo(FOLLOW_UP_DUE_AFTER_DAYS) }, NOW);
    expect(r).toEqual({ due: true, daysSince: FOLLOW_UP_DUE_AFTER_DAYS, notReplied: 90 });
  });

  it('is not due before that, nor after the moment has passed', () => {
    expect(followUpDue({ ...base, completedAt: daysAgo(FOLLOW_UP_DUE_AFTER_DAYS - 1) }, NOW).due).toBe(false);
    expect(followUpDue({ ...base, completedAt: daysAgo(FOLLOW_UP_DUE_UNTIL_DAYS) }, NOW).due).toBe(true);
    expect(followUpDue({ ...base, completedAt: daysAgo(FOLLOW_UP_DUE_UNTIL_DAYS + 1) }, NOW).due).toBe(false);
  });

  it('is not due when somebody already started a follow-up (a draft counts) or when it is not a first email', () => {
    expect(followUpDue({ ...base, followUps: 1, completedAt: daysAgo(6) }, NOW).due).toBe(false);
    expect(followUpDue({ ...base, round: 2, completedAt: daysAgo(6) }, NOW).due).toBe(false);
  });

  it('is not due when everybody replied, when nothing was sent, or when there is no finish time', () => {
    expect(followUpDue({ ...base, replied: 100, completedAt: daysAgo(6) }, NOW).due).toBe(false);
    expect(followUpDue({ ...base, sent: 0, replied: 0, completedAt: daysAgo(6) }, NOW).due).toBe(false);
    expect(followUpDue({ ...base, completedAt: null }, NOW)).toEqual({ due: false, daysSince: null, notReplied: 90 });
  });

  it('never counts a negative number of recruiters who have not replied', () => {
    expect(followUpDue({ ...base, sent: 5, replied: 9, completedAt: daysAgo(6) }, NOW)).toEqual({ due: false, daysSince: 6, notReplied: 0 });
  });

  it('reads a finish time that came over the API as text', () => {
    expect(followUpDue({ ...base, completedAt: daysAgo(5).toISOString() }, NOW).due).toBe(true);
    expect(followUpDue({ ...base, completedAt: 'not a date' }, NOW).daysSince).toBeNull();
  });
});
