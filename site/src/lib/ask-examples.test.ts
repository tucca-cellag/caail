/**
 * The homepage's worked-queries band against the API it reads.
 *
 * The serum-free matcher kept in `ask-examples.ts` runs here over the committed
 * `api/datasets.json`, so a reworded row it no longer finds fails here by name, rather
 * than as a throw from inside `AskExamples.astro` during a full site build. The band's
 * other two matchers, the bulk timecourse and the single-nucleus deposit, are still
 * inline in the component and still fail only at build.
 */
import { describe, expect, it } from 'vitest';

import datasetsApi from '../../public/api/datasets.json';
import {
  acc,
  col,
  isCowRow,
  isSerumFreeComparison,
  SERUM_FREE_COMPARISON,
  type InventoryRow,
} from './ask-examples';

const cow = (datasetsApi.inventory as InventoryRow[]).filter(isCowRow);

describe('AskExamples card 1 matchers, against api/datasets.json', () => {
  it('the serum-free matcher finds exactly one Cow row, GSE173196', () => {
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
});
