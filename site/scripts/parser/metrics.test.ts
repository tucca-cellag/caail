/**
 * metrics.test.ts — tests for the "By the Numbers" metrics builder.
 *
 * Suites:
 *   A. speciesInventory: inventory rows per species or group + stub detection.
 *   B. Integration: buildMetricsModel over the real corpus — matrix coverage
 *      math, library === computeCounts, species shape, momentum present.
 *   C. The three cross-cutting axes (topics / licenses / citations) agree with the
 *      models they are rolled up from, each checked WITHIN its own universe.
 */

import { describe, it, expect, beforeAll } from 'vitest';

import { buildMetricsModel, speciesInventory } from './metrics.js';
import { buildPapersModel } from './papers.js';
import { buildCatalogModel } from './catalog.js';
import { buildTopicsModel } from './topics.js';
import { buildDatasetsModel } from './datasets-entries.js';
import { buildDatasetInventory } from './dataset-inventory.js';
import { loadSpeciesVocabulary } from './species.js';
import { computeCounts } from './counts.js';
import { AREAS } from './areas.js';
import { MetricsSchema } from './types.js';
import { LICENSE_TIERS } from '../../src/lib/licenses.js';
import { PAPER_ACCESS } from '../../src/lib/paper-access.js';
import { CITATION_BANDS, citationBand } from '../../src/lib/citation-bands.js';
import { speciesHref } from '../../src/lib/axis-links.js';
import { showsSpecies, speciesFromSearch, speciesOptions } from '../../src/lib/species-filter.js';

// ---------------------------------------------------------------------------
// A. speciesInventory
// ---------------------------------------------------------------------------

describe('speciesInventory', () => {
  const entry = (page: string, scientific: string[]) => ({ page, taxa: [{ id: 1, name: 'X' }], scientific, common: ['x'] });
  const vocabulary = {
    cow: entry('Mammals', ['bos taurus']), pig: entry('Mammals', ['sus scrofa']), goat: entry('Mammals', ['capra hircus']),
    fish: entry('Fish', []), zebrafish: entry('Fish', ['danio rerio']), insect: entry('Insects', []),
    'murine-model': entry('MurineReference', ['mus musculus']),
  };
  const rows = [
    { page: 'Mammals', species: ['cow'] }, { page: 'Mammals', species: ['cow', 'pig'] },
    { page: 'Fish', species: ['fish', 'zebrafish'] }, { page: 'Fish', species: ['fish'] },
    { page: 'MurineReference', species: ['murine-model'] },
    // about a fish and a cow, and on Fish: the cow bar links to Mammals, which does not show it
    { page: 'Fish', species: ['fish', 'zebrafish', 'cow'] },
  ];
  const bars = speciesInventory(vocabulary, rows);

  it('counts the rows on its own page whose species names it', () => {
    expect(bars.find((b) => b.species === 'cow')).toEqual({ species: 'cow', label: 'Cow', page: 'Mammals', group: false, inventoryRows: 2, isStub: false });
    expect(bars.find((b) => b.species === 'pig')!.inventoryRows).toBe(1);
  });

  it('gives a page with a group one bar, named after the page, and none for its species', () => {
    expect(bars.find((b) => b.species === 'fish')).toEqual({ species: 'fish', label: 'Fish', page: 'Fish', group: true, inventoryRows: 3, isStub: false });
    expect(bars.some((b) => b.species === 'zebrafish')).toBe(false);
  });

  it('marks a species or group no row names as a stub', () => {
    expect(bars.filter((b) => b.isStub).map((b) => b.species).sort()).toEqual(['goat', 'insect']);
    expect(bars.find((b) => b.species === 'insect')!.inventoryRows).toBe(0);
  });

  it('has no bar for a species of a reference page', () => {
    expect(bars.map((b) => b.species)).toEqual(['fish', 'insect', 'cow', 'pig', 'goat']);
  });
});

// ---------------------------------------------------------------------------
// B. Integration — real corpus
// ---------------------------------------------------------------------------

describe('buildMetricsModel — real corpus', () => {
  let metrics: ReturnType<typeof buildMetricsModel>;
  let model: ReturnType<typeof buildPapersModel>;
  let catalog: ReturnType<typeof buildCatalogModel>;
  let topics: ReturnType<typeof buildTopicsModel>;
  let datasets: ReturnType<typeof buildDatasetsModel>;

  beforeAll(() => {
    model = buildPapersModel();
    catalog = buildCatalogModel();
    topics = buildTopicsModel();
    datasets = buildDatasetsModel();
    metrics = buildMetricsModel(
      { papers: model, catalog, topics, datasets, inventory: buildDatasetInventory(), species: loadSpeciesVocabulary() },
      undefined,
      '2026-06-01T00:00:00.000Z',
    );
  });

  it('library equals computeCounts (single source of truth)', () => {
    expect(metrics.library).toEqual(computeCounts(model));
  });

  it('matrix coverage math is internally consistent', () => {
    const { totalCells, filledCells, coveragePct } = metrics.matrix;
    expect(totalCells).toBe(model.methods.length * AREAS.length);
    expect(filledCells).toBe(model.cells.filter((c) => c.refIds.length > 0).length);
    expect(filledCells).toBeLessThanOrEqual(totalCells);
    expect(coveragePct).toBeCloseTo((filledCells / totalCells) * 100, 1);
  });

  it('per-area covers every research area; per-method covers every matrix method', () => {
    expect(metrics.matrix.perArea).toHaveLength(AREAS.length);
    expect(metrics.matrix.perMethod).toHaveLength(model.methods.length);
    // every area paper count is bounded by the total reference count
    for (const a of metrics.matrix.perArea) {
      expect(a.papers).toBeLessThanOrEqual(metrics.library.papers);
    }
  });

  it('reports each land animal and each group, and only insects without a row', () => {
    expect(metrics.species.map((s) => s.label).sort()).toEqual(
      ['Chicken', 'Cow', 'Crustaceans', 'Duck', 'Fish', 'Goat', 'Insects', 'Molluscs', 'Pig', 'Sheep', 'Turkey'],
    );
    expect(metrics.species.filter((s) => s.isStub).map((s) => s.species)).toEqual(['insect']);
  });

  it('counts every inventory row under a bar of its own page, and one about several of its animals under each', () => {
    const barsOn = (page: string) => new Set(metrics.species.filter((s) => s.page === page).map((s) => s.species));
    const rows = buildDatasetInventory().inventory;
    expect(rows.filter((r) => !r.species.some((k) => barsOn(r.page).has(k))).map((r) => r.id)).toEqual([]);
    const want = rows.reduce((n, r) => n + r.species.filter((k) => barsOn(r.page).has(k)).length, 0);
    expect(metrics.species.reduce((n, s) => n + s.inventoryRows, 0)).toBe(want);
    expect(want).toBeGreaterThan(rows.length);
  });

  // Each bar links to its class page filtered to it, so its number has to be the count that link shows.
  // The link and the filter are read from the code that builds them (speciesHref, species-filter.ts), not
  // restated. The seven-meat row names turkey and sits on Mammals: counted on every page it named, Turkey's
  // bar said one more than Birds?species=turkey showed.
  it('gives each bar the number of rows its link shows', () => {
    const rows = buildDatasetInventory().inventory;
    expect(metrics.species.some((s) => !s.isStub)).toBe(true);
    for (const bar of metrics.species.filter((s) => !s.isStub)) {
      const link = new URL(speciesHref(bar), 'https://example.org');
      expect(link.pathname, bar.species).toBe(`/datasets/${bar.page.toLowerCase()}/`);
      const onPage = rows.filter((r) => r.page === bar.page).map((r) => r.species);
      const chosen = speciesFromSearch(link.search, speciesOptions(onPage));
      expect(onPage.filter((r) => showsSpecies(r, chosen)).length, bar.species).toBe(bar.inventoryRows);
    }
  });

  // Round 4 of the species review: a stub's filter matches no option, so the page showed every row under its name.
  it('links a stub to its page with no filter', () => {
    for (const bar of metrics.species.filter((s) => s.isStub)) expect(new URL(speciesHref(bar), 'https://example.org').search, bar.species).toBe('');
    expect(speciesHref({ species: 'goat', page: 'Mammals', group: false, isStub: true })).toBe('/datasets/mammals/');
    expect(speciesHref({ species: 'goat', page: 'Mammals', group: false, isStub: false })).toBe('/datasets/mammals/?species=goat');
  });

  it('datasets breakdown parts sum to total and match library.datasets', () => {
    const { total, speciesRows, curatedEntries, referenceEntries, benchmarkEntries } =
      metrics.datasets;
    expect(speciesRows + curatedEntries + referenceEntries + benchmarkEntries).toBe(total);
    expect(total).toBe(metrics.library.datasets);
    expect(speciesRows).toBeGreaterThan(0);
    expect(curatedEntries).toBeGreaterThan(0);
    expect(referenceEntries).toBeGreaterThan(0);
    expect(benchmarkEntries).toBeGreaterThan(0);
  });

  it('captures a build-time momentum snapshot from git', () => {
    expect(metrics.momentum).not.toBeNull();
    expect(metrics.momentum!.papersLastModified).toBeTruthy();
  });

  it('passes MetricsSchema', () => {
    expect(MetricsSchema.safeParse(metrics).success).toBe(true);
  });

  // -------------------------------------------------------------------------
  // C. Cross-cutting axes
  // -------------------------------------------------------------------------

  it('topics roll up the topic model without recounting it', () => {
    const t = metrics.topics;
    expect(t.themes).toBe(topics.themes.length);
    expect(t.tags).toBe(topics.tags.length);
    expect(t.perTheme).toHaveLength(topics.themes.length);
    // per-theme item counts come straight off the topic nodes
    for (const row of t.perTheme) {
      const node = topics.themes.find((n) => n.slug === row.slug)!;
      expect(row.items).toBe(node.counts.total);
      expect(row.tags).toBe(node.tags.length);
    }
  });

  it('distinguishes assignments from distinct tagged items', () => {
    const t = metrics.topics;
    // an item may carry several topics, so there are at least as many assignments
    // as tagged items, and you cannot tag more items than exist
    expect(t.assignments).toBeGreaterThanOrEqual(t.taggedItems);
    expect(t.taggedItems).toBeLessThanOrEqual(t.taggableItems);
    expect(t.taggableItems).toBeGreaterThan(0);
  });

  it('license tiers cover every catalog + dataset entry exactly once', () => {
    const l = metrics.licenses;
    expect(l.total).toBe(
      catalog.software.length + catalog.databases.length + datasets.entries.length,
    );
    expect(l.tiers.map((x) => x.tier)).toEqual([...LICENSE_TIERS]);
    expect(l.tiers.reduce((n, x) => n + x.count, 0)).toBe(l.total);
    expect(l.tiers.reduce((n, x) => n + x.pct, 0)).toBeCloseTo(100, 0);
  });

  it('license universe excludes papers', () => {
    // papers are counted apart, in paperAccess; a regression that folded them in would
    // push total past the catalog + dataset-entry population
    expect(metrics.licenses.total).toBeLessThan(
      metrics.library.papers + catalog.software.length + catalog.databases.length,
    );
  });

  it('paper access puts every reference in one group, and never reads a missing record as closed', () => {
    const p = metrics.paperAccess;
    const count = Object.fromEntries(p.groups.map((g) => [g.access, g.count]));
    expect(p.groups.map((g) => g.access)).toEqual([...PAPER_ACCESS]);
    expect(p.total).toBe(metrics.library.papers);
    expect(p.groups.reduce((n, g) => n + g.count, 0)).toBe(p.total);
    expect(p.groups.reduce((n, g) => n + g.pct, 0)).toBeCloseTo(100, 0);
    // Free to read is its three groups, and counts only what OpenAlex says is open.
    expect(p.freeToRead).toBe(count.reusable + count.limited + count.unclear);
    expect(p.freeToRead).toBe(model.references.filter((r) => r.isOa === true).length);
    expect(p.withRecord).toBe(p.freeToRead + count.closed);
    expect(p.withRecord + count.unrecorded).toBe(p.total);
    // The panel's point: the two rights differ. If they ever stop differing, its copy is wrong.
    expect(count.reusable).toBeLessThan(p.freeToRead);
  });

  it('citation bands partition only the entries that have a count', () => {
    const c = metrics.citations;
    expect(c.bands.map((b) => b.band)).toEqual([...CITATION_BANDS]);
    expect(c.bands.reduce((n, b) => n + b.count, 0)).toBe(c.withCount);
    expect(c.papersWithCount + c.catalogWithCount).toBe(c.withCount);
    // unbanded ("not indexed") is not a band: coverage is a strict subset
    expect(c.papersWithCount).toBeLessThanOrEqual(c.papersTotal);
    expect(c.catalogWithCount).toBeLessThanOrEqual(c.catalogTotal);
    expect(c.papersTotal).toBe(metrics.library.papers);
  });

  it('both subject grids share one shape and cover every theme with its tags', () => {
    for (const [name, grid, keys] of [
      ['licenses', metrics.licenses.bySubject, LICENSE_TIERS],
      ['citations', metrics.citations.bySubject, CITATION_BANDS],
    ] as const) {
      const themeRows = grid.filter((r) => r.kind === 'theme');
      const tagRows = grid.filter((r) => r.kind === 'tag');
      expect(themeRows.map((r) => r.slug).sort(), name).toEqual(
        topics.themes.map((t) => t.slug).sort(),
      );
      expect(tagRows.map((r) => r.slug).sort(), name).toEqual(
        topics.tags.map((t) => t.slug).sort(),
      );
      for (const r of grid) {
        expect(r.cells.map((c) => c.key), `${name} ${r.slug}`).toEqual([...keys]);
        // each row's cells sum to its own total
        expect(r.cells.reduce((n, c) => n + c.count, 0), `${name} ${r.slug}`).toBe(r.total);
      }
      // every tag row names a real parent theme, and sits within it
      for (const r of tagRows) {
        const parent = themeRows.find((t) => t.slug === r.theme)!;
        expect(parent, `${name} ${r.slug} parent`).toBeDefined();
        expect(r.total, `${name} ${r.slug} <= parent`).toBeLessThanOrEqual(parent.total);
      }
    }
  });

  it('each subject grid stays inside its own population', () => {
    // Licenses exclude papers; citations include them. Conflating the two denominators
    // is the mistake these two assertions exist to catch.
    for (const r of metrics.licenses.bySubject) {
      expect(r.total).toBeLessThanOrEqual(metrics.licenses.total);
    }
    for (const r of metrics.citations.bySubject) {
      expect(r.total).toBeLessThanOrEqual(metrics.citations.withCount);
      for (const c of r.cells) {
        const overall = metrics.citations.bands.find((b) => b.band === c.key)!;
        expect(c.count).toBeLessThanOrEqual(overall.count);
      }
    }
    for (const r of metrics.licenses.bySubject) {
      for (const c of r.cells) {
        const overall = metrics.licenses.tiers.find((t) => t.tier === c.key)!;
        expect(c.count).toBeLessThanOrEqual(overall.count);
      }
    }
  });

  it('citation band assignment matches the shared classifier', () => {
    const counts = model.references
      .map((r) => r.citedByOpenAlex)
      .filter((n): n is number => n != null);
    for (const b of metrics.citations.bands) {
      const expected = counts.filter((n) => citationBand(n) === b.band).length;
      // the metric spans papers + catalog + datasets, so the paper-only tally
      // can only be a subset of each band
      expect(b.count).toBeGreaterThanOrEqual(expected);
    }
  });
});
