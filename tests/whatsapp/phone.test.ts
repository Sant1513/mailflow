import { describe, expect, it } from 'vitest';
import { cleanPhone, formatPhone, maskPhone } from '@/lib/whatsapp/phone';

const ok = (raw: unknown, e164: string) => {
  const r = cleanPhone(raw);
  expect(r.ok, `${String(raw)} should be accepted`).toBe(true);
  if (r.ok) expect(r.e164).toBe(e164);
};
const bad = (raw: unknown, words: RegExp) => {
  const r = cleanPhone(raw);
  expect(r.ok, `${String(raw)} should be refused`).toBe(false);
  if (!r.ok) expect(r.error).toMatch(words);
};

describe('cleanPhone: the table in DESIGN 6.2', () => {
  it('takes the plain ten digits as India', () => ok('9000000001', '+919000000001'));

  it('fixes the float and scientific forms a sheet produces', () => {
    ok('9000000001.0', '+919000000001');
    ok('9.000000001E9', '+919000000001');
    ok(9000000001, '+919000000001');
  });

  it('removes spaces, dashes, brackets, 00 and 0 prefixes and the lead-form "p:"', () => {
    ok('+91 90000-00001', '+919000000001');
    ok('(90000) 00001', '+919000000001');
    ok('91-9000000001', '+919000000001');
    ok('0919000000001', '+919000000001');
    ok('09000000001', '+919000000001');
    ok('p:+919000000001', '+919000000001');
    ok('00919000000001', '+919000000001');
  });

  it('says what it cleaned, so the check table can show it', () => {
    const r = cleanPhone('+91 90000-00001');
    expect(r.ok && r.notes.join(' ')).toMatch(/spaces/);
    const f = cleanPhone('9000000001.0');
    expect(f.ok && f.notes.join(' ')).toMatch(/\.0/);
  });

  it('refuses an Indian number that does not start with 6 to 9', () => bad('5000000001', /start with 6, 7, 8 or 9/));

  it('refuses too short and too long', () => {
    bad('900000001', /too short \(9 digits\)/);
    bad('90000000011111', /too many digits/);
    bad('', /empty/i);
    bad(null, /empty/i);
  });

  it('refuses two numbers in one cell', () => {
    bad('9000000001 / 9000000002', /two numbers/i);
    bad('9000000001, 9000000002', /two numbers/i);
    bad('9000000001 and 9000000002', /two numbers/i);
  });

  it('refuses numbers that cannot be real', () => {
    bad('0000000000', /not a real number/i);
    bad('9999999999', /not a real number/i);
    bad('1234567890', /not a real number/i);
    bad('9876543210', /not a real number/i);
  });

  it('keeps another country when it is typed with + and a plausible length', () => {
    ok('+971501234567', '+971501234567');
    ok('+971 50 123 4567', '+971501234567');
    ok('00971501234567', '+971501234567');
    bad('+9715', /valid length/);
    bad('+0971501234567', /country code/i);
  });

  it('applies the strict Indian rule also when the country code 91 is typed', () => {
    bad('+915000000001', /start with 6, 7, 8 or 9/);
    bad('+91900000001', /too short/);
  });

  it('uses another default country code when told to', () => {
    const r = cleanPhone('5551234567', '1');
    expect(r.ok && r.e164).toBe('+15551234567');
  });
});

describe('formatting', () => {
  it('shows an Indian number in the usual groups and leaves others alone', () => {
    expect(formatPhone('+919000000001')).toBe('+91 90000 00001');
    expect(formatPhone('+971501234567')).toBe('+971501234567');
  });
  it('masks a number for places where the whole number is not needed', () => {
    expect(maskPhone('+919000000001')).toBe('+91 ••••• ••001');
  });
});
