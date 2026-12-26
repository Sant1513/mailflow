import { describe, expect, it } from 'vitest';
import { ownTextOf, parseReturnDate, stillAway } from '@/lib/recruiterSend/awayDate';

// A Saturday: 26 December 2026.
const RECEIVED = new Date('2026-12-26T08:00:00Z');
const day = (iso: string) => new Date(`${iso}T00:00:00Z`);
const parse = (text: string, at: Date = RECEIVED) => parseReturnDate(text, at);

describe('parseReturnDate', () => {
  it('reads the usual sentences', () => {
    expect(parse('I am out of the office until 5 January 2027 with limited access to email.')).toEqual(day('2027-01-05'));
    expect(parse('Thank you for your email. I will be back on January 12, 2027.')).toEqual(day('2027-01-12'));
    expect(parse('I will return on the 4th of January 2027 and reply then.')).toEqual(day('2027-01-04'));
    expect(parse('On leave till 02/01/2027, please contact the HR desk.')).toEqual(day('2027-01-02'));
    expect(parse('Automatic reply: Out of office until 2027-01-08')).toEqual(day('2027-01-08'));
  });

  it('places a date written without a year after the day the answer came', () => {
    expect(parse('Out of office until 5 Jan')).toEqual(day('2027-01-05'));
    expect(parse('Back on 28 Dec')).toEqual(day('2026-12-28'));
    expect(parse('I return on Jan 3rd.')).toEqual(day('2027-01-03'));
  });

  it('takes the end of a "from … to …" range', () => {
    expect(parse('I will be on leave from 20 Dec to 4 Jan 2027.')).toEqual(day('2027-01-04'));
    expect(parse('Away from 24/12/2026 to 03/01/2027.')).toEqual(day('2027-01-03'));
    expect(parse('Out of office Mon 28 Dec - Fri 1 Jan.')).toEqual(day('2027-01-01'));
  });

  it('reads day-first numbers, and a second number above 12 as the day', () => {
    expect(parse('Back on 05/01/2027')).toEqual(day('2027-01-05'));
    expect(parse('Back on 01/13/2027')).toEqual(day('2027-01-13'));
    expect(parse('Back on 5.1.27')).toEqual(day('2027-01-05'));
  });

  it('puts a bare weekday on the next such day after the answer came', () => {
    expect(parse('I will be back on Monday.')).toEqual(day('2026-12-28'));
    expect(parse('Back next Saturday')).toEqual(day('2027-01-02'));
    // A weekday written beside its date is that date.
    expect(parse('Back on Monday, 4 January 2027')).toEqual(day('2027-01-04'));
    expect(parse('Returning 11 January (Monday).')).toEqual(day('2027-01-11'));
  });

  it('is null when no date follows a word that says "back / until"', () => {
    expect(parse('Thanks for your message. I am currently out of office and will reply soon.')).toBeNull();
    expect(parse('Please call me on 9876543210 or write by 5 January about the drive.')).toBeNull();
    expect(parse('Contact priya@corp.in. Our drive is on 18 Jan.')).toBeNull();
  });

  it('ignores the email that was answered, quoted below the reply', () => {
    const text = 'I am out of office until 4 January 2027.\n\nOn Fri, 18 Dec 2026 at 10:00 Masai Team <team@masai.com> wrote:\n> Join our drive until 31 December';
    expect(parse(text)).toEqual(day('2027-01-04'));
    expect(parse('I am away.\n> Join the drive back on 20 Dec')).toBeNull();
    expect(ownTextOf('hello\n> quoted')).toBe('hello\n');
  });

  it('does not believe a date far in the past or far ahead', () => {
    expect(parse('Back on 1 March 2025')).toBeNull();
    expect(parse('Back on 1 March 2029')).toBeNull();
    expect(parse('Back on 31 February 2027')).toBeNull();
  });

  it('does not read a time as a year', () => {
    expect(parse('Back on 5 Jan 18:30 IST')).toEqual(day('2027-01-05'));
  });
});

describe('stillAway', () => {
  it('counts the return day itself as back', () => {
    const until = day('2027-01-05');
    expect(stillAway(until, new Date('2027-01-04T23:59:00Z'))).toBe(true);
    expect(stillAway(until, new Date('2027-01-05T00:00:00Z'))).toBe(false);
    expect(stillAway(null, RECEIVED)).toBe(false);
  });
});
