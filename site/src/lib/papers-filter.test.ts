/**
 * papers-filter.test.ts — the Papers Explorer's area option counts, held to the papers
 * each option puts in the matrix.
 *
 * Runs over the generated papers.json (written by `pnpm parse`). An area option's papers
 * are rebuilt here from the cells the explorer draws for it (every method row, each shown
 * column, through the explorer's own `shownAreasFor` and search), so a count that stops
 * matching the matrix, or stops following the search box, fails.
 */
import { describe, it, expect } from 'vitest';
import papers from '../content/data/papers.json';
import {
  areaOptionCounts,
  cellCount,
  papersShown,
  searchMatches,
  shownAreasFor,
  type MatrixArea,
  type MatrixCell,
  type SearchableRef,
} from './papers-filter';
import { countMismatches } from './filter-counts';

const areas = papers.areas as MatrixArea[];
const methods = papers.methods as string[];
const cells = papers.cells as MatrixCell[];
const refs = papers.references as unknown as (SearchableRef & { section: string })[];
const cellAt = new Map(cells.map((c) => [`${c.method}__${c.area}`, c]));

/** The papers in the cells the explorer draws for an area option, under a search. */
function drawnPapers(areaFilter: string, matchIds: ReadonlySet<number> | null): Set<number> {
  const ids = new Set<number>();
  for (const a of shownAreasFor(areas, areaFilter)) {
    for (const m of methods) {
      const cell = cellAt.get(`${m}__${a.key}`);
      for (const id of cell?.refIds ?? []) if (!matchIds || matchIds.has(id)) ids.add(id);
    }
  }
  return ids;
}

const SEARCHES = ['', 'bayesian', 'cell', '2023', 'no paper says this zq'];

describe('Papers Explorer area option counts', () => {
  it('reads a real matrix', () => {
    expect(areas.length).toBeGreaterThan(4);
    expect(cells.length).toBeGreaterThan(20);
  });

  it.each(SEARCHES)('each count equals the papers its option draws, searching %j', (q) => {
    const matchIds = searchMatches(refs, q);
    const counts = areaOptionCounts(cells, areas, matchIds);
    expect([...counts.keys()]).toEqual(['', ...areas.map((a) => a.key)]);
    expect(countMismatches(counts, (key) => [...drawnPapers(key, matchIds)])).toEqual([]);
    // The cells the explorer numbers hold at least the papers counted: a paper under two
    // methods is in two cells but is one paper.
    for (const a of areas) {
      const cellSum = methods.reduce((n, m) => n + cellCount(cellAt.get(`${m}__${a.key}`), matchIds), 0);
      expect(cellSum).toBeGreaterThanOrEqual(counts.get(a.key)!);
    }
  });

  it('counts every primary reference under "All areas" with no search', () => {
    // Every primary-research reference sits in at least one matrix cell, and no other kind does.
    const primary = refs.filter((r) => r.section === 'References').length;
    expect(areaOptionCounts(cells, areas, null).get('')).toBe(primary);
  });

  it('follows the search box', () => {
    const all = areaOptionCounts(cells, areas, null);
    const searched = areaOptionCounts(cells, areas, searchMatches(refs, 'bayesian'));
    expect(searched.get('')).toBeGreaterThan(0);
    expect(searched.get('')).toBeLessThan(all.get('')!);
  });

  it('keeps every area, at 0, when nothing matches', () => {
    const counts = areaOptionCounts(cells, areas, searchMatches(refs, 'no paper says this zq'));
    expect(counts.size).toBe(areas.length + 1);
    expect([...counts.values()].every((n) => n === 0)).toBe(true);
  });

  it('fails the agreement check on a wrong count', () => {
    const counts = areaOptionCounts(cells, areas, null);
    // One paper too many on the first area.
    const off = new Map(counts).set(areas[0].key, counts.get(areas[0].key)! + 1);
    expect(countMismatches(off, (key) => papersShown(cells, areas, key, null))).toHaveLength(1);
    // Counts left over from an empty search box while a search is active.
    const matchIds = searchMatches(refs, 'bayesian');
    expect(countMismatches(counts, (key) => [...drawnPapers(key, matchIds)]).length).toBeGreaterThan(0);
  });
});
