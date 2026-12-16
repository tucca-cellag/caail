/**
 * Row helpers and matchers that `AskExamples.astro` imports. `ask-examples.test.ts` runs
 * the serum-free matcher over the committed `api/datasets.json`.
 */

/** The type this module and `AskExamples.astro` give an `api/datasets.json` inventory row. */
export type InventoryRow = { page: string; species: string[]; columns?: Record<string, string>; dataDoi?: string | null };

/**
 * The matcher for a bovine dataset: one on the cow's own class page that lists cow, as the dashboard's bars count it.
 * A reference entry that lists cow among other species (CrossSpecies holds two) sits on another page, where a reader
 * counting the cow's datasets does not look. The page is read from datasets.json's species block, never typed, and a
 * block with no "cow" key throws. The matcher takes any object with a `page` and a `species` list.
 */
export const cowRowMatcher = (
  species: Record<string, { page: string } | undefined>,
): ((d: { page: string; species: string[] }) => boolean) => {
  const cowPage = species.cow?.page;
  if (!cowPage) {
    throw new Error('AskExamples card 1: datasets.json\'s species block has no "cow" key, which the card counts by; update the key here.');
  }
  return (d) => d.page === cowPage && d.species.includes('cow');
};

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
 *  the phrase alone selects GSE173196 among the cow rows. */
export const SERUM_FREE_COMPARISON = /^bulk rna-seq of the serum-free differentiation comparison/i;
export const isSerumFreeComparison = (r: InventoryRow): boolean =>
  notSuperSeries(r)
  && /^rna-seq/i.test(col(r, 'Type'))
  && SERUM_FREE_COMPARISON.test(col(r, 'Description'));
