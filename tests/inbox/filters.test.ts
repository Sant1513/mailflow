import { describe, expect, it } from 'vitest';
import { advancedCount, advancedWhere, cleanDay, NO_ADVANCED, parseInboxAdvanced } from '@/lib/inbox/filters';

const params = (o: Record<string, string>) => new URLSearchParams(o);

describe('Inbox advanced filters: reading the request', () => {
  it('nothing set means no filter', () => {
    const a = parseInboxAdvanced(params({}));
    expect(a).toEqual(NO_ADVANCED);
    expect(advancedWhere(a)).toEqual([]);
    expect(advancedCount(a)).toBe(0);
  });

  it('keeps only real calendar days', () => {
    expect(cleanDay('2026-12-14')).toBe('2026-12-14');
    expect(cleanDay(' 2026-12-14 ')).toBe('2026-12-14');
    expect(cleanDay('2026-02-31')).toBe('');
    expect(cleanDay('14/12/2026')).toBe('');
    expect(cleanDay('2026-12-14T10:00:00Z')).toBe('');
    expect(cleanDay(null)).toBe('');
  });

  it('swaps reversed ends and trims and caps the sender', () => {
    const a = parseInboxAdvanced(params({ from: '2026-12-14', to: '2026-12-01', sender: `  ${'x'.repeat(300)}  ` }));
    expect(a.from).toBe('2026-12-01');
    expect(a.to).toBe('2026-12-14');
    expect(a.sender).toHaveLength(120);
  });

  it('ignores values it does not know', () => {
    const a = parseInboxAdvanced(params({ dateBy: 'sideways', source: 'everything', from: 'yesterday' }));
    expect(a).toEqual(NO_ADVANCED);
  });
});

describe('Inbox advanced filters: the conditions', () => {
  it('sender matches the other party address, the contact name or the contact address, any case, part of a word', () => {
    const [c] = advancedWhere(parseInboxAdvanced(params({ sender: 'DrillBit' })));
    const has = { contains: 'DrillBit', mode: 'insensitive' };
    expect(c).toEqual({ OR: [{ recipientEmail: has }, { contact: { name: has } }, { contact: { primaryEmail: has } }] });
  });

  it('a date range is India days with both ends included, on the last message by default', () => {
    const [c] = advancedWhere(parseInboxAdvanced(params({ from: '2026-12-01', to: '2026-12-14' })));
    expect(c).toEqual({ lastMessageAt: { gte: new Date('2026-12-01T00:00:00+05:30'), lt: new Date('2026-12-15T00:00:00+05:30') } });
    // The To day itself is in: 23:59 IST on 14 Dec is before the bound, 00:00 on the 15th is not.
    const lt = (c as { lastMessageAt: { lt: Date } }).lastMessageAt.lt;
    expect(new Date('2026-12-14T23:59:59+05:30') < lt).toBe(true);
    expect(new Date('2026-12-15T00:00:00+05:30') < lt).toBe(false);
  });

  it('one open end is allowed, and "first message" moves the range to when it started', () => {
    expect(advancedWhere(parseInboxAdvanced(params({ from: '2026-12-10' })))).toEqual([{ lastMessageAt: { gte: new Date('2026-12-10T00:00:00+05:30') } }]);
    expect(advancedWhere(parseInboxAdvanced(params({ to: '2026-12-10', dateBy: 'first' })))).toEqual([{ firstMessageAt: { lt: new Date('2026-12-11T00:00:00+05:30') } }]);
  });

  it('source splits recruiter conversations from the rest', () => {
    expect(advancedWhere(parseInboxAdvanced(params({ source: 'recruiter' })))).toEqual([{ recruiterBlastId: { not: null } }]);
    expect(advancedWhere(parseInboxAdvanced(params({ source: 'other' })))).toEqual([{ recruiterBlastId: null }]);
  });

  it('all together: one condition each, and the badge counts a date range once', () => {
    const a = parseInboxAdvanced(params({ sender: 'a@b.co', from: '2026-12-01', to: '2026-12-02', source: 'recruiter' }));
    expect(advancedWhere(a)).toHaveLength(3);
    expect(advancedCount(a)).toBe(3);
  });
});
