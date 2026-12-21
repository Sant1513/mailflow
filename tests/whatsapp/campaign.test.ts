import { describe, expect, it } from 'vitest';
import { campaignInputSchema, campaignProblems, changeSummary, needsRetest, snapshotOf, syncParams, type CampaignInput } from '@/lib/whatsapp/campaign';
import { APPROVED_CAMPAIGNS } from '@/lib/whatsapp/seeds';
import { blankParam } from '@/lib/whatsapp/values';
import { nameIdeas, nameKey, testSendName, validateSendName } from '@/lib/whatsapp/names';
import { DEFAULT_RATES, estimateCost, inr, ratesFrom } from '@/lib/whatsapp/cost';

const prep = (): CampaignInput => structuredClone(APPROVED_CAMPAIGNS.find((c) => c.name === 'Prep call')!);

describe('campaign editor rules', () => {
  it('every approved campaign passes the input schema and has no problems', () => {
    for (const c of APPROVED_CAMPAIGNS) {
      expect(campaignInputSchema.safeParse(c).success, c.name).toBe(true);
      expect(campaignProblems(c), c.name).toEqual([]);
    }
  });

  it('a block appears for every {{n}} and goes when the placeholder goes, keeping what was typed', () => {
    const c = prep();
    const more = syncParams(c.bodyText + '\nExtra: {{6}}', c.params);
    expect(more.map((p) => p.n)).toEqual([1, 2, 3, 4, 5, 6]);
    expect(more[5]).toEqual(blankParam(6));
    expect(more[0]!.col).toBe('Name');
    const fewer = syncParams('Hi {{1}}', c.params);
    expect(fewer.map((p) => p.n)).toEqual([1]);
  });

  it('lists what stops a send, in plain words', () => {
    const c = prep();
    c.params[3]!.col = '';
    expect(campaignProblems(c)).toContain('Pick the sheet column that fills {{4}}');
    const gap = { ...prep(), bodyText: 'Hi {{1}} {{3}}' };
    expect(campaignProblems(gap).join(' ')).toMatch(/no gap/);
    const nofix = prep();
    nofix.params[2] = { ...nofix.params[2]!, onEmpty: 'text', fallback: '' };
    expect(campaignProblems(nofix).join(' ')).toMatch(/fixed text/);
    const extra = prep();
    extra.params.push(blankParam(9));
    expect(campaignProblems(extra).join(' ')).toMatch(/\{\{9\}\} is set up but not in the text/);
  });

  it('rejects what WhatsApp would reject', () => {
    expect(campaignInputSchema.safeParse({ ...prep(), bodyText: 'x'.repeat(1025) }).success).toBe(false);
    expect(campaignInputSchema.safeParse({ ...prep(), footer: 'x'.repeat(61) }).success).toBe(false);
    expect(campaignInputSchema.safeParse({ ...prep(), buttonText: 'x'.repeat(26) }).success).toBe(false);
    expect(campaignInputSchema.safeParse({ ...prep(), providerCampaignName: '  ' }).success).toBe(false);
    expect(campaignInputSchema.safeParse({ ...prep(), category: 'SOMETHING' }).success).toBe(false);
  });
});

describe('back to "Not tested yet" (DESIGN 7.2.1)', () => {
  it('changes of the AiSensy name, key, address or payload mapping need a new test', () => {
    const before = prep();
    const name = { ...prep(), providerCampaignName: 'prepcall_2' };
    expect(needsRetest(before, name, false)).toBe(true);
    expect(needsRetest(before, { ...prep(), keyMode: 'OWN' }, false)).toBe(true);
    expect(needsRetest(before, { ...prep(), endpoint: 'https://other.example.com' }, false)).toBe(true);
    const col = prep();
    col.params[1]!.col = 'Employer';
    expect(needsRetest(before, col, false)).toBe(true);
    const prefix = prep();
    prefix.params[1]!.prefix = 'At ';
    expect(needsRetest(before, prefix, false)).toBe(true);
    expect(needsRetest(before, prep(), true)).toBe(true);
  });

  it('other edits keep it Ready: label, example, extras, category text', () => {
    const before = prep();
    const edit = prep();
    edit.params[0]!.label = 'First name';
    edit.params[0]!.example = 'Someone Else';
    edit.source = 'another source';
    edit.repeatDays = 3;
    edit.footer = 'Masai Placements!';
    edit.name = 'Prep call (daily)';
    expect(needsRetest(before, edit, false)).toBe(false);
  });

  it('writes one line for the History panel', () => {
    const before = prep();
    expect(changeSummary(null, before, false)).toBe('Created');
    const after = prep();
    after.params[3]!.fmt = 'upper';
    expect(changeSummary(before, after, false)).toBe('payload mapping changed');
    expect(changeSummary(before, prep(), false)).toBe('Saved without changes to the message');
    expect(changeSummary(before, prep(), true)).toMatch(/own key replaced/);
  });

  it('a version snapshot never contains a key', () => {
    const c = { ...prep(), keyMode: 'OWN' as const, apiKey: 'eyJfakeHeader123.fakePayload4567.fakeSig89' };
    expect(JSON.stringify(snapshotOf(c))).not.toContain('eyJ');
    expect(snapshotOf(c)).not.toHaveProperty('apiKey');
  });
});

describe('send names', () => {
  it('needs 3 to 80 characters, ignoring extra spaces', () => {
    expect(validateSendName('')).toMatchObject({ ok: false });
    expect(validateSendName('ab')).toMatchObject({ ok: false });
    expect(validateSendName('x'.repeat(81))).toMatchObject({ ok: false });
    expect(validateSendName('  Prep   call  21 Dec ')).toEqual({ ok: true, name: 'Prep call 21 Dec', key: 'prep call 21 dec' });
  });

  it('one name is one send: capitals and spacing do not make a new name', () => {
    expect(nameKey('Prep Call 21 Dec')).toBe(nameKey('  prep   call 21 DEC '));
  });

  it('offers ideas from the campaign and the date in India time', () => {
    const ideas = nameIdeas('Prep call', new Date('2026-12-21T19:00:00Z'));
    expect(ideas[0]).toBe('Prep call 22 Dec');
    expect(ideas).toContain('Prep call 22 Dec, batch B');
  });

  it('names tests so two tests of one campaign never share a name', () => {
    const a = testSendName('Prep call', new Date('2026-12-21T12:30:05Z'));
    const b = testSendName('Prep call', new Date('2026-12-21T12:30:06Z'));
    expect(a).toMatch(/^Test: Prep call, /);
    expect(a).not.toBe(b);
  });
});

describe('cost', () => {
  it('adds GST on top and counts per category', () => {
    const e = estimateCost({ MARKETING: 100, UTILITY: 200 }, DEFAULT_RATES, 18);
    expect(e.lines).toEqual([
      { category: 'MARKETING', count: 100, rate: 1.09, amount: 109 },
      { category: 'UTILITY', count: 200, rate: 0.145, amount: 29 },
    ]);
    expect(e.subtotal).toBe(138);
    expect(e.gst).toBe(24.84);
    expect(e.total).toBe(162.84);
  });

  it('is zero for nothing, and leaves out empty categories', () => {
    expect(estimateCost({ MARKETING: 0 }, DEFAULT_RATES).total).toBe(0);
    expect(estimateCost({}, DEFAULT_RATES).lines).toEqual([]);
  });

  it('fills missing or odd stored rates from the defaults', () => {
    expect(ratesFrom({ MARKETING: 2, UTILITY: 'x', AUTHENTICATION: -1 })).toEqual({ MARKETING: 2, UTILITY: 0.145, AUTHENTICATION: 0.145 });
    expect(ratesFrom(null)).toEqual(DEFAULT_RATES);
  });

  it('shows rupees with the digits asked for', () => {
    expect(inr(162.84)).toBe('Rs 162.84');
    expect(inr(0.145, 3)).toBe('Rs 0.145');
    expect(inr(1413.2)).toBe('Rs 1,413.20');
  });
});
