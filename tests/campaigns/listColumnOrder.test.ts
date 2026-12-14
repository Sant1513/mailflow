import { describe, expect, it } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';

/**
 * CAMP-02: the campaigns list showed the creation date under "Clicks" and the click count under
 * "Created" because the row cells were in a different order from the header. Header i and cell i
 * must name the same column; each <SortTh k="..."> must be answered by a <td data-col="..."> in
 * the same position.
 */
const source = fs.readFileSync(path.resolve(__dirname, '../../app/(app)/campaigns/page.tsx'), 'utf8');

describe('campaigns list: header and cell order', () => {
  const headerKeys = [...source.matchAll(/<SortTh label="([^"]+)" k="([^"]+)"/g)].map((m) => ({ label: m[1], key: m[2] }));
  const rowStart = source.indexOf('<tr className={`border-t hover:bg-elevated/60');
  const rowEnd = source.indexOf('{isEditingThis && (', rowStart);
  const cellKeys = [...source.slice(rowStart, rowEnd).matchAll(/<td data-col="([^"]+)"/g)].map((m) => m[1]);

  it('finds the headers and the cells', () => {
    expect(headerKeys.length).toBeGreaterThan(5);
    expect(cellKeys.length).toBe(headerKeys.length);
  });

  it('has the same column in the same position in the header and in every row', () => {
    expect(cellKeys).toEqual(headerKeys.map((h) => h.key));
  });

  it('puts Clicks before Created, as the header does', () => {
    expect(headerKeys.map((h) => h.label).slice(-2)).toEqual(['Clicks', 'Created']);
    expect(cellKeys.slice(-2)).toEqual(['clicks', 'createdAt']);
  });
});
