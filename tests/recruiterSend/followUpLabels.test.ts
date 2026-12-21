import { describe, expect, it } from 'vitest';
import { audienceLabel, plainSendName, roundLabel } from '@/lib/recruiterSend/ui';

/** The words the Follow-up pages use (lib/recruiterSend/ui.ts): "Round 2" and "Copy of Copy of Copy of…" confused the team. */
describe('roundLabel', () => {
  it('round 1 is the first email, round 2 the first follow-up (the same number the name says)', () => {
    expect(roundLabel(1)).toBe('First email');
    expect(roundLabel(0)).toBe('First email');
    expect(roundLabel(2)).toBe('Follow-up 1');
    expect(roundLabel(4)).toBe('Follow-up 3');
  });
});

describe('plainSendName', () => {
  it('drops stacked "Copy of" and a leading "Follow-up N ·", keeps the rest', () => {
    expect(plainSendName('Copy of Copy of Copy of Recruiter send · 30 Nov 2026')).toBe('Recruiter send · 30 Nov 2026');
    expect(plainSendName('Follow-up 1 · Copy of Recruiter send · set 25 30 Nov 2026')).toBe('Recruiter send · set 25 30 Nov 2026');
    expect(plainSendName('Follow-up 2 · Follow-up 1 · Recruiter send')).toBe('Recruiter send');
    expect(plainSendName('December 26 Soft check email & Ticket confirmation')).toBe('December 26 Soft check email & Ticket confirmation');
  });
  it('never returns an empty name', () => {
    expect(plainSendName('Copy of ')).toBe('Copy of ');
    expect(plainSendName('')).toBe('');
  });
});

describe('audienceLabel', () => {
  it('says in words who a follow-up goes to, for the new list of groups and the first version\'s single names', () => {
    expect(audienceLabel('NO_REPLY_OPENED,NO_REPLY_UNOPENED,NO_REPLY_UNKNOWN')).toBe('Everyone who has not replied');
    expect(audienceLabel('NOT_REPLIED')).toBe('Everyone who has not replied');
    expect(audienceLabel('NO_REPLY_OPENED,NO_REPLY_UNOPENED,NO_REPLY_UNKNOWN,REPLIED')).toBe('Everyone');
    expect(audienceLabel('EVERYONE')).toBe('Everyone');
    expect(audienceLabel('NO_REPLY_OPENED')).toBe('Opened it, no reply');
    expect(audienceLabel('NOT_REPLIED_UNOPENED')).toBe('Did not open it, no reply');
    expect(audienceLabel('REPLIED')).toBe('Recruiters who replied');
    expect(audienceLabel('NO_REPLY_OPENED,REPLIED')).toBe('2 groups of recruiters');
  });
  it('nothing saved gives nothing', () => {
    expect(audienceLabel(null)).toBe('');
    expect(audienceLabel('')).toBe('');
  });
});
