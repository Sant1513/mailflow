import { REPLY_INTENTS, type ReplyIntent } from '@/lib/ai/types';

/**
 * A person's correction of the AI's label on a reply ("asks a question", "not interested", ...).
 *
 * The AI's own label stays in ConversationMessage.aiIntent and the person's goes beside it in aiIntentFixed, so how often the AI is
 * wrong can be counted per label. "Right" stores the same label (a confirmed one); "Wrong" stores the right one. A correction only
 * fixes the record and the numbers: it does not reopen, reassign or answer anything.
 */

/** The labels in words people use (the same words as the reply rules). */
export const INTENT_WORDS: Record<ReplyIntent, string> = {
  COMPLETED: 'Done what was asked',
  QUESTION: 'Asks a question',
  REQUEST: 'Asks for something',
  COMPLAINT: 'Complains',
  ACKNOWLEDGEMENT: 'Just says thanks / ok',
  NEEDS_ACTION: 'Needs action from the team',
  INTERESTED: 'Interested / says yes',
  NOT_INTERESTED: 'Not interested / says no',
  OUT_OF_OFFICE: 'Out of office',
  AUTO_REPLY: 'Automatic reply',
  UNKNOWN: 'Cannot tell',
};

export const intentWord = (intent: string | null | undefined): string => (intent && (INTENT_WORDS as Record<string, string>)[intent]) || (intent ? intent.replace(/_/g, ' ').toLowerCase() : '');

export const isReplyIntent = (v: unknown): v is ReplyIntent => typeof v === 'string' && (REPLY_INTENTS as string[]).includes(v);

/** Below this confidence a label is shown as "unsure", with a prompt to check it. */
export const UNSURE_BELOW = 0.6;

/** The rare labels where a wrong answer costs the most (a "no" taken for a "yes", a complaint missed): checked from a sample. */
export const HIGH_STAKES: ReplyIntent[] = ['NOT_INTERESTED', 'INTERESTED', 'COMPLAINT', 'NEEDS_ACTION'];

interface LabelFields {
  aiIntent?: string | null;
  aiIntentConfidence?: number | null;
  aiIntentFixed?: string | null;
}

/** The label to show and count: the person's when there is one, else the AI's. */
export const effectiveIntent = (m: LabelFields): string | null => m.aiIntentFixed || m.aiIntent || null;

/** The AI labelled it, nobody has checked it, and it was not confident. */
export const isUnsure = (m: LabelFields): boolean => !m.aiIntentFixed && !!m.aiIntent && (m.aiIntentConfidence ?? 0) < UNSURE_BELOW;

/** A person checked it and the AI had it wrong. */
export const wasWrong = (m: LabelFields): boolean => !!m.aiIntentFixed && !!m.aiIntent && m.aiIntentFixed !== m.aiIntent;

export interface AccuracyRow {
  label: string;
  total: number;
  /** Checked by a person (right or wrong). */
  reviewed: number;
  wrong: number;
  /** Not checked and under UNSURE_BELOW. */
  unsure: number;
  /** wrong / reviewed, as a whole percent; null while nothing of this label has been checked. */
  wrongPct: number | null;
}

interface Counted<K> { key: K; n: number }

/**
 * Per-label figures from the four counts the accuracy page asks the database for: all labelled replies, those a person checked
 * (with the label they chose, so "wrong" can be told), and the unsure ones that nobody checked. Busiest label first.
 */
export function accuracyRows(input: {
  totals: Counted<string>[];
  /** Checked ones, by the AI's label and the person's. */
  reviewed: { ai: string; fixed: string; n: number }[];
  unsure: Counted<string>[];
}): AccuracyRow[] {
  const rows = new Map<string, AccuracyRow>();
  const row = (label: string) => {
    let r = rows.get(label);
    if (!r) rows.set(label, (r = { label, total: 0, reviewed: 0, wrong: 0, unsure: 0, wrongPct: null }));
    return r;
  };
  for (const t of input.totals) row(t.key).total += t.n;
  for (const r of input.reviewed) {
    const x = row(r.ai);
    x.reviewed += r.n;
    if (r.fixed !== r.ai) x.wrong += r.n;
  }
  for (const u of input.unsure) row(u.key).unsure += u.n;
  const out = [...rows.values()];
  for (const r of out) r.wrongPct = r.reviewed > 0 ? Math.round((r.wrong / r.reviewed) * 100) : null;
  return out.sort((a, b) => b.total - a.total || a.label.localeCompare(b.label));
}
