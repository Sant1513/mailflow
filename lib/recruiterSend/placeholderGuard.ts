/**
 * Text that was meant to be filled in and was not: "[Name]", "[Company]", "[Insert link]", "{name}", "<<Name>>",
 * "%FIRSTNAME%", "XXX", "Lorem ipsum", and a greeting with nothing in it ("Hi ,").
 *
 * The {{Column}} variables are checked on their own (lib/recruiterSend/personalize.ts: an unknown column or a BCC send
 * that uses one blocks the start, an empty value skips that recruiter). This catches what that check cannot see: a
 * template copied from somewhere else whose blanks are written another way, which would otherwise go out to every
 * recruiter exactly as written, with the brackets in it.
 *
 * Pure text in, list out: used by the editor (a warning while typing), the start route (it refuses unless the admin
 * confirmed) and the tests.
 */

export interface LeftoverPlaceholder {
  /** The text as it stands in the email (shortened). */
  text: string;
  kind: 'bracket' | 'brace' | 'angle' | 'percent' | 'filler' | 'empty-greeting';
}

/** What a "[...]" has to start with to count as a blank to fill in (so "[PDF]" or "[1]" are left alone). */
const BRACKET_WORDS =
  /^(insert|your|enter|add|type|paste|replace|put|fill|name|first ?name|last ?name|full ?name|recruiter|company|designation|role|position|job|date|time|link|url|title|email|phone|city|location|college|batch|salary|ctc|drive|event|course|placeholder|todo|tbd|x{2,})\b/i;

const MAX_LISTED = 8;

/** The text a reader sees: comments, scripts and styles dropped, tags removed, entities for a space turned into one. */
function visibleText(source: string): string {
  return source
    .replace(/<!--[\s\S]*?-->/g, ' ')
    .replace(/<(script|style)\b[\s\S]*?<\/\1>/gi, ' ')
    .replace(/<[^>]*>/g, ' ')
    .replace(/&nbsp;|&#160;|&#xa0;/gi, ' ');
}

/** Attribute values worth checking too: a link left as href="[Link]" or src="{url}". */
function attributeValues(source: string): string {
  const out: string[] = [];
  for (const m of source.replace(/<!--[\s\S]*?-->/g, ' ').matchAll(/\b(?:href|src)\s*=\s*(?:"([^"]*)"|'([^']*)')/gi)) out.push(m[1] ?? m[2] ?? '');
  return out.join('\n');
}

const shorten = (s: string) => (s.length > 60 ? `${s.slice(0, 57)}…` : s);

export function leftoverPlaceholders(...sources: (string | null | undefined)[]): LeftoverPlaceholder[] {
  const found = new Map<string, LeftoverPlaceholder>();
  const add = (text: string, kind: LeftoverPlaceholder['kind']) => {
    const key = text.trim().toLowerCase();
    if (key && !found.has(key)) found.set(key, { text: shorten(text.trim()), kind });
  };
  for (const source of sources) {
    if (!source) continue;
    // {{Column}} variables have their own check: they are swapped for a plain word, so "{Name}" inside "{{Name}}" is not read
    // as a blank and "Hi {{First name | there}}," is not read as a greeting with nothing in it.
    const withoutVariables = source.replace(/\{\{[^{}]*\}\}/g, 'value').replace(/<!--[\s\S]*?-->/g, ' ');
    // "<<Name>>" is not a tag a reader could see, so it is looked for before the tags are taken out.
    for (const m of withoutVariables.matchAll(/<<\s*([^<>\n]{1,40}?)\s*>>/g)) add(m[0], 'angle');
    for (const m of withoutVariables.matchAll(/&lt;&lt;\s*([^&\n]{1,40}?)\s*&gt;&gt;/g)) add(m[0], 'angle');
    let text = `${visibleText(withoutVariables)}\n${attributeValues(withoutVariables)}`;

    for (const m of text.matchAll(/\[([^\[\]\n]{1,40})\]/g)) {
      if (!BRACKET_WORDS.test(m[1]!.trim())) continue;
      add(m[0], 'bracket');
      // Taken out so the filler / greeting checks below do not report the same blank again ("Hi [Name]," is one blank, not two).
      text = text.replace(m[0], 'blank');
    }
    // One brace pair around a plain word or two ("{name}", "{Company Name}"); CSS and code have a colon, a semicolon or digits in them.
    for (const m of text.matchAll(/(?<![{$])\{\s*([A-Za-z][A-Za-z _-]{0,30}?)\s*\}(?!\})/g)) add(m[0], 'brace');
    // %FIRSTNAME% (upper case only, so a URL's %20 or %2F is never a blank).
    for (const m of text.matchAll(/%[A-Z][A-Z_]{1,29}%/g)) add(m[0], 'percent');
    for (const m of text.matchAll(/\bX{3,}\b/g)) add(m[0], 'filler');
    if (/\blorem ipsum\b/i.test(text)) add('Lorem ipsum', 'filler');
    // "Hi ," / "Dear ,": a name that was never put in. A space before the comma is the sign ("Hello," is fine).
    for (const m of text.matchAll(/\b(dear|hi|hello|hey|namaste)[ \t]+,/gi)) add(m[0], 'empty-greeting');
  }
  return [...found.values()];
}

/** The same list as one sentence for a message to the admin, or null when there is nothing left over. */
export function placeholderMessage(list: LeftoverPlaceholder[]): string | null {
  if (!list.length) return null;
  const shown = list.slice(0, MAX_LISTED).map((p) => `“${p.text}”`).join(', ');
  const more = list.length > MAX_LISTED ? ` and ${list.length - MAX_LISTED} more` : '';
  return `The email still has text that looks like a blank to fill in: ${shown}${more}. Every recruiter would get it exactly as written.`;
}
