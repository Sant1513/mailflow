import { cleanPhone, formatPhone, type PhoneResult } from '@/lib/whatsapp/phone';
import { buildMessage, cleanText, type BuiltMessage, type CampaignParam } from '@/lib/whatsapp/values';
import { renderMessage } from '@/lib/whatsapp/render';
import { textHash } from '@/lib/whatsapp/hash';

/**
 * The check step of a send (docs/whatsapp-sender/DESIGN.md, 7.2.2 and 8.4): every pasted row becomes either "will send" (with notes) or a row
 * that is skipped, with the reason in plain words. Two passes so it stays pure:
 *   1. prepareRows: campaign, phone, the filled message and its hash (no outside knowledge needed);
 *   2. decideRows: duplicates, opt-outs and "this exact message already went", from what the database knows about those phones.
 * The send worker runs the same decision again right before each message, because a long send overlaps other sends and people opt out.
 */

export interface CheckCampaign {
  id: string;
  name: string;
  sheetName: string | null;
  bodyText: string;
  header: string | null;
  footer: string | null;
  params: CampaignParam[];
  repeatDays: number;
  status: 'DRAFT' | 'READY' | 'ARCHIVED';
}

export type ReasonCode = 'NO_CAMPAIGN' | 'BAD_PHONE' | 'MISSING_FIELD' | 'DUPLICATE' | 'OPTED_OUT' | 'RECENT';

export interface PreparedRow {
  /** Place in the paste, 1-based (what "duplicate of row 4" refers to). */
  rowNo: number;
  row: Record<string, string>;
  campaign: CheckCampaign | null;
  phone: PhoneResult | null;
  built: BuiltMessage | null;
  renderedText: string | null;
  hash: string | null;
  /** Name for the AiSensy `userName` slot is separate; this is the person's name from the sheet, for lists. */
  personName: string;
  /** Already decided at this stage (no campaign, bad phone, missing field). */
  early: { code: ReasonCode; message: string } | null;
}

export interface PrepareInput {
  rows: Array<Record<string, string>>;
  campaigns: CheckCampaign[];
  /** A campaign id, or 'mixed' to read the Template column of each row. */
  chosen: string | 'mixed';
  defaultCode?: string;
}

const norm = (v: unknown) => cleanText(v).toLowerCase();
const NAME_COLUMNS = ['name', 'full name', 'student', 'candidate'];

function personNameOf(row: Record<string, string>): string {
  for (const k of Object.keys(row)) if (NAME_COLUMNS.includes(norm(k))) return cleanText(row[k]);
  return '';
}

/** The Phone column, under the names people use for it. */
export function phoneOf(row: Record<string, string>): string {
  const keys = ['phone', 'mobile', 'whatsapp', 'number', 'phone number', 'mobile number', 'whatsapp number'];
  for (const k of Object.keys(row)) if (keys.includes(norm(k))) return String(row[k] ?? '');
  return '';
}

function templateOf(row: Record<string, string>): string {
  for (const k of Object.keys(row)) if (norm(k) === 'template' || norm(k) === 'campaign') return cleanText(row[k]);
  return '';
}

export function prepareRows(input: PrepareInput): PreparedRow[] {
  const usable = input.campaigns.filter((c) => c.status !== 'ARCHIVED');
  return input.rows.map((row, i): PreparedRow => {
    const rowNo = i + 1;
    const personName = personNameOf(row);
    let campaign: CheckCampaign | null = null;
    if (input.chosen === 'mixed') {
      const wanted = norm(templateOf(row));
      campaign = wanted ? usable.find((c) => norm(c.sheetName ?? c.name) === wanted || norm(c.name) === wanted) ?? null : null;
    } else campaign = usable.find((c) => c.id === input.chosen) ?? null;

    if (!campaign) {
      const asked = templateOf(row);
      const message = input.chosen === 'mixed' ? (asked ? `No campaign called "${asked}". Add it under WhatsApp Campaigns, or fix the name.` : 'The Template column is empty for this row') : 'The chosen campaign is not available';
      return { rowNo, row, campaign: null, phone: null, built: null, renderedText: null, hash: null, personName, early: { code: 'NO_CAMPAIGN', message } };
    }

    const phone = cleanPhone(phoneOf(row), input.defaultCode ?? '91');
    const built = buildMessage(campaign.params, row);
    if (!phone.ok) return { rowNo, row, campaign, phone, built, renderedText: null, hash: null, personName, early: { code: 'BAD_PHONE', message: phone.error } };
    if (built.missing.length) return { rowNo, row, campaign, phone, built, renderedText: null, hash: null, personName, early: { code: 'MISSING_FIELD', message: `Missing ${built.missing.join(', ')}` } };
    const renderedText = renderMessage(campaign, built.params);
    return { rowNo, row, campaign, phone, built, renderedText, hash: textHash(phone.e164, renderedText), personName, early: null };
  });
}

/** An earlier send that matters to a row: which, when, and (for an exact repeat) what it said. */
export interface EarlierSend {
  sendName: string;
  at: Date;
  text?: string | null;
}

export interface Knowledge {
  /** Numbers that must not be messaged (company-wide opt-out list). */
  optedOut: Set<string>;
  /** `${phone}:${hash}`: this exact message already went to this number in an earlier send (tests excluded). */
  sameMessage: Map<string, EarlierSend>;
  /** `${phone}:${campaignId}`: the same campaign went to this number earlier (any text), for the "also got" notice. */
  sameCampaign: Map<string, EarlierSend>;
  /** Row numbers (1-based) the person chose to send again although the exact message went before. */
  sendAgain?: Set<number>;
  /** Now; injectable for tests. */
  now?: Date;
}

export type RowState = 'ok' | 'warn' | 'bad';

export interface CheckedRow extends PreparedRow {
  state: RowState;
  willSend: boolean;
  code: ReasonCode | null;
  /** What will happen, in plain words. */
  message: string;
  /** Things worth knowing that do not stop the message. */
  notes: string[];
  /** Set only for rows that will send: `${campaignId}:${phone}`; unique per send in the database. */
  sendKey: string | null;
}

const when = (d: Date) => new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit', hour12: true, timeZone: 'Asia/Kolkata' }).format(d);
const day = (d: Date) => new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'short', timeZone: 'Asia/Kolkata' }).format(d);

export function decideRows(prepared: PreparedRow[], k: Knowledge): CheckedRow[] {
  const taken = new Map<string, number>(); // sendKey -> row that sends it
  const now = k.now ?? new Date();
  return prepared.map((p): CheckedRow => {
    const base = { ...p, notes: [] as string[], sendKey: null as string | null };
    if (p.early) return { ...base, state: 'bad', willSend: false, code: p.early.code, message: p.early.message };
    const phone = p.phone as Extract<PhoneResult, { ok: true }>;
    const c = p.campaign!;
    const key = `${c.id}:${phone.e164}`;

    const first = taken.get(key);
    if (first) return { ...base, state: 'bad', willSend: false, code: 'DUPLICATE', message: `Duplicate of row ${first}` };
    if (k.optedOut.has(phone.e164)) return { ...base, state: 'bad', willSend: false, code: 'OPTED_OUT', message: 'Opted out: this number asked not to be messaged' };

    const notes: string[] = [];
    const same = k.sameMessage.get(`${phone.e164}:${p.hash}`);
    if (same) {
      const text = `this exact message already went on ${when(same.at)} in "${same.sendName}"`;
      if (!k.sendAgain?.has(p.rowNo)) return { ...base, state: 'warn', willSend: false, code: 'RECENT', message: `Skipped: ${text}` };
      notes.push(`sent again on your say (${text})`);
    }

    if (phone.notes.length) notes.push(`phone cleaned: ${phone.notes.join(', ')}`);
    if (p.built!.dirty) notes.push('a new line or extra spaces in a value became one space');
    if (p.built!.values.some((v) => v.badLink)) notes.push('a link does not start with https://');
    if (p.built!.values.some((v) => v.long)) notes.push('a very long value (over 200 characters)');
    const earlier = c.repeatDays > 0 ? k.sameCampaign.get(`${phone.e164}:${c.id}`) : undefined;
    if (earlier && now.getTime() - earlier.at.getTime() <= c.repeatDays * 86_400_000 && !same) {
      notes.push(`also got ${c.name} on ${day(earlier.at)} ("${earlier.sendName}") with different details`);
    }

    taken.set(key, p.rowNo);
    return { ...base, notes, sendKey: key, state: notes.length ? 'warn' : 'ok', willSend: true, code: null, message: notes.length ? `Will send (${notes.join('; ')})` : 'Will send' };
  });
}

/** Counts for the review panel. */
export function summarise(rows: CheckedRow[]) {
  const willSend = rows.filter((r) => r.willSend);
  const byCampaign = new Map<string, { campaign: CheckCampaign; count: number }>();
  for (const r of willSend) {
    const e = byCampaign.get(r.campaign!.id) ?? { campaign: r.campaign!, count: 0 };
    e.count += 1;
    byCampaign.set(r.campaign!.id, e);
  }
  return { total: rows.length, willSend: willSend.length, skipped: rows.length - willSend.length, attention: rows.filter((r) => r.state !== 'ok').length, byCampaign: [...byCampaign.values()] };
}

export { formatPhone };
