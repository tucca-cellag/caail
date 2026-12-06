/**
 * Row helpers and matchers that `AskExamples.astro` imports. `ask-examples.test.ts` runs
 * the serum-free matcher over the committed `api/datasets.json`.
 */

/** The type this module and `AskExamples.astro` give an `api/datasets.json` inventory row. */
export type InventoryRow = { page: string; columns?: Record<string, string>; dataDoi?: string | null };

/** True when the row's page is Cow. Takes any object with a `page`. */
export const isCowRow = (r: { page: string }): boolean => r.page === 'Cow';

/** One column of a row, or '' when the row has none. */
export const col = (r: InventoryRow, k: string): string => r.columns?.[k] ?? '';

/** Reduces a Data cell of the form [`ACC`](url) to ACC, by deleting "[`" and everything
 *  from the first "`](" on. A cell with neither comes back unchanged; one holding more
 *  than a single such link keeps whatever precedes that first "`](", which is the first
 *  accession plus any text before it. */
export const acc = (r: InventoryRow): string => col(r, 'Data').replace(/\[`|`\]\(.*/g, '');

/** False when the row's Description contains "superseries", in any case. */
export const notSuperSeries = (r: InventoryRow): boolean => !/superseries/i.test(col(r, 'Description'));

/** Matches a Description that opens with this phrase. `ask-examples.test.ts` checks that
 *  the phrase alone selects GSE173196 among the Cow rows. */
export const SERUM_FREE_COMPARISON = /^bulk rna-seq of the serum-free differentiation comparison/i;
export const isSerumFreeComparison = (r: InventoryRow): boolean =>
  notSuperSeries(r)
  && /^rna-seq/i.test(col(r, 'Type'))
  && SERUM_FREE_COMPARISON.test(col(r, 'Description'));
