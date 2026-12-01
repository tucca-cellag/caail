/**
 * The serum-free matcher kept in `ask-examples.ts` runs here over the committed
 * `api/datasets.json`. The band's other lookups stay inline in `AskExamples.astro` and
 * still fail only at build.
 */
import { describe, expect, it } from 'vitest';

import datasetsApi from '../../public/api/datasets.json';
import {
  acc,
  col,
  cowRowMatcher,
  isSerumFreeComparison,
  SERUM_FREE_COMPARISON,
  type InventoryRow,
} from './ask-examples';

const cow = (datasetsApi.inventory as InventoryRow[]).filter(
  cowRowMatcher(datasetsApi.species as Record<string, { page: string } | undefined>),
);

describe('AskExamples card 1 matchers, against api/datasets.json', () => {
  it('the serum-free matcher finds exactly one cow row, GSE173196', () => {
    expect(cow.filter(isSerumFreeComparison).map(acc)).toEqual(['GSE173196']);
  });

  it('the serum-free matcher rejects the SuperSeries parent, whose description also says serum-free differentiation comparison', () => {
    const parent = cow.filter((r) => acc(r) === 'GSE173199');
    expect(parent).toHaveLength(1);
    expect(col(parent[0]!, 'Description')).toMatch(/serum-free differentiation comparison/i);
    expect(isSerumFreeComparison(parent[0]!)).toBe(false);
  });

  it('the serum-free phrase alone, without notSuperSeries, finds only GSE173196', () => {
    const hits = cow.filter((r) => SERUM_FREE_COMPARISON.test(col(r, 'Description')));
    expect(hits.map(acc)).toEqual(['GSE173196']);
  });

  it('the serum-free phrase matches only at the start of a description', () => {
    expect(SERUM_FREE_COMPARISON.test('see Bulk RNA-seq of the serum-free differentiation comparison')).toBe(false);
  });
});
