import { describe, expect, it } from 'vitest';
import { decideRows, phoneOf, prepareRows, summarise, type CheckCampaign, type EarlierSend, type Knowledge } from '@/lib/whatsapp/check';
import { APPROVED_CAMPAIGNS } from '@/lib/whatsapp/seeds';

const campaigns: CheckCampaign[] = APPROVED_CAMPAIGNS.map((c, i) => ({
  id: ['prep', 'interview', 'optin'][i]!,
  name: c.name,
  sheetName: c.sheetName ?? null,
  bodyText: c.bodyText,
  header: c.header ?? null,
  footer: c.footer ?? null,
  params: c.params,
  repeatDays: c.repeatDays,
  status: 'READY',
}));

const prepRow = (over: Record<string, string> = {}) => ({ Template: 'Prep Call', Name: 'Asha Verma', Phone: '9000000001', Company: 'Acme Labs', Date: '21-12-2026', Time: '6:45 PM - 7:30 PM', Link: 'https://example.com/zoom/001', ...over });

const know = (over: Partial<Knowledge> = {}): Knowledge => ({ optedOut: new Set(), sameMessage: new Map(), sameCampaign: new Map(), now: new Date('2026-12-21T12:00:00Z'), ...over });
const run = (rows: Array<Record<string, string>>, chosen: string, k: Knowledge = know()) => decideRows(prepareRows({ rows, campaigns, chosen }), k);

describe('prepareRows', () => {
  it('reads the phone from whichever name the column has', () => {
    expect(phoneOf({ Mobile: '1' })).toBe('1');
    expect(phoneOf({ 'WhatsApp Number': '2' })).toBe('2');
    expect(phoneOf({ Name: 'x' })).toBe('');
  });

  it('a chosen campaign ignores the Template column; "mixed" reads it, loosely', () => {
    const one = run([prepRow({ Template: 'nonsense' })], 'prep');
    expect(one[0]!.campaign!.id).toBe('prep');
    const mixed = run([prepRow({ Template: ' prep call ' }), prepRow({ Template: 'Opt in', Role: 'Associate', Location: 'Pune' })], 'mixed');
    expect(mixed.map((r) => r.campaign?.id)).toEqual(['prep', 'optin']);
  });

  it('a Template that matches nothing says so with the name it saw', () => {
    const [r] = run([prepRow({ Template: 'Hello Template' })], 'mixed');
    expect(r!).toMatchObject({ state: 'bad', willSend: false, code: 'NO_CAMPAIGN' });
    expect(r!.message).toMatch(/No campaign called "Hello Template"/);
  });

  it('skips archived campaigns', () => {
    const archived = campaigns.map((c) => (c.id === 'prep' ? { ...c, status: 'ARCHIVED' as const } : c));
    const [r] = decideRows(prepareRows({ rows: [prepRow()], campaigns: archived, chosen: 'mixed' }), know());
    expect(r!.code).toBe('NO_CAMPAIGN');
  });
});

describe('decideRows', () => {
  it('a good row will send, with the cleaned phone and the filled text', () => {
    const [r] = run([prepRow()], 'prep');
    expect(r).toMatchObject({ state: 'ok', willSend: true, message: 'Will send', sendKey: 'prep:+919000000001' });
    expect(r!.renderedText).toContain('Company: Acme Labs');
    expect(r!.renderedText).toContain('Mandatory Prep call');
    expect(r!.built!.params).toEqual(['Asha Verma', 'Acme Labs', '21-12-2026', '6:45 PM - 7:30 PM', 'https://example.com/zoom/001']);
  });

  it('a bad phone and a missing value each give their own words', () => {
    const rows = run([prepRow({ Phone: '900000004' }), prepRow({ Time: '' })], 'prep');
    expect(rows[0]!).toMatchObject({ code: 'BAD_PHONE', state: 'bad', willSend: false });
    expect(rows[0]!.message).toMatch(/too short/);
    expect(rows[1]!).toMatchObject({ code: 'MISSING_FIELD', message: 'Missing Time' });
  });

  it('the same person twice in one send: the second is a visible duplicate of the first', () => {
    const rows = run([prepRow(), prepRow({ Phone: '90000 00001', Name: 'Asha V' })], 'prep');
    expect(rows[0]!.willSend).toBe(true);
    expect(rows[1]!).toMatchObject({ code: 'DUPLICATE', willSend: false, message: 'Duplicate of row 1', sendKey: null });
  });

  it('a row that cannot send does not make a later copy a "duplicate"', () => {
    const rows = run([prepRow({ Time: '' }), prepRow()], 'prep');
    expect(rows[0]!.willSend).toBe(false);
    expect(rows[1]!.willSend).toBe(true);
  });

  it('the same number on two different campaigns is two messages, not a duplicate', () => {
    const rows = run([prepRow(), prepRow({ Template: 'Interview scheduled' })], 'mixed');
    expect(rows.map((r) => r.willSend)).toEqual([true, true]);
    expect(rows.map((r) => r.sendKey)).toEqual(['prep:+919000000001', 'interview:+919000000001']);
  });

  it('an opted-out number is never messaged', () => {
    const [r] = run([prepRow()], 'prep', know({ optedOut: new Set(['+919000000001']) }));
    expect(r!).toMatchObject({ code: 'OPTED_OUT', willSend: false, state: 'bad' });
  });

  describe('the exact same message again (always skipped, tests excluded by the caller)', () => {
    const earlier: EarlierSend = { sendName: 'Prep call 21 Dec, batch A (first try)', at: new Date('2026-12-21T12:11:00Z') };
    const pre = prepareRows({ rows: [prepRow()], campaigns, chosen: 'prep' });
    const same = new Map([[`+919000000001:${pre[0]!.hash}`, earlier]]);

    it('is skipped, and the words say when and in which send', () => {
      const [r] = decideRows(pre, know({ sameMessage: same }));
      expect(r!).toMatchObject({ code: 'RECENT', willSend: false, state: 'warn' });
      expect(r!.message).toMatch(/this exact message already went on 21 Dec/);
      expect(r!.message).toMatch(/Prep call 21 Dec, batch A \(first try\)/);
    });

    it('can be sent again when the person ticked that row', () => {
      const [r] = decideRows(pre, know({ sameMessage: same, sendAgain: new Set([1]) }));
      expect(r!.willSend).toBe(true);
      expect(r!.notes.join(' ')).toMatch(/sent again on your say/);
    });

    it('is not triggered by a different date or time: tomorrow\'s prep call goes', () => {
      const [r] = run([prepRow({ Date: '22-12-2026' })], 'prep', know({ sameMessage: same }));
      expect(r!.willSend).toBe(true);
    });
  });

  describe('the same campaign with different details: a notice only, per campaign', () => {
    const at = new Date('2026-12-12T12:00:00Z');
    const optinRow = { Template: 'Opt in', Name: 'Tara Das', Phone: '9000000009', Company: 'Globex', Role: 'Associate', Location: 'Pune', Link: 'https://example.com/c/9' };

    it('Opt in (7 days) shows an amber notice and still sends', () => {
      const k = know({ sameCampaign: new Map([['+919000000009:optin', { sendName: 'Opt in - December shortlist, wave 1', at }]]), now: new Date('2026-12-15T12:00:00Z') });
      const [r] = run([optinRow], 'optin', k);
      expect(r!).toMatchObject({ willSend: true, state: 'warn' });
      expect(r!.message).toMatch(/also got Opt in on 12 Dec/);
    });

    it('is silent after the window, and silent for a daily campaign (0 days)', () => {
      const old = know({ sameCampaign: new Map([['+919000000009:optin', { sendName: 'x', at }]]), now: new Date('2026-12-30T12:00:00Z') });
      expect(run([optinRow], 'optin', old)[0]!.state).toBe('ok');
      const daily = know({ sameCampaign: new Map([['+919000000001:prep', { sendName: 'x', at: new Date('2026-12-21T05:00:00Z') }]]) });
      expect(run([prepRow()], 'prep', daily)[0]!.state).toBe('ok');
    });
  });

  it('notes what was cleaned without blocking', () => {
    const [r] = run([prepRow({ Phone: '+91 90000-00001', Company: 'Acme\n   Labs', Link: 'example.com/zoom' })], 'prep');
    expect(r!.willSend).toBe(true);
    expect(r!.state).toBe('warn');
    expect(r!.notes.join(' | ')).toMatch(/phone cleaned/);
    expect(r!.notes.join(' | ')).toMatch(/new line or extra spaces/);
    expect(r!.notes.join(' | ')).toMatch(/does not start with https/);
    expect(r!.built!.params[1]).toBe('Acme Labs');
  });

  it('counts for the review panel', () => {
    const rows = run([prepRow(), prepRow({ Name: 'B', Phone: '9000000002' }), prepRow({ Phone: '1' }), prepRow({ Template: 'Interview scheduled', Phone: '9000000003' })], 'mixed');
    const s = summarise(rows);
    expect(s).toMatchObject({ total: 4, willSend: 3, skipped: 1 });
    expect(s.byCampaign.map((c) => [c.campaign.id, c.count]).sort()).toEqual([['interview', 1], ['prep', 2]]);
  });
});
