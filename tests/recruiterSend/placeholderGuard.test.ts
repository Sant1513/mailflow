import { describe, expect, it } from 'vitest';
import { leftoverPlaceholders, placeholderMessage } from '@/lib/recruiterSend/placeholderGuard';

const texts = (...s: string[]) => leftoverPlaceholders(...s).map((p) => p.text);

describe('leftoverPlaceholders', () => {
  it('finds bracket blanks a template left behind', () => {
    expect(texts('Hi [Name], we would like to talk to [Company] about hiring.')).toEqual(['[Name]', '[Company]']);
    expect(texts('Please see [Insert link here] for the details')).toEqual(['[Insert link here]']);
    expect(texts('Drive on [DATE]')).toEqual(['[DATE]']);
    expect(texts('Call us on [XXXX]')).toEqual(['[XXXX]']);
  });

  it('leaves ordinary brackets alone', () => {
    expect(texts('Attached: [PDF] and [1] and [see below]')).toEqual([]);
    expect(texts('<!--[if mso]><table><tr><td><![endif]-->Hello there')).toEqual([]);
  });

  it('finds single braces, double angles and percent names', () => {
    expect(texts('Hello {name}, welcome to {Company Name}')).toEqual(['{name}', '{Company Name}']);
    expect(texts('Dear <<First Name>>')).toEqual(['<<First Name>>']);
    expect(texts('Dear %FIRSTNAME%,')).toEqual(['%FIRSTNAME%']);
  });

  it('does not read a {{Column}} variable as a blank', () => {
    expect(texts('Hi {{Name}}, about {{Company | your company}}')).toEqual([]);
  });

  it('ignores CSS, scripts, URL escapes and comments', () => {
    expect(texts('<style>p { color: red } a{display}</style><p>Hello</p>')).toEqual([]);
    expect(texts('<a href="https://x.com/a%20b%2Fc?q=1">link</a>')).toEqual([]);
    expect(texts('<!-- [Name] --><p>Hello</p>')).toEqual([]);
  });

  it('finds a blank left inside a link', () => {
    expect(texts('<p>Apply <a href="[Link]">here</a></p>')).toEqual(['[Link]']);
    expect(texts('<img src="{url}">')).toEqual(['{url}']);
  });

  it('finds XXX and lorem ipsum', () => {
    expect(texts('Package: XXX LPA')).toEqual(['XXX']);
    expect(texts('Lorem ipsum dolor sit amet')).toEqual(['Lorem ipsum']);
  });

  it('finds a greeting with no name in it, in plain text and after the tags are removed', () => {
    expect(texts('Hi ,\n\nWe are writing to you')).toEqual(['Hi ,']);
    expect(texts('<p>Dear&nbsp;,</p>')).toEqual(['Dear ,']);
    expect(texts('Hello, I wanted to ask about the drive. Hi, again.')).toEqual([]);
  });

  it('lists each blank once, across the subject and the message', () => {
    expect(texts('Drive for [Company]', 'Hi, about [company] and [Company]')).toEqual(['[Company]']);
  });

  it('is empty for a normal email and for nothing at all', () => {
    expect(leftoverPlaceholders('Placement drive 18-19 Dec', '<p>Hi {{First name | there}},</p><p>We have 40 students ready. Regards, Priya</p>')).toEqual([]);
    expect(leftoverPlaceholders(null, undefined, '')).toEqual([]);
  });
});

describe('placeholderMessage', () => {
  it('is null when nothing is left and a sentence naming them when something is', () => {
    expect(placeholderMessage([])).toBeNull();
    const msg = placeholderMessage(leftoverPlaceholders('[Name] and [Company]'))!;
    expect(msg).toContain('“[Name]”, “[Company]”');
    expect(msg).toContain('exactly as written');
  });

  it('shortens a long list', () => {
    const many = Array.from({ length: 11 }, (_, i) => `[Name ${String.fromCharCode(97 + i)}]`).join(' ');
    expect(leftoverPlaceholders(many)).toHaveLength(11);
    expect(placeholderMessage(leftoverPlaceholders(many))).toContain('and 3 more');
  });
});
