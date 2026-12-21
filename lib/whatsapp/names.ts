/**
 * A Send is one named run (docs/whatsapp-sender/DESIGN.md, 7.2.2). The name is required, 3 to 80 characters, and unique in the company
 * ignoring capitals and spacing, so one name always means one send.
 */
export const NAME_MIN = 3;
export const NAME_MAX = 80;

/** Trimmed, single spaces. */
export const tidyName = (name: string): string => name.replace(/\s+/g, ' ').trim();

/** The uniqueness key: tidy and lower case. */
export const nameKey = (name: string): string => tidyName(name).toLowerCase();

export function validateSendName(name: string): { ok: true; name: string; key: string } | { ok: false; error: string } {
  const n = tidyName(name);
  if (!n) return { ok: false, error: 'Give this send a name. You will search for it later.' };
  if (n.length < NAME_MIN) return { ok: false, error: `A little longer, please (at least ${NAME_MIN} characters).` };
  if (n.length > NAME_MAX) return { ok: false, error: `Keep it under ${NAME_MAX} characters.` };
  return { ok: true, name: n, key: n.toLowerCase() };
}

/** "21 Dec" in India time. */
export function shortDate(d: Date): string {
  return new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'short', timeZone: 'Asia/Kolkata' }).format(d);
}

/** One-click ideas under the name box: the campaign and today's date, with the usual endings. */
export function nameIdeas(campaignName: string | null, now: Date = new Date()): string[] {
  const base = `${campaignName ?? 'WhatsApp send'} ${shortDate(now)}`;
  return [base, `${base}, batch A`, `${base}, batch B`, `${base}, morning`];
}

/** The name of a test send: unique by the second, so two tests of one campaign never collide. */
export function testSendName(campaignName: string, now: Date = new Date()): string {
  const t = new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false, timeZone: 'Asia/Kolkata' }).format(now);
  return `Test: ${campaignName}, ${t.replace(',', '')}`;
}
