import { describe, expect, it } from 'vitest';
import { blankParam, buildMessage, cleanText, exampleRow, formatValue, pickColumn, type CampaignParam } from '@/lib/whatsapp/values';
import { formatPieces, placeholderProblem, placeholdersOf, renderBody, renderMessage } from '@/lib/whatsapp/render';
import { textHash } from '@/lib/whatsapp/hash';
import { APPROVED_CAMPAIGNS } from '@/lib/whatsapp/seeds';

const P = (n: number, col: string, o: Partial<CampaignParam> = {}): CampaignParam => ({ ...blankParam(n), col, label: col, ...o });

describe('cleanText', () => {
  it('turns new lines, tabs and long gaps into one space', () => {
    expect(cleanText('Dubai\n   (remote)')).toBe('Dubai (remote)');
    expect(cleanText('a\tb')).toBe('a b');
    expect(cleanText('a      b')).toBe('a b');
    expect(cleanText('  Acme  ')).toBe('Acme');
    expect(cleanText(null)).toBe('');
  });
  it('leaves normal short gaps alone', () => expect(cleanText('Acme  Labs')).toBe('Acme  Labs'));
});

describe('pickColumn', () => {
  it('matches the header without caring about capitals, edge spaces or a BOM', () => {
    expect(pickColumn({ ' NAME ': 'Asha' }, 'name')).toBe('Asha');
    expect(pickColumn({ '\uFEFFName': 'Asha' }, 'Name')).toBe('Asha');
  });
  it('accepts the aliases of the slot', () => {
    expect(pickColumn({ 'Full name': 'Asha' }, 'Name', 'Full name, Student')).toBe('Asha');
    expect(pickColumn({ Student: 'Asha' }, 'Name', 'Full name, Student')).toBe('Asha');
  });
  it('gives an empty text when the column is not there', () => expect(pickColumn({ Phone: '1' }, 'Name')).toBe(''));
});

describe('formatValue', () => {
  it('formats as asked', () => {
    expect(formatValue('ASHA verma', 'title')).toBe('Asha Verma');
    expect(formatValue('mary-anne o', 'title')).toBe('Mary-Anne O');
    expect(formatValue('Acme', 'upper')).toBe('ACME');
    expect(formatValue('Time 6 PM', 'asTyped')).toBe('Time 6 PM');
  });
});

describe('buildMessage: the order of work per slot', () => {
  it('puts the prefix in front of a value (Opt in: New Opportunity from - Company)', () => {
    const b = buildMessage([P(1, 'Name'), P(2, 'Company', { prefix: 'New Opportunity from - ' })], { Name: 'Asha', Company: 'Acme Labs' });
    expect(b.params).toEqual(['Asha', 'New Opportunity from - Acme Labs']);
    expect(b.missing).toEqual([]);
  });

  it('never sends an empty value: the slot is missing, and the prefix is not sent alone', () => {
    const b = buildMessage([P(1, 'Name'), P(2, 'Company', { prefix: 'New Opportunity from - ', label: 'Company line' })], { Name: 'Asha', Company: '   ' });
    expect(b.missing).toEqual(['Company line']);
    expect(b.params[1]).toBe('');
  });

  it('uses the fixed text when the cell is empty and the slot says so (and no prefix on the fixed text)', () => {
    const b = buildMessage([P(1, 'Role', { onEmpty: 'text', fallback: 'open', prefix: 'Role: ' })], { Role: '' });
    expect(b.params).toEqual(['open']);
    expect(b.missing).toEqual([]);
    expect(b.values[0]!.fromSheet).toBe(false);
  });

  it('still blocks when onEmpty is text but no fixed text was given', () => {
    const b = buildMessage([P(1, 'Role', { onEmpty: 'text', fallback: '  ' })], {});
    expect(b.missing).toEqual(['Role']);
  });

  it('keeps Date and Time exactly as typed', () => {
    const b = buildMessage([P(1, 'Date'), P(2, 'Time')], { Date: '21-12-2026', Time: '6:45 PM - 7:30 PM' });
    expect(b.params).toEqual(['21-12-2026', '6:45 PM - 7:30 PM']);
  });

  it('cleans new lines and says so', () => {
    const b = buildMessage([P(1, 'Location')], { Location: 'Dubai\n   (remote)' });
    expect(b.params).toEqual(['Dubai (remote)']);
    expect(b.dirty).toBe(true);
  });

  it('flags a link without https and a very long value, without blocking', () => {
    const b = buildMessage([P(1, 'Link', { fmt: 'url' }), P(2, 'Note')], { Link: 'example.com/zoom', Note: 'x'.repeat(201) });
    expect(b.values[0]!.badLink).toBe(true);
    expect(b.values[1]!.long).toBe(true);
    expect(b.missing).toEqual([]);
  });
});

describe('exampleRow', () => {
  it('has a phone, the template name and every column with its example', () => {
    const r = exampleRow([P(1, 'Name', { example: 'Asha Verma' })], 'Prep Call');
    expect(r).toEqual({ Phone: '9000000001', Template: 'Prep Call', Name: 'Asha Verma' });
  });
});

describe('placeholders and rendering', () => {
  it('finds the placeholders in order, once each', () => expect(placeholdersOf('Hi {{1}}, {{2}} {{ 1 }} {{3}}')).toEqual([1, 2, 3]));

  it('requires numbering without a gap', () => {
    expect(placeholderProblem('Hi {{1}} {{2}}')).toBeNull();
    expect(placeholderProblem('Hi {{1}} {{3}}')).toMatch(/no gap/);
    expect(placeholderProblem('No placeholders')).toBeNull();
  });

  it('fills the text and leaves an unknown placeholder visible', () => {
    expect(renderBody('Hi {{1}}, {{2}}, {{3}}', ['Asha', 'Acme'])).toBe('Hi Asha, Acme, {{3}}');
  });

  it('renders header, body and footer as one message', () => {
    expect(renderMessage({ header: 'Mandatory Prep call', bodyText: 'Hi {{1}}', footer: 'Masai Placements' }, ['Asha'])).toBe('Mandatory Prep call\n\nHi Asha\n\nMasai Placements');
    expect(renderMessage({ header: null, bodyText: 'Hi {{1}}', footer: null }, ['Asha'])).toBe('Hi Asha');
  });

  it('hashes the person and the exact text: another number or another word is another message', () => {
    const a = textHash('+919000000001', 'Hi Asha');
    expect(a).toBe(textHash('+919000000001', 'Hi Asha'));
    expect(a).not.toBe(textHash('+919000000002', 'Hi Asha'));
    expect(a).not.toBe(textHash('+919000000001', 'Hi Asha!'));
  });

  it('splits WhatsApp formatting for the preview bubble', () => {
    const k = formatPieces('Join *now*: https://example.com/z _soon_').map((p) => `${p.kind}:${p.text}`);
    expect(k).toEqual(['plain:Join ', 'bold:now', 'plain:: ', 'link:https://example.com/z', 'plain: ', 'italic:soon']);
  });
});

describe('the three approved campaigns', () => {
  it('fill their own texts completely from the example rows', () => {
    for (const c of APPROVED_CAMPAIGNS) {
      const b = buildMessage(c.params, exampleRow(c.params, c.sheetName));
      expect(b.missing, c.name).toEqual([]);
      expect(renderMessage(c, b.params), c.name).not.toMatch(/\{\{\d+\}\}/);
      expect(placeholderProblem(c.bodyText), c.name).toBeNull();
    }
  });

  it('keep the parameter orders of the old script', () => {
    const cols = (name: string) => APPROVED_CAMPAIGNS.find((c) => c.name === name)!.params.map((p) => p.col);
    expect(cols('Opt in')).toEqual(['Name', 'Company', 'Role', 'Location', 'Link']);
    expect(cols('Prep call')).toEqual(['Name', 'Company', 'Date', 'Time', 'Link']);
    expect(cols('Interview scheduled')).toEqual(['Name', 'Company', 'Date', 'Time']);
    expect(APPROVED_CAMPAIGNS.find((c) => c.name === 'Opt in')!.params[1]!.prefix).toBe('New Opportunity from - ');
  });
});
