/** The {{n}} placeholders in an approved text, in order of first appearance, without repeats. */
export function placeholdersOf(body: string): number[] {
  const seen: number[] = [];
  for (const m of body.matchAll(/\{\{\s*(\d+)\s*\}\}/g)) {
    const n = Number(m[1]);
    if (!seen.includes(n)) seen.push(n);
  }
  return seen;
}

/** Numbering rule of WhatsApp: the placeholders must run 1, 2, 3 with no gap. Returns a plain-words problem, or null. */
export function placeholderProblem(body: string): string | null {
  const found = placeholdersOf(body).sort((a, b) => a - b);
  for (let i = 0; i < found.length; i++) {
    if (found[i] !== i + 1) return `The placeholders must run {{1}}, {{2}}, {{3}} with no gap (found ${found.map((n) => `{{${n}}}`).join(', ')}).`;
  }
  return null;
}

/** The approved text with every {{n}} replaced by its value (an unknown n stays as it is). */
export function renderBody(body: string, params: string[]): string {
  return body.replace(/\{\{\s*(\d+)\s*\}\}/g, (m, n: string) => {
    const v = params[Number(n) - 1];
    return v === undefined ? m : v;
  });
}

/** The message as WhatsApp shows it: header, body, footer (the button is not text). This is what is stored and hashed. */
export function renderMessage(c: { header?: string | null; bodyText: string; footer?: string | null }, params: string[]): string {
  return [c.header?.trim(), renderBody(c.bodyText, params), c.footer?.trim()].filter(Boolean).join('\n\n');
}

/** Splits text into the pieces WhatsApp formats: *bold*, _italic_, ~strike~, `mono` and links. For the preview bubble. */
export type Piece = { text: string; kind: 'plain' | 'bold' | 'italic' | 'strike' | 'mono' | 'link' };
export function formatPieces(text: string): Piece[] {
  const out: Piece[] = [];
  const re = /(https?:\/\/[^\s]+)|\*([^*\n]+)\*|_([^_\n]+)_|~([^~\n]+)~|`([^`\n]+)`/g;
  let last = 0;
  for (const m of text.matchAll(re)) {
    if (m.index! > last) out.push({ text: text.slice(last, m.index), kind: 'plain' });
    if (m[1]) out.push({ text: m[1], kind: 'link' });
    else if (m[2]) out.push({ text: m[2], kind: 'bold' });
    else if (m[3]) out.push({ text: m[3], kind: 'italic' });
    else if (m[4]) out.push({ text: m[4], kind: 'strike' });
    else if (m[5]) out.push({ text: m[5], kind: 'mono' });
    last = m.index! + m[0].length;
  }
  if (last < text.length) out.push({ text: text.slice(last), kind: 'plain' });
  return out;
}
