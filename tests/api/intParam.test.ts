import { describe, expect, it } from 'vitest';
import { intParam } from '@/lib/api/paging';

describe('intParam (ADM-34)', () => {
  it('uses the default for missing, empty and non-numeric values', () => {
    expect(intParam(null, 40)).toBe(40);
    expect(intParam(undefined, 40)).toBe(40);
    expect(intParam('', 40)).toBe(40);
    expect(intParam('abc', 40)).toBe(40);
    expect(intParam('NaN', 40)).toBe(40);
    expect(intParam('Infinity', 40)).toBe(40);
  });
  it('clamps to the range and drops fractions', () => {
    expect(intParam('-3', 1, 1)).toBe(1);
    expect(intParam('0', 1, 1)).toBe(1);
    expect(intParam('1.9', 1, 1)).toBe(1);
    expect(intParam('500', 40, 1, 100)).toBe(100);
    expect(intParam('25', 40, 1, 100)).toBe(25);
  });
});
