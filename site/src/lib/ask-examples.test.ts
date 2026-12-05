/**
 * The homepage's worked-queries band against the API it reads.
 *
 * Each matcher runs over the committed `api/datasets.json`, so a reworded inventory row
 * that a matcher no longer finds fails here by name, rather than as a throw from inside
 * `AskExamples.astro` during a full site build.
 */
import { describe, expect, it } from 'vitest';

import datasetsApi from '../../public/api/datasets.json';
import { acc, col, isSerumFreeComparison, type InventoryRow } from './ask-examples';

const cow = (datasetsApi.inventory as InventoryRow[]).filter((r) => r.page === 'Cow');

describe('AskExamples card 1 matchers, against api/datasets.json', () => {
  it('the serum-free matcher finds exactly one Cow row, GSE173196', () => {
    expect(cow.filter(isSerumFreeComparison).map(acc)).toEqual(['GSE173196']);
  });

  it('the serum-free matcher rejects the SuperSeries parent, whose description uses the same phrase', () => {
    const parent = cow.filter((r) => acc(r) === 'GSE173199');
    expect(parent).toHaveLength(1);
    expect(col(parent[0]!, 'Description')).toMatch(/serum-free differentiation comparison/i);
    expect(isSerumFreeComparison(parent[0]!)).toBe(false);
  });
});
