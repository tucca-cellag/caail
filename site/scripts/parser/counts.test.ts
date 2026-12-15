/**
 * counts.test.ts — tests for the corpus counts computation.
 *
 * Two suites:
 *   A. Unit: talks counting (fixture Talks.md) — verifies that all video/playlist
 *      items across every section of Talks.md are counted.
 *   B. Integration: real repo-root corpus files with the real papers model,
 *      asserting the verified ground-truth values for all six fields.
 */

import { describe, it, expect, beforeAll } from 'vitest';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { computeCounts } from './counts.js';
import { buildPapersModel } from './papers.js';
import { CountsSchema, type PapersData } from './types.js';

const FIXTURE_DIR = join(fileURLToPath(import.meta.url), '..', 'fixtures');

// ---------------------------------------------------------------------------
// A. Unit — talks scoping (fixture)
// ---------------------------------------------------------------------------

describe('computeCounts — talks counting (fixture)', () => {
  // Build a minimal stub PapersData — we only care about talks, species and the
  // area list here. The three areas are what `researchAreas` is now read from,
  // and are deliberately a different number from the fixture directory's page
  // count (see the case below).
  const stubModel: PapersData = {
    areas: [
      { key: 'media', label: 'Media Optimization' },
      { key: 'bioprocess', label: 'Bioprocess & Scale-Up' },
      { key: 'scaffolding', label: 'Scaffolding' },
    ],
    methods: [],
    cells: [],
    references: Array.from({ length: 3 }, (_, i) => ({
      id: i + 1,
      section: 'References',
      raw: `Stub, A. (2022). Title ${i + 1}. *Journal*, 1(1), 1. https://doi.org/10.1/a${i}`,
      authors: [`Stub, A.`],
      authorsText: 'Stub, A.',
      year: 2022,
      title: `Title ${i + 1}`,
      journal: 'Journal',
      doi: `10.1/a${i}`,
      codeUrl: null,
      dataUrl: null,
      isPrimary: true,
      methods: [],
      areas: [],
      hasCode: false,
      hasData: false,
      modelUrls: [],
      notices: [],
      slug: `stub-2022${'abcdefghijklmnopqrstuvwxyz'[i] ?? String(i)}`,
    })),
  };

  // Point computeCounts at our fixture directory as the "repo root".
  // The fixture base dir holds Software.md, Databases.md, Talks.md,
  // Datasets/, and ResearchAreas/ — all minimal stubs.
  const fixtureRepoRoot = join(FIXTURE_DIR, 'counts-repo-root-fixture');

  it('counts video/playlist items across all Talks.md sections', () => {
    const result = computeCounts(stubModel, fixtureRepoRoot);

    // The fixture Talks.md has 2 videos under ## YouTube Videos + 1 playlist
    // under ## AI Fundamentals = 3 items.
    expect(result.talks).toBe(3);
    // Schema validates
    expect(CountsSchema.safeParse(result).success).toBe(true);
  });

  it('excludes CLAUDE.md and README.md from the species count', () => {
    const result = computeCounts(stubModel, fixtureRepoRoot);

    // Datasets/ contains: Cow.md, Pig.md (real pages), README.md (excluded),
    // CLAUDE.md (excluded) → species = 2.
    expect(result.species).toBe(2);

    // Cow.md/Pig.md are empty stubs and there are no reference/benchmark pages
    // in this fixture → no catalogued datasets.
    expect(result.datasets).toBe(0);
  });

  it('takes researchAreas from the model, not from the ResearchAreas/ directory', () => {
    const result = computeCounts(stubModel, fixtureRepoRoot);

    // The fixture directory holds two published pages (Bioprocess.md and
    // MediaOptimization.md, with CLAUDE.md excluded) while the stub model
    // carries three areas. A 3 can therefore only have come from the model,
    // which is what makes this case discriminating rather than decorative.
    expect(result.researchAreas).toBe(3);
  });
});

// ---------------------------------------------------------------------------
// B. Integration — real corpus files
// ---------------------------------------------------------------------------

describe('computeCounts — real corpus (ground-truth contract)', () => {
  let result: ReturnType<typeof computeCounts>;

  beforeAll(() => {
    const model = buildPapersModel();
    result = computeCounts(model);
  });

  it('computeCounts returns the verified ground-truth counts', () => {
    expect(result).toEqual({
      papers: 348,
      software: 143,
      databases: 150,
      species: 14,
      datasets: 217,
      // 8: the matrix's own research areas, read off `model.areas` — the area
      // list the parser has already built from the matrix header — and labelled
      // "Research Areas" on the homepage. The matrix's columns are what that
      // label means, so the number and the label now count one population.
      //
      // Nothing here reads the `ResearchAreas/` directory, so a page sitting
      // there that names no column cannot move this number. Drift between that
      // directory and the page map is caught by the page-map contract in
      // `site/src/content/caail-pages.test.ts`, which fails on both an
      // unregistered page and an entry whose file is gone.
      //
      // Still a ground-truth contract: it is meant to fail when a column is
      // added or retired, so update it deliberately with the reason.
      researchAreas: 8,
      talks: 14,
    });
  });

  it('result passes CountsSchema validation', () => {
    expect(CountsSchema.safeParse(result).success).toBe(true);
  });
});
