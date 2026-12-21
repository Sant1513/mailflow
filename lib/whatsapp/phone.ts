/**
 * Phone numbers for WhatsApp: whatever people paste from a sheet becomes one canonical form ("+919000000001"), or a plain-words
 * reason why it cannot (docs/whatsapp-sender/DESIGN.md, 6.2). Pure: no database, no network, no extra package.
 *
 * India (+91) has its own strict rule (10 digits starting with 6-9). A number typed with "+" and another country code is kept when its
 * length is plausible (8-15 digits, E.164); MailFlow does not carry a per-country rule book, WhatsApp itself rejects what does not exist
 * and the answer is shown on the row.
 */

export type PhoneResult = { ok: true; e164: string; notes: string[] } | { ok: false; error: string };

const SEPARATORS = /[/,;&|]| and | or /i;

/** 1234567890 and its friends: runs of one digit, and ascending or descending runs, are never real mobile numbers. */
function looksFake(national: string): boolean {
  if (/^(\d)\1+$/.test(national)) return true;
  if (national.length >= 8 && ('01234567890123456789'.includes(national) || '98765432109876543210'.includes(national))) return true;
  return false;
}

/**
 * Cleans one pasted phone value.
 * @param defaultCode calling code used when none is typed (India by default)
 */
export function cleanPhone(raw: unknown, defaultCode = '91'): PhoneResult {
  let s = String(raw ?? '').trim();
  const notes: string[] = [];
  if (!s) return { ok: false, error: 'Phone is empty' };

  // A lead form writes "p:+91...".
  s = s.replace(/^p:\s*/i, '');

  // Two numbers in one cell ("90000 00001 / 90000 00002").
  const parts = s.split(SEPARATORS).map((p) => p.replace(/\D/g, '')).filter((d) => d.length >= 7);
  if (parts.length >= 2) return { ok: false, error: 'Two numbers in one cell: put each person on their own row' };

  // Excel / Sheets turned it into a float: 9000000001.0, 9.000000001E9.
  if (/^\d+(\.\d+)?e\+?\d+$/i.test(s)) {
    s = String(Math.round(Number(s)));
    notes.push('number format fixed');
  } else if (/^\d+\.0+$/.test(s)) {
    s = s.replace(/\.0+$/, '');
    notes.push('".0" removed');
  }

  const plus = s.startsWith('+');
  let digits = s.replace(/\D/g, '');
  // One digit repeated (0000000000, 9999999999) is never a real number, whatever prefix it seems to have.
  if (/^(\d)\1{7,}$/.test(digits)) return { ok: false, error: 'Not a real number' };
  const tidied = /[\s\-().]/.test(s.replace(/^\+/, ''));

  if (plus) {
    if (digits.length < 8 || digits.length > 15) return { ok: false, error: 'Phone with country code is not a valid length' };
    if (digits.startsWith('0')) return { ok: false, error: 'A country code cannot start with 0' };
    if (digits.startsWith('91')) return indian(digits.slice(2), tidied ? [...notes, 'spaces or dashes removed'] : notes);
    return { ok: true, e164: `+${digits}`, notes: tidied ? [...notes, 'spaces or dashes removed'] : notes };
  }

  if (tidied) notes.push('spaces or dashes removed');

  if (digits.startsWith('00')) {
    // 0091..., 00971...: the international prefix.
    digits = digits.slice(2);
    notes.push('leading 00 removed');
    if (digits.length < 8 || digits.length > 15) return { ok: false, error: 'Phone with country code is not a valid length' };
    if (digits.startsWith('0')) return { ok: false, error: 'A country code cannot start with 0' };
    if (digits.startsWith('91')) return indian(digits.slice(2), notes);
    return { ok: true, e164: `+${digits}`, notes };
  }

  if (defaultCode === '91') {
    // National forms of an Indian number.
    if (digits.length === 11 && digits.startsWith('0')) {
      digits = digits.slice(1);
      notes.push('leading 0 removed');
    } else if (digits.length === 13 && digits.startsWith('091')) {
      digits = digits.slice(1);
      notes.push('leading 0 removed');
    }
    if (digits.length === 10) return indian(digits, notes);
    if (digits.length === 12 && digits.startsWith('91')) return indian(digits.slice(2), notes);
    if (digits.length < 10) return { ok: false, error: `Phone too short (${digits.length} digits)` };
    return { ok: false, error: 'Phone has too many digits (add + and the country code for a number outside India)' };
  }

  // Another default country: the number is taken as national, 7 to 12 digits, and gets the code in front.
  if (digits.startsWith(defaultCode) && digits.length > defaultCode.length + 6) return { ok: true, e164: `+${digits}`, notes };
  if (digits.startsWith('0')) {
    digits = digits.slice(1);
    notes.push('leading 0 removed');
  }
  if (digits.length < 7) return { ok: false, error: `Phone too short (${digits.length} digits)` };
  if (digits.length > 12) return { ok: false, error: 'Phone has too many digits' };
  return { ok: true, e164: `+${defaultCode}${digits}`, notes };
}

function indian(national: string, notes: string[]): PhoneResult {
  if (national.length !== 10) return { ok: false, error: national.length < 10 ? `Phone too short (${national.length} digits)` : 'Phone has too many digits' };
  if (looksFake(national)) return { ok: false, error: 'Not a real number' };
  if (!/^[6-9]/.test(national)) return { ok: false, error: 'Indian mobile numbers start with 6, 7, 8 or 9' };
  return { ok: true, e164: `+91${national}`, notes };
}

/** "+919000000001" → "+91 90000 00001"; other countries are shown as stored. */
export function formatPhone(e164: string): string {
  return e164.startsWith('+91') && e164.length === 13 ? `+91 ${e164.slice(3, 8)} ${e164.slice(8)}` : e164;
}

/** Last digits only, for log lines and lists where the whole number is not needed ("+91 ••••• ••001"). */
export function maskPhone(e164: string): string {
  return e164.length > 4 ? `${e164.slice(0, 3)} ••••• ••${e164.slice(-3)}` : e164;
}
