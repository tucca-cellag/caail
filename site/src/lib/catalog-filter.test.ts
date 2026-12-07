/**
 * catalog-filter.test.ts: the Software and Databases browsers' option counts, held to
 * the entries each option actually returns.
 *
 * Runs over the generated catalog.json (written by `pnpm parse`), through the same
 * `filterCatalog` CatalogBrowser renders, across a spread of filter states: a count that
 * drifts from its option's list fails here whichever filter it forgot. A license tier's
 * list is that tier switched on alone: the toggles add together, and a count is what one
 * tier holds.
 */
import { describe, it, expect } from 'vitest';
import catalog from '../content/data/catalog.json';
import { LICENSE_TIERS, type LicenseTier } from './licenses';
import {
  catalogAreas,
  catalogOptionCounts,
  filterCatalog,
  NO_CATALOG_FILTERS,
  type CatalogFilters,
  type FilterableEntry,
} from './catalog-filter';
import { countMismatches } from './filter-counts';

const KINDS = ['software', 'databases'] as const;
type Kind = (typeof KINDS)[number];
const entriesOf = (kind: Kind) => catalog[kind] as unknown as FilterableEntry[];

/** Filter states worth counting under: each group alone, and the groups combined. */
function statesFor(kind: Kind): [string, CatalogFilters][] {
  const areas = catalogAreas(kind);
  const tier = entriesOf(kind)[0].tier;
  return [
    ['no filter', NO_CATALOG_FILTERS],
    ['a search', { ...NO_CATALOG_FILTERS, q: 'protein' }],
    ['an area', { ...NO_CATALOG_FILTERS, group: areas[0] }],
    ['a tier', { ...NO_CATALOG_FILTERS, tiers: new Set([tier]) }],
    ['two tiers', { ...NO_CATALOG_FILTERS, tiers: new Set<LicenseTier>(['permissive', 'restricted']) }],
    ['most cited', { ...NO_CATALOG_FILTERS, citedOnly: true }],
    ['everything at once', { q: 'data', group: areas[1], tiers: new Set([tier]), citedOnly: true }],
  ];
}

/** The mismatches across all three groups, for one kind and one filter state. */
function allMismatches(kind: Kind, f: CatalogFilters, counts = catalogOptionCounts(entriesOf(kind), catalogAreas(kind), f)) {
  const entries = entriesOf(kind);
  return [
    ...countMismatches(counts.area, (group) => filterCatalog(entries, { ...f, group })),
    ...countMismatches(counts.tier, (t) => filterCatalog(entries, { ...f, tiers: new Set([t]) })),
    ...countMismatches(new Map([['most cited', counts.cited]]), () => filterCatalog(entries, { ...f, citedOnly: true })),
  ];
}

describe.each(KINDS)('%s browser option counts', (kind) => {
  const entries = entriesOf(kind);
  const areas = catalogAreas(kind);

  it('reads a real catalog', () => {
    // A floor: an empty catalog would make every agreement below pass by counting nothing.
    expect(entries.length).toBeGreaterThan(50);
    expect(areas.length).toBeGreaterThan(3);
  });

  it('offers every area the entries belong to, once each, in document order', () => {
    const firstSeen = entries.map((e) => e.group).filter((g, i, all) => all.indexOf(g) === i);
    expect(areas).toEqual(firstSeen);
  });

  it.each(statesFor(kind))('each count equals what its option lists, under %s', (_label, f) => {
    expect(allMismatches(kind, f)).toEqual([]);
  });

  it('counts an option without its own group\'s selection', () => {
    const base = catalogOptionCounts(entries, areas, NO_CATALOG_FILTERS);
    const withArea = catalogOptionCounts(entries, areas, { ...NO_CATALOG_FILTERS, group: areas[0] });
    expect(withArea.area).toEqual(base.area);
    const withTier = catalogOptionCounts(entries, areas, { ...NO_CATALOG_FILTERS, tiers: new Set(['restricted']) });
    expect(withTier.tier).toEqual(base.tier);
    const cited = catalogOptionCounts(entries, areas, { ...NO_CATALOG_FILTERS, citedOnly: true });
    expect(cited.cited).toBe(base.cited);
  });

  it('follows the other groups\' selections, the search box included', () => {
    const base = catalogOptionCounts(entries, areas, NO_CATALOG_FILTERS);
    const searched = catalogOptionCounts(entries, areas, { ...NO_CATALOG_FILTERS, q: 'protein' });
    expect(searched.area.get('')).toBeLessThan(base.area.get('')!);
    const cited = catalogOptionCounts(entries, areas, { ...NO_CATALOG_FILTERS, citedOnly: true });
    expect([...cited.tier.values()].reduce((a, b) => a + b, 0)).toBe(base.cited);
  });

  it('splits "All areas" exactly across the areas, and every entry across the tiers', () => {
    // Each entry has one area and one tier, so the options of either group partition the list.
    for (const [, f] of statesFor(kind)) {
      const c = catalogOptionCounts(entries, areas, f);
      const all = filterCatalog(entries, { ...f, group: '' }).length;
      expect(areas.reduce((sum, g) => sum + c.area.get(g)!, 0)).toBe(all);
      expect(c.area.get('')).toBe(all);
      const anyTier = filterCatalog(entries, { ...f, tiers: new Set() }).length;
      expect(LICENSE_TIERS.reduce((sum, t) => sum + c.tier.get(t)!, 0)).toBe(anyTier);
    }
  });

  it('keeps every option, at 0, when nothing matches', () => {
    const c = catalogOptionCounts(entries, areas, { ...NO_CATALOG_FILTERS, q: 'no entry says this zq' });
    expect([...c.area.keys()]).toEqual(['', ...areas]);
    expect([...c.area.values()].every((n) => n === 0)).toBe(true);
    expect([...c.tier.keys()]).toEqual([...LICENSE_TIERS]);
    expect([...c.tier.values()].every((n) => n === 0)).toBe(true);
    expect(c.cited).toBe(0);
  });
});

describe('the agreement check fails on a wrong count', () => {
  const entries = entriesOf('software');
  const areas = catalogAreas('software');

  it('catches a count that is off by one', () => {
    const counts = catalogOptionCounts(entries, areas, NO_CATALOG_FILTERS);
    const area = new Map(counts.area);
    area.set(areas[0], area.get(areas[0])! + 1);
    expect(allMismatches('software', NO_CATALOG_FILTERS, { ...counts, area })).toEqual([
      `${areas[0]}: counted ${counts.area.get(areas[0])! + 1}, lists ${counts.area.get(areas[0])}`,
    ]);
  });

  it('catches counts that ignore the search box', () => {
    const f = { ...NO_CATALOG_FILTERS, q: 'protein' };
    const stale = catalogOptionCounts(entries, areas, NO_CATALOG_FILTERS);
    expect(allMismatches('software', f, stale).length).toBeGreaterThan(0);
  });
});
