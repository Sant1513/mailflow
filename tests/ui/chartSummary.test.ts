import { describe, expect, it } from 'vitest';
import { summarizeSeries } from '@/lib/ui/chartSummary';

describe('summarizeSeries', () => {
  const labels = ['5 Dec', '6 Dec', '7 Dec'];
  it('gives total, highest and latest for each measure from the drawn values', () => {
    const text = summarizeSeries(labels, [{ name: 'Sent', values: [100, 2500, 40] }, { name: 'Failed', values: [0, 3, 1] }]);
    expect(text).toBe('Sent: total 2,640; highest 2,500 on 6 Dec; latest 40 on 7 Dec. Failed: total 4; highest 3 on 6 Dec; latest 1 on 7 Dec.');
  });
  it('skips the total for rates and ignores missing points', () => {
    const text = summarizeSeries(labels, [{ name: 'Open rate', values: [null, 30, undefined] }], { total: false, format: (n) => `${n}%` });
    expect(text).toBe('Open rate: highest 30% on 6 Dec; latest 30% on 6 Dec.');
  });
  it('says so when there is nothing to describe', () => {
    expect(summarizeSeries([], [])).toBe('No data in this period.');
    expect(summarizeSeries(labels, [{ name: 'Sent', values: [null, null, null] }])).toBe('Sent: no data.');
  });
});
