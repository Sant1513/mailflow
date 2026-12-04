import { describe, expect, it } from 'vitest';
import { countedOpens, isOpened, type OpenInput } from '@/lib/recruiterSend/opens';
import { automatedReason, OPEN_SESSION_GAP_MS, OPEN_TOO_FAST_MS } from '@/lib/email/botDetect';

/**
 * The one definition of an "open" of a Recruiter send. The cases are real rows from the owner's send
 * of 4 Dec 2026 (the screenshot: s@lionbridge.com bounced yet "4× opened", scanner hits seconds after
 * sending, 5-7 hits from one reader) plus the edges of each rule.
 */
const SENT = new Date('2026-12-04T01:48:13.409Z');
const sec = (s: number) => new Date(SENT.getTime() + s * 1000);
const row = (o: Partial<OpenInput> & { first?: number; last?: number }): OpenInput => ({
  status: 'SENT',
  sentAt: SENT,
  openCount: 1,
  firstOpenedAt: o.first === undefined ? null : sec(o.first),
  lastOpenedAt: o.last === undefined ? null : sec(o.last),
  ...(({ first: _f, last: _l, ...rest }) => rest)(o),
});

describe('an email that did not get delivered has no opens', () => {
  it('s@lionbridge.com: bounced (5.1.10), 4 hits, first 8 s after sending, last 12 minutes later → none', () => {
    const c = countedOpens(row({ status: 'BOUNCED', openCount: 4, first: 8, last: 12 * 60 + 43 }));
    expect(c).toMatchObject({ count: 0, at: null, ignored: 4, why: 'NOT_DELIVERED' });
    expect(isOpened(row({ status: 'BOUNCED', openCount: 4, first: 8, last: 763 }))).toBe(false);
  });
  it.each(['BOUNCED', 'FAILED', 'SKIPPED', 'QUEUED', 'PENDING', 'CANCELLED'])('%s never shows an open, however late the hit', (status) => {
    expect(countedOpens(row({ status, openCount: 1, first: 5 * 3600, last: 5 * 3600 })).count).toBe(0);
  });
});

describe('a scanner in the first minute is not a reader', () => {
  it('every hit within a minute of sending → not opened', () => {
    // sa@pythian.com: 5 hits, first at 5 s, last at 10 s
    expect(countedOpens(row({ openCount: 5, first: 5, last: 10 }))).toMatchObject({ count: 0, ignored: 5, why: 'SCANNER_ONLY' });
    // schapman@thorntontomasetti.com: 5 hits between 38 s and 50 s
    expect(isOpened(row({ openCount: 5, first: 38, last: 50 }))).toBe(false);
  });
  it('a hit at 59.999 s is early, one at exactly a minute is a reading', () => {
    expect(isOpened(row({ openCount: 1, first: 59.999, last: 59.999 }))).toBe(false);
    expect(isOpened(row({ openCount: 1, first: OPEN_TOO_FAST_MS / 1000, last: OPEN_TOO_FAST_MS / 1000 }))).toBe(true);
  });
  it('first hit by the scanner, later hits by the reader: the scanner hit is dropped', () => {
    // support@go.ooo: 6 hits, first 20 s, last 86 minutes after sending
    const c = countedOpens(row({ openCount: 6, first: 20, last: 86 * 60 }));
    expect(c.count).toBeLessThan(6);
    expect(c.count).toBeGreaterThanOrEqual(1);
    expect(c.at).toEqual(sec(86 * 60)); // the time shown is a real hit, not the scanner's
    expect(c.ignored).toBe(6 - c.count);
  });
  it('a single hit after the first minute is one reading, shown at its own time', () => {
    expect(countedOpens(row({ openCount: 1, first: 300, last: 300 }))).toMatchObject({ count: 1, at: sec(300), ignored: 0, why: null });
  });
});

describe('repeat views are one reading', () => {
  it('5 hits within 5 minutes of the first real one → 1', () => {
    // talent@sliceit.com: 5 hits, first 7 s, last 5 min after sending
    expect(countedOpens(row({ openCount: 5, first: 7, last: 5 * 60 }))).toMatchObject({ count: 1 });
  });
  it('hits hours apart are separate readings, at most one per 30 minutes', () => {
    // ujjwal.raina@tracxn.com: 7 hits, first 6 s, last 104 minutes after sending
    const c = countedOpens(row({ openCount: 7, first: 6, last: 104 * 60 }));
    expect(c.count).toBe(1 + Math.floor((104 * 60 - OPEN_TOO_FAST_MS / 1000) / (OPEN_SESSION_GAP_MS / 1000)));
    expect(c.count).toBe(4);
  });
  it('never more readings than hits', () => {
    expect(countedOpens(row({ openCount: 2, first: 600, last: 10 * 3600 })).count).toBe(2);
  });
  it('a reader on several days counts each day', () => {
    expect(countedOpens(row({ openCount: 3, first: 3600, last: 3 * 86400 })).count).toBe(3);
  });
});

describe('what the rule cannot know', () => {
  it('without times it shows what is stored rather than guessing', () => {
    expect(countedOpens({ status: 'SENT', sentAt: null, openCount: 2, firstOpenedAt: null, lastOpenedAt: null })).toMatchObject({ count: 2 });
  });
  it('no hits, no opens', () => {
    expect(countedOpens(row({ openCount: 0 }))).toMatchObject({ count: 0, ignored: 0, why: null });
  });
  it('a missing last hit falls back to the first', () => {
    expect(countedOpens({ status: 'SENT', sentAt: SENT, openCount: 1, firstOpenedAt: sec(900), lastOpenedAt: null })).toMatchObject({ count: 1, at: sec(900) });
  });
});

describe('the hit classifier agrees with the rule (new hits are filtered one by one)', () => {
  const at = (s: number) => sec(s);
  const edge = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/42.0.2311.135 Safari/537.36 Edge/12.246 Mozilla/5.0';
  const chrome109 = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/109.0.0.0 Safari/537.36';
  const gmail = 'Mozilla/5.0 (Windows NT 5.1; rv:11.0) Gecko Firefox/11.0 (via ggpht.com GoogleImageProxy)';
  const realChrome = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Safari/537.36';

  it('any hit in the first minute is automated, even Gmail’s image proxy and an ordinary browser', () => {
    for (const ua of [gmail, realChrome, chrome109]) expect(automatedReason({ type: 'OPEN', userAgent: ua, sentAt: SENT, at: at(20) })).toMatch(/within a minute/);
    expect(automatedReason({ type: 'OPEN', userAgent: gmail, sentAt: SENT, at: at(61) })).toBeNull();
  });
  it('Microsoft’s scanner signatures are caught on a second pass too', () => {
    expect(automatedReason({ type: 'OPEN', userAgent: edge, sentAt: SENT, at: at(3600) })).toMatch(/Defender/);
    expect(automatedReason({ type: 'OPEN', userAgent: chrome109, sentAt: SENT, at: at(180) })).toMatch(/Defender/);
    // …but a Chrome 109 hit hours later is left alone, as is any other browser
    expect(automatedReason({ type: 'OPEN', userAgent: chrome109, sentAt: SENT, at: at(3 * 3600) })).toBeNull();
    expect(automatedReason({ type: 'OPEN', userAgent: realChrome, sentAt: SENT, at: at(180) })).toBeNull();
  });
  it('Apple Mail Privacy Protection (the bare "Mozilla/5.0" relay) is flagged, not counted as a reading', () => {
    expect(automatedReason({ type: 'OPEN', userAgent: 'Mozilla/5.0', sentAt: SENT, at: at(40 * 3600) })).toMatch(/Apple Mail Privacy/);
    expect(automatedReason({ type: 'CLICK', userAgent: 'Mozilla/5.0', sentAt: SENT, at: at(40 * 3600) })).toBeNull();
  });
  it('a hit stamped just before the send time is a scanner; one long before it is a wrong send time and left alone', () => {
    expect(automatedReason({ type: 'OPEN', userAgent: realChrome, sentAt: SENT, at: at(-2) })).toMatch(/within a minute/);
    expect(automatedReason({ type: 'OPEN', userAgent: realChrome, sentAt: SENT, at: at(-3600) })).toBeNull();
  });
});
