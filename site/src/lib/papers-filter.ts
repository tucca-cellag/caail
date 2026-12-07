/**
 * papers-filter.ts — the Papers Explorer's search and area filter, and the count beside
 * each area option.
 *
 * PapersExplorer draws its matrix from `shownAreasFor`, `searchMatches` and `cellCount`,
 * and labels its area options with `areaOptionCounts`, which counts the distinct papers
 * those same functions put on screen (see filter-counts.ts for the rule).
 */
import { countOptions } from './filter-counts';

/** The fields of a reference the search reads. */
export interface SearchableRef {
  id: number;
  authorsText: string;
  title: string | null;
  journal: string | null;
  doi: string | null;
  year: number | null;
}
export interface MatrixCell {
  method: string;
  area: string;
  refIds: number[];
}
export interface MatrixArea {
  key: string;
  label: string;
}

// A reference matches the search query if the query appears anywhere in its
// author/title/journal/doi/year text. Shared by the matrix filter (matchIds),
// the per-cell list, and the global results panel so all three agree.
export const matchesQuery = (r: SearchableRef, ql: string): boolean =>
  `${r.authorsText} ${r.title ?? ''} ${r.journal ?? ''} ${r.doi ?? ''} ${r.year ?? ''}`
    .toLowerCase()
    .includes(ql);

/** The ids of the references matching the search box; null when it is empty (no filter). */
export function searchMatches(refs: Iterable<SearchableRef>, q: string): Set<number> | null {
  const ql = q.trim().toLowerCase();
  if (!ql) return null;
  const s = new Set<number>();
  for (const r of refs) if (matchesQuery(r, ql)) s.add(r.id);
  return s;
}

/** The matrix columns shown for an area filter; '' shows every area. */
export const shownAreasFor = <A extends MatrixArea>(areas: readonly A[], areaFilter: string): A[] =>
  areaFilter ? areas.filter((a) => a.key === areaFilter) : [...areas];

/** How many of a cell's papers match the search: all of them when the box is empty. */
export function cellCount(cell: MatrixCell | undefined, matchIds: ReadonlySet<number> | null): number {
  if (!cell) return 0;
  if (!matchIds) return cell.refIds.length;
  let n = 0;
  for (const id of cell.refIds) if (matchIds.has(id)) n++;
  return n;
}

/**
 * The distinct papers the matrix shows for an area filter: every paper in a shown column
 * that matches the search. A paper placed under two methods in one area is one paper.
 */
export function papersShown(
  cells: readonly MatrixCell[],
  areas: readonly MatrixArea[],
  areaFilter: string,
  matchIds: ReadonlySet<number> | null,
): number[] {
  const shown = new Set(shownAreasFor(areas, areaFilter).map((a) => a.key));
  const ids = new Set<number>();
  for (const c of cells) {
    if (!shown.has(c.area)) continue;
    for (const id of c.refIds) if (!matchIds || matchIds.has(id)) ids.add(id);
  }
  return [...ids];
}

/** Papers per area option, '' being "All areas", under the current search. */
export function areaOptionCounts(
  cells: readonly MatrixCell[],
  areas: readonly MatrixArea[],
  matchIds: ReadonlySet<number> | null,
): Map<string, number> {
  return countOptions(['', ...areas.map((a) => a.key)], (key) => papersShown(cells, areas, key, matchIds));
}
