/**
 * filter-counts.ts: how many items each filter option on a list page holds.
 *
 * List pages count their options through `countOptions`, handing it the same function
 * that builds what the page shows, so a count is never computed by a second copy of the
 * filter and never typed by hand. (The topic hub's theme cards are the one exception: they
 * print the parser's tally, which hub-lists.test.ts holds equal to each theme's view.)
 * Each page's filter module supplies that function, and its test runs the page's filter
 * over the generated data and fails when a count disagrees with the items its option
 * returns.
 */

/** What a page shows for one option: its list, or how many items that comes to. */
type Shown = readonly unknown[] | number;
const sizeOf = (shown: Shown): number => (typeof shown === 'number' ? shown : shown.length);

// The counting rule, the same on every list page: an option's count is how many items
// match that option under every OTHER filter group's current selection (the search box
// included), setting aside its own group's. Where a group picks one option (an area menu,
// a hub card, a sub-tag), that is what the list shows with the option chosen. The license
// tier toggles add together, so there a count is the entries at that tier alone, and the
// list after a click is every tier switched on. An option holding nothing counts 0 and
// stays listed.
export function countOptions<O>(options: readonly O[], shownWith: (option: O) => Shown): Map<O, number> {
  return new Map(options.map((o) => [o, sizeOf(shownWith(o))]));
}

/** An option label with its count, for a `<select>` option, which can hold only text. */
export const withCount = (label: string, n: number): string => `${label} (${n})`;

/**
 * Every option whose count differs from what that option shows, as readable lines; empty
 * when all agree. The tests hold each page's counts to this.
 */
export function countMismatches<O>(
  counts: ReadonlyMap<O, number>,
  shownWith: (option: O) => Shown,
): string[] {
  const out: string[] = [];
  for (const [option, n] of counts) {
    const shown = sizeOf(shownWith(option));
    if (shown !== n) out.push(`${String(option) || '(all)'}: counted ${n}, lists ${shown}`);
  }
  return out;
}
