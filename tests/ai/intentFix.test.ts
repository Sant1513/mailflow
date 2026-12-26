import { describe, expect, it } from 'vitest';
import { REPLY_INTENTS } from '@/lib/ai/types';
import { INTENT_WORDS, UNSURE_BELOW, accuracyRows, effectiveIntent, intentWord, isReplyIntent, isUnsure, wasWrong } from '@/lib/ai/intentFix';

describe('labels', () => {
  it('has words for every label the AI can give, and nothing else', () => {
    expect(Object.keys(INTENT_WORDS).sort()).toEqual([...REPLY_INTENTS].sort());
  });

  it('accepts only real labels', () => {
    expect(isReplyIntent('QUESTION')).toBe(true);
    expect(isReplyIntent('question')).toBe(false);
    expect(isReplyIntent('MAYBE')).toBe(false);
    expect(isReplyIntent(null)).toBe(false);
  });

  it('says a label in words, and an odd one as plain lower-case text', () => {
    expect(intentWord('NOT_INTERESTED')).toBe('Not interested / says no');
    expect(intentWord('SOMETHING_NEW')).toBe('something new');
    expect(intentWord(null)).toBe('');
  });
});

describe('the label that counts', () => {
  it('is the person’s when there is one, else the AI’s', () => {
    expect(effectiveIntent({ aiIntent: 'QUESTION', aiIntentFixed: 'INTERESTED' })).toBe('INTERESTED');
    expect(effectiveIntent({ aiIntent: 'QUESTION', aiIntentFixed: null })).toBe('QUESTION');
    expect(effectiveIntent({ aiIntent: null, aiIntentFixed: 'COMPLAINT' })).toBe('COMPLAINT');
    expect(effectiveIntent({})).toBeNull();
  });

  it('is unsure when the AI was not confident and nobody checked it', () => {
    expect(isUnsure({ aiIntent: 'QUESTION', aiIntentConfidence: UNSURE_BELOW - 0.01 })).toBe(true);
    expect(isUnsure({ aiIntent: 'QUESTION', aiIntentConfidence: UNSURE_BELOW })).toBe(false);
    expect(isUnsure({ aiIntent: 'QUESTION', aiIntentConfidence: 0.2, aiIntentFixed: 'QUESTION' })).toBe(false);
    expect(isUnsure({ aiIntent: null, aiIntentConfidence: 0.1 })).toBe(false);
    expect(isUnsure({ aiIntent: 'QUESTION', aiIntentConfidence: null })).toBe(true);
  });

  it('was wrong only when a person chose another label', () => {
    expect(wasWrong({ aiIntent: 'QUESTION', aiIntentFixed: 'INTERESTED' })).toBe(true);
    expect(wasWrong({ aiIntent: 'QUESTION', aiIntentFixed: 'QUESTION' })).toBe(false);
    expect(wasWrong({ aiIntent: 'QUESTION' })).toBe(false);
    expect(wasWrong({ aiIntent: null, aiIntentFixed: 'QUESTION' })).toBe(false);
  });
});

describe('accuracyRows', () => {
  it('works out how often each label was wrong among those that were checked', () => {
    const rows = accuracyRows({
      totals: [{ key: 'QUESTION', n: 40 }, { key: 'NOT_INTERESTED', n: 10 }, { key: 'INTERESTED', n: 3 }],
      reviewed: [
        { ai: 'QUESTION', fixed: 'QUESTION', n: 6 },
        { ai: 'QUESTION', fixed: 'INTERESTED', n: 2 },
        { ai: 'QUESTION', fixed: 'REQUEST', n: 2 },
        { ai: 'NOT_INTERESTED', fixed: 'NOT_INTERESTED', n: 4 },
      ],
      unsure: [{ key: 'QUESTION', n: 5 }, { key: 'INTERESTED', n: 1 }],
    });
    expect(rows).toEqual([
      { label: 'QUESTION', total: 40, reviewed: 10, wrong: 4, unsure: 5, wrongPct: 40 },
      { label: 'NOT_INTERESTED', total: 10, reviewed: 4, wrong: 0, unsure: 0, wrongPct: 0 },
      { label: 'INTERESTED', total: 3, reviewed: 0, wrong: 0, unsure: 1, wrongPct: null },
    ]);
  });

  it('is empty when there is nothing, and never divides by zero', () => {
    expect(accuracyRows({ totals: [], reviewed: [], unsure: [] })).toEqual([]);
    expect(accuracyRows({ totals: [{ key: 'UNKNOWN', n: 2 }], reviewed: [], unsure: [] })[0]!.wrongPct).toBeNull();
  });
});
