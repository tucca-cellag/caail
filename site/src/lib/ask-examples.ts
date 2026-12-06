/**
 * Row matchers for the homepage's worked-queries band (`AskExamples.astro`).
 *
 * The band finds each inventory row it cites by the row's design, read from its
 * Description, rather than by accession, so a re-deposit under a new accession does not
 * silently drop it. That makes a row's wording part of the band's contract: rewording the
 * row can leave a matcher finding nothing, and the build then fails inside the component
 * with no test having said so. A matcher kept here is run against the emitted
 * `api/datasets.json` by `ask-examples.test.ts`, the same function the component calls.
 */

/** An inventory row as `api/datasets.json` serves it. `columns` exists only on inventory
 *  rows (curated entries have no table), hence the optional access. */
export type InventoryRow = { page: string; columns?: Record<string, string>; dataDoi?: string | null };

/** The band's one definition of a Cow row, for inventory rows and curated entries alike. */
export const isCowRow = (r: { page: string }): boolean => r.page === 'Cow';

/** One column of a row, or '' when the row has none. */
export const col = (r: InventoryRow, k: string): string => r.columns?.[k] ?? '';

/** Reduces a Data cell of the form [`ACC`](url) to ACC, by deleting "[`" and everything
 *  from the first "`](" on. A cell with neither comes back unchanged; one holding more
 *  than a single such link keeps whatever precedes that first "`](", which is the first
 *  accession plus any text before it. */
export const acc = (r: InventoryRow): string => col(r, 'Data').replace(/\[`|`\]\(.*/g, '');

/** A SuperSeries parent describes its members' designs, so a design filter matches the
 *  parent too. Every lookup excludes it. */
export const notSuperSeries = (r: InventoryRow): boolean => !/superseries/i.test(col(r, 'Description'));

/** The serum-free differentiation comparison: bulk, but two points rather than a series.
 *  The phrase is the child row's own opening, which its SuperSeries parent does not use
 *  (the parent says "a serum-free differentiation comparison in triplicate"), so the
 *  phrase alone tells the two rows apart. `notSuperSeries` and the Type check stay in the
 *  predicate as the guard every lookup in the band carries. */
export const SERUM_FREE_COMPARISON = /bulk rna-seq of the serum-free differentiation comparison/i;
export const isSerumFreeComparison = (r: InventoryRow): boolean =>
  notSuperSeries(r)
  && /^rna-seq/i.test(col(r, 'Type'))
  && SERUM_FREE_COMPARISON.test(col(r, 'Description'));
