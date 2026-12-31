/**
 * agent-api.test.ts — the emitted static API.
 *
 * The endpoints are what an AI agent answers from, so the properties that matter are
 * less about shape than about honesty: an empty cell must be distinguishable from a
 * failed lookup, it must carry its own caveat, and every count must say which population
 * it counted. All ground truths derive from the built models, never from literals
 * (site/e2e/data.ts:4-16 states the rule and why).
 */

import { afterEach, describe, it, expect } from 'vitest';

import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  buildAgentApi,
  buildMatrix,
  buildTopicIndex,
  buildManifest,
  readCorpusDate,
  serializeApiFile,
  buildPapersIndex,
  buildCatalogIndex,
  SCOPE_NOTE,
  PLACEMENT_NOTE,
  absolutizeSiteHrefs,
  absolutizeFragments,
  assertAbsoluteLinks,
  absolutizeCellLinks,
  nonAbsoluteMarkdownTargets,
  VERSION_NOTE,
  buildNetwork,
  NETWORK_LIMITS_NOTE,
  CITATIONS_HUB_NOTE,
  DATASETS_HUBS_NOTE,
  LICENSES_HUB_NOTE,
  PAPER_LICENSE_NOTE,
  REPOSITORY_ACTIVITY,
} from './agent-api.js';
import { buildGraphModel } from './graph.js';
import { loadAuthorCache } from './authors.js';
import { loadCitationCache } from './generate-data.js';
import { ADDITION_VERBS, CONTENT_PATHS, MOMENTUM_PATHS, MOMENTUM_WINDOW_DAYS, SCOPE_TO_KIND } from './recent.js';
import { BAND_META, CITATION_BANDS } from '../../src/lib/citation-bands.ts';
import { LICENSE_TIERS, licenseTier } from '../../src/lib/licenses.ts';
import { TOPIC_CONTENT_TYPES } from '../../src/lib/topic-types.ts';
import { escapeRegExp } from '../../src/lib/escape-regexp.ts';
import { REPO_BLOB_BASE } from '../../src/content/site-config.ts';
import { RETIRED_BASES, SITE_BASE, SITE_ORIGIN, SITE_URL } from '../../src/content/site-config.ts';
import { buildPapersModel } from './papers.js';
import { buildCatalogModel } from './catalog.js';
import { buildDatasetsModel } from './datasets-entries.js';
import { buildDatasetInventory } from './dataset-inventory.js';
import { buildTopicsModel } from './topics.js';
import { buildTaxonomyModel } from './taxonomy.js';
import {
  ApiCatalogIndexRowSchema, ApiManifestSchema, CatalogEntrySchema, DatasetEntrySchema, DatasetInventoryRowSchema,
  OnRequestStudySchema, ReferenceSchema,
} from './types.js';
import { buildApiTaxonomy } from './search-terms.js';
import { buildReportsModel } from './reports.js';
import { FX, removeTopicAxisFixtures, writeTopicAxisFixture } from './topic-axis-fixture.js';
import { extractInventory } from '../db/extract.js';
import { ndjsonDirOf, readStampedDate, stampCorpus } from '../db/corpus-stamp.js';
import { latestStampDate } from '../db/check-stamp-order.js';
import { NDJSON_DIR } from '../db/lib.js';
import { curatedEntryCount } from './datasets.js';
import { API_VERSION, assertValid } from './openapi.js';
import { readStampedSchemaVersion } from './schema-stamp.js';
import { CORPUS_DATE_COVERS, CORPUS_DATE_EXCLUDES } from './corpus-date-format.js';

const papers = buildPapersModel();
const catalog = buildCatalogModel();
const datasets = buildDatasetsModel();
const inventory = buildDatasetInventory();
const topics = buildTopicsModel();
const taxonomy = buildApiTaxonomy(buildTaxonomyModel());
const reports = buildReportsModel();
const REPO_ROOT = fileURLToPath(new URL('../../../', import.meta.url));
const DATE = '2026-01-01';
// The graph generate-data builds, with both caches, passed wherever the API is built.
const fixtureGraph = buildGraphModel(papers, loadCitationCache(), loadAuthorCache());

describe('matrix.json', () => {
  const matrix = buildMatrix(papers, DATE);

  it('enumerates the COMPLETE grid, not just the populated cells', () => {
    // The whole reason this endpoint exists: papers.json ships only populated cells, so
    // an agent could not tell "no paper here" from "I failed to find one".
    expect(matrix.cells.length).toBe(papers.methods.length * papers.areas.length);
    expect(matrix.cells.length).toBeGreaterThan(papers.cells.length);
    expect(matrix.totalCells).toBe(matrix.populatedCells + matrix.emptyCells);
  });

  it('agrees with the source model on which cells are populated', () => {
    expect(matrix.populatedCells).toBe(papers.cells.length);
    for (const src of papers.cells) {
      const got = matrix.cells.find((c) => c.method === src.method && c.area === src.area);
      expect(got, `${src.method} × ${src.area} missing from matrix.json`).toBeDefined();
      expect(got!.refIds).toEqual(src.refIds);
      expect(got!.emptyInCorpus).toBe(false);
    }
  });

  it('carries the caveat on every empty cell and on no populated one', () => {
    const empty = matrix.cells.filter((c) => c.emptyInCorpus);
    expect(empty.length).toBeGreaterThan(0);
    for (const c of empty) {
      expect(c.scope).toBe(SCOPE_NOTE);
      expect(c.refIds).toEqual([]);
    }
    for (const c of matrix.cells.filter((c) => !c.emptyInCorpus)) {
      expect(c.scope).toBeUndefined();
      expect(c.refIds.length).toBeGreaterThan(0);
    }
  });

  it('states the limit of the claim in words an agent will pass on', () => {
    // If this wording is ever softened, absence-in-corpus starts reading as
    // absence-in-literature, which is the specific error this endpoint guards.
    expect(SCOPE_NOTE).toMatch(/curated selection/i);
    expect(SCOPE_NOTE).toMatch(/not evidence that no such work exists/i);
    // CAAIL is a library, not a model, so it is never described in evaluation terms
    // (tucca-cellag/caail-planning#402).
    expect(SCOPE_NOTE).not.toMatch(/\b(recall|precision|census)\b/i);
  });

  /**
   * SCOPE_NOTE bounds what an EMPTY cell proves; this bounds what a POPULATED one does.
   * An agent that looks up one cell never reads the envelope, so both travel on the cell.
   */
  it('carries the placement caveat on every populated cell and on no empty one', () => {
    const populated = matrix.cells.filter((c) => !c.emptyInCorpus);
    expect(populated.length).toBeGreaterThan(0);
    for (const c of populated) expect(c.placement).toBe(PLACEMENT_NOTE);
    for (const c of matrix.cells.filter((c) => c.emptyInCorpus)) {
      expect(c.placement).toBeUndefined();
    }
    // Exactly one caveat each: both would tell an agent the cell is simultaneously
    // empty and populated.
    expect(matrix.cells.filter((c) => c.scope && c.placement)).toEqual([]);
  });

  /**
   * The two caveats are deliberately different STRENGTHS, and that asymmetry is the thing
   * worth protecting. Absence is weak evidence, so SCOPE_NOTE undercuts it hard. A
   * placement is a real claim, so PLACEMENT_NOTE says how far off one can be without telling an
   * agent to discount the classification — which is the one thing CAAIL adds. If this ever
   * drifts toward "unverified" or "do not rely on", the endpoint starts arguing against
   * its own contribution.
   */
  it('declares its maturity without undercutting the classification', () => {
    expect(matrix.status).toBe('beta');
    expect(matrix.placementsUnderReview).toBe(true);
    expect(PLACEMENT_NOTE).toMatch(/substantive claim/i);
    expect(PLACEMENT_NOTE).toMatch(/closely related cell rather than a paper that does not belong/i);
    expect(PLACEMENT_NOTE).not.toMatch(/\b(recall|precision|census)\b/i);
    expect(PLACEMENT_NOTE).toMatch(/cite the paper/i);
    // Absence stays the stronger caveat of the two.
    expect(SCOPE_NOTE).toMatch(/not evidence that no such work exists/i);
  });
});

describe('index.json manifest', () => {
  const matrix = buildMatrix(papers, DATE);
  const manifest = buildManifest(papers, matrix, DATE, 1) as any;

  it('names only fields the schemas serve, so a renamed key cannot linger in the guidance', () => {
    // The held-check guidance tells agents which keys to match on; each must exist.
    const noteFor = (path: string): string =>
      (manifest.endpoints as { path: string; use: string }[]).find((e) => e.path === path)!.use;
    const ticked = (text: string): string[] => [...text.matchAll(/`([A-Za-z]+)`/g)].map((m) => m[1]!);
    // The note may also name the manifest's own counts (`datasetsTotal`), which it serves too.
    const datasetKeys = new Set([
      'entries', 'inventory', 'onRequest',
      ...Object.keys(DatasetEntrySchema.shape), ...Object.keys(DatasetInventoryRowSchema.shape),
      ...Object.keys(OnRequestStudySchema.shape), ...Object.keys(ApiManifestSchema.shape.counts.shape),
    ]);
    const datasetFields = ticked(noteFor('datasets.json'));
    expect(datasetFields).toEqual(expect.arrayContaining([
      'accession', 'dataDoi', 'paperDoi', 'dataUrl', 'links', 'doiRelation', 'onRequest', 'statement',
    ]));
    for (const f of datasetFields) expect(datasetKeys, f).toContain(f);
    const indexKeys = new Set(Object.keys(ApiCatalogIndexRowSchema.shape));
    for (const f of ticked(noteFor('catalog-index.json'))) expect(indexKeys, f).toContain(f);
  });

  it('promises out-of-scope text for the research areas alone, and each one has it', () => {
    const use = (manifest.endpoints as { path: string; use: string }[]).find((e) => e.path === 'taxonomy.json')!.use;
    expect(use).toContain('Each research area also says what is out of scope');
    const areas = Object.entries((taxonomy as any).axes.area as Record<string, string>);
    expect(areas.length).toBeGreaterThan(5);
    for (const [label, text] of areas) expect(text, label).toMatch(/Out of scope/);
  });

  it('says which content types topics.json spans, every one of them, and not "all content types"', () => {
    // Talks, primers, reference works and funding are content and carry no topic tag, so
    // "all content types" overclaimed; and a type named nowhere is a type an agent will not
    // look for. Read from the built manifest and from the committed file, which is what an
    // agent fetches.
    const committed = JSON.parse(readFileSync(join(REPO_ROOT, 'site', 'public', 'api', 'index.json'), 'utf-8'));
    for (const [where, m] of [['buildManifest', manifest], ['site/public/api/index.json', committed]] as const) {
      const use = (m.endpoints as { path: string; use: string }[]).find((e) => e.path === 'topics.json')!.use;
      expect(use, `${where}: the topics.json entry says "all content types"`).not.toMatch(/\ball content types\b/i);
      const missing = TOPIC_CONTENT_TYPES
        .filter((t) => !new RegExp(`\\b${escapeRegExp(t.plural)}\\b`).test(use))
        .map((t) => t.plural);
      expect(missing, `${where}: the topics.json entry does not name ${missing.join(', ')}: ${use}`).toEqual([]);
    }
  });

  it('counts on-request studies apart, never inside datasetsTotal (tucca-cellag/caail-planning#750)', () => {
    const m = buildManifest(papers, matrix, DATE, 1, { curated: 1, inventory: 2, onRequest: 5 }) as any;
    expect(m.counts.datasetsTotal).toBe(3);
    expect(m.counts.datasetsOnRequest).toBe(5);
  });

  it('labels counts with their population, so "348 papers" cannot be quoted as the matrix corpus', () => {
    const bySection = manifest.counts.papersBySection as Record<string, number>;
    const sum = Object.values(bySection).reduce((a, b) => a + b, 0);

    expect(sum).toBe(papers.references.length);
    expect(manifest.counts.papersAllSections).toBe(papers.references.length);
    expect(manifest.counts.papersMatrixEligible).toBe(bySection['References']);
    // The trap: these are different numbers and both are true of different populations.
    expect(manifest.counts.papersMatrixEligible).toBeLessThan(manifest.counts.papersAllSections);
    // and there really are more than the two sections CLAUDE.md documents
    expect(Object.keys(bySection).length).toBeGreaterThan(2);
  });

  it('describes every endpoint it lists', () => {
    for (const e of manifest.endpoints) {
      expect(e.path).toMatch(/\.json$/);
      expect(e.use.length).toBeGreaterThan(20);
    }
  });
});

describe('topics.json inverted index', () => {
  const built = buildTopicIndex(papers, catalog, datasets, topics, reports) as any;

  it('maps a subject to items across content types, not just papers', () => {
    const slugs = Object.keys(built.index);
    expect(slugs.length).toBeGreaterThan(0);
    const spansTypes = slugs.filter((s) => {
      const e = built.index[s];
      return e.papers.length > 0 && (e.software.length + e.databases.length + e.datasets.length) > 0;
    });
    // The design-decision use case needs resources alongside papers, so this must not
    // collapse into a papers-only index.
    expect(spansTypes.length).toBeGreaterThan(slugs.length / 2);
  });

  it('indexes every topic reference carried by a paper', () => {
    const tagged = papers.references.filter((r) => (r.topics ?? []).length > 0);
    expect(tagged.length).toBeGreaterThan(0);
    for (const r of tagged.slice(0, 40)) {
      for (const t of r.topics!) {
        expect(built.index[t.slug]?.papers, `topic ${t.slug} missing`).toContain(r.id);
      }
    }
  });
});

describe('a tagged field report, from item_topics to both API files (fixture corpus)', () => {
  afterEach(removeTopicAxisFixtures);

  it('reaches the report record, reports.json, the theme and tag counts, and topics.json', () => {
    // The fixture tags the current edition with the fine tag and the superseded one at
    // theme level. Every other input is the real corpus, so the files are built and
    // schema-checked (assertValid) exactly as `pnpm parse` builds them.
    const dir = writeTopicAxisFixture();
    const fxReports = buildReportsModel(dir);
    const fxTopics = buildTopicsModel(dir);
    const tagRef = { slug: FX.tag, label: FX.tagLabel, theme: FX.theme };

    // 1. The report record.
    expect(fxReports.reports.find((r) => r.id === FX.current)!.topics).toEqual([tagRef]);

    const files = buildAgentApi({
      graph: fixtureGraph, papers, catalog, datasets, inventory, topics: fxTopics, taxonomy, reports: fxReports, corpusDate: DATE,
    });
    const body = (name: string) => files.find((f) => f.name === name)!.body as any;

    // 2. api/reports.json carries the same topics on the same record.
    expect(body('reports.json').reports.find((r: { id: string }) => r.id === FX.current).topics).toEqual([tagRef]);

    // 3. The tree counts it: the tag once, the theme for both editions (the union over the
    //    theme and its tag), beside the fixture's one paper.
    const { tree, index } = body('topics.json');
    expect(tree.tags.find((t: { slug: string }) => t.slug === FX.tag).counts)
      .toEqual({ paper: 0, software: 0, database: 0, dataset: 0, report: 1, total: 1 });
    expect(tree.themes.find((t: { slug: string }) => t.slug === FX.theme).counts)
      .toEqual({ paper: 1, software: 0, database: 0, dataset: 0, report: 2, total: 3 });

    // 4. The inverted index lists each edition under the slug it is tagged with.
    expect(index[FX.tag].reports).toEqual([FX.current]);
    expect(index[FX.theme].reports).toEqual([FX.superseded]);
  });
});

describe('buildAgentApi', () => {
  const files = buildAgentApi({ graph: fixtureGraph, papers, catalog, datasets, inventory, topics, taxonomy, reports, corpusDate: DATE });

  it('emits every endpoint the manifest advertises', () => {
    const names = files.map((f) => f.name);
    const manifest = files.find((f) => f.name === 'index.json')!.body as any;
    for (const e of manifest.endpoints) expect(names).toContain(e.path);
  });

  it('stamps every endpoint with the corpus date, so staleness is always visible', () => {
    // openapi.json is the DESCRIPTION, not a described response: a bare `corpusDate` key
    // at its root would make it invalid against the OpenAPI 3.1 meta-schema, so it states
    // the same fact as an x- extension. Assert that, don't exempt it. Its info.version is
    // the shape's version, not the date (tucca-cellag/caail-planning#153).
    for (const f of files.filter((f) => f.name !== 'openapi.json')) {
      expect((f.body as any).corpusDate, `${f.name} has no corpusDate`).toBe(DATE);
    }
    const doc = files.find((f) => f.name === 'openapi.json')!.body as any;
    expect(doc.info.version).not.toBe(DATE);
    expect(doc['x-corpus-date']).toBe(DATE);
  });

  it('serves the shape\'s version beside the corpus date, read from the committed stamp (tucca-cellag/caail-planning#153)', () => {
    const manifest = files.find((f) => f.name === 'index.json')!.body as any;
    const doc = files.find((f) => f.name === 'openapi.json')!.body as any;
    const stamped = readStampedSchemaVersion();
    expect(manifest.apiVersion).toBe(API_VERSION);
    expect(manifest.schemaVersion).toBe(stamped);
    expect(doc.info.version).toBe(`${API_VERSION}.${stamped}`);
    // The keys sit beside corpusDate, where a consumer reads the date.
    const keys = Object.keys(manifest);
    expect(keys.slice(keys.indexOf('corpusDate'), keys.indexOf('corpusDate') + 4))
      .toEqual(['corpusDate', 'apiVersion', 'schemaVersion', 'versionNote']);
  });

  it('serves a schema version it is given, in both places, so the stamp is the only source', () => {
    const given = buildAgentApi({ graph: fixtureGraph, papers, catalog, datasets, inventory, topics, taxonomy, reports, corpusDate: DATE, schemaVersion: 7 });
    expect((given.find((f) => f.name === 'index.json')!.body as any).schemaVersion).toBe(7);
    expect((given.find((f) => f.name === 'openapi.json')!.body as any).info.version).toBe(`${API_VERSION}.7`);
  });

  it('says what each version signal dates, and narrows the corpus date to the catalog entries', () => {
    const manifest = files.find((f) => f.name === 'index.json')!.body as any;
    expect(manifest.versionNote).toBe(VERSION_NOTE);
    expect(VERSION_NOTE).toContain(`corpusDate dates ${CORPUS_DATE_COVERS}. It does not date ${CORPUS_DATE_EXCLUDES}.`);
    expect(VERSION_NOTE).toMatch(/info\.version is the string apiVersion\.schemaVersion, two whole numbers/);
    expect(VERSION_NOTE).toMatch(/treat any difference in it as a change of shape/);
    // No promise of order: a pull request's base can lag main, so the guard cannot make one.
    expect(VERSION_NOTE).not.toMatch(/only ever goes up|never resets/);
    // What a consumer could mistake for shape is named: endpoint prose counts, column keys do not.
    expect(VERSION_NOTE).toMatch(/endpoint descriptions included/);
    expect(VERSION_NOTE).toMatch(/does not count the keys of open maps, which the content names/);
    for (const key of ['`columns`', '`counts.papersBySection`', 'taxonomy.json', 'topics.json']) {
      expect(VERSION_NOTE, key).toContain(key);
    }
    const doc = files.find((f) => f.name === 'openapi.json')!.body as any;
    expect(doc.info.description).toContain(`dates ${CORPUS_DATE_COVERS}. It does not date ${CORPUS_DATE_EXCLUDES}.`);
    expect(doc.info.description).toMatch(/<apiVersion>\.<schemaVersion>/);
    expect(doc.info.description).toMatch(/`versionNote` says exactly what it covers/);
    // Consumers written when info.version held the date are told it moved.
    expect(doc.info.description).toMatch(/Before schema version 1 .*`info\.version` carried the corpus date; `x-corpus-date` carries it now/);
  });

  it('names every open map in the served shape, so a new one cannot leave versionNote short', () => {
    // Each open map (a z.record) in components, and the words in VERSION_NOTE that name it. A new
    // one fails the first assertion until it is placed here and named in the note.
    const NAMED: Record<string, string> = {
      'Manifest.counts.papersBySection': '`counts.papersBySection`',
      'Topics.index': 'topics.json',
      'Taxonomy.definitions': 'taxonomy.json',
      'Taxonomy.axes.area': 'taxonomy.json',
      'Taxonomy.axes.method': 'taxonomy.json',
      'Taxonomy.axes.theme': 'taxonomy.json',
      'Taxonomy.searchTerms.areas': 'taxonomy.json',
      'Taxonomy.searchTerms.methods': 'taxonomy.json',
      'Datasets.species': 'datasets.json',
      // Keyed by the placement spec's slug-like keys, which "keyed by label or slug" covers.
      'Taxonomy.searchTerms.subAreas': 'taxonomy.json',
      'Taxonomy.searchTerms.whitespace': 'taxonomy.json',
      'DatasetInventoryRow.columns': '`columns`',
    };
    const doc = files.find((f) => f.name === 'openapi.json')!.body as any;
    const found: string[] = [];
    const walk = (node: unknown, path: string[]): void => {
      if (Array.isArray(node)) return node.forEach((n) => walk(n, path));
      if (node === null || typeof node !== 'object') return;
      const n = node as Record<string, unknown>;
      if (n.additionalProperties !== null && typeof n.additionalProperties === 'object') found.push(path.join('.'));
      for (const [k, v] of Object.entries(n)) walk(v, k === 'properties' ? path : [...path, k]);
    };
    for (const [id, schema] of Object.entries(doc.components.schemas)) walk(schema, [id]);
    // `properties` hops are dropped from the path; any other keyword hop would show in it.
    expect(found.sort()).toEqual(Object.keys(NAMED).sort());
    for (const [path, words] of Object.entries(NAMED)) expect(VERSION_NOTE, path).toContain(words);
  });

  it('accepts any wording of an envelope note, so rewording one is content (tucca-cellag/caail-planning#153)', () => {
    // A note is content: its schema must accept any wording, so rewording it does not fail the
    // build. That it stays out of the hash is schema-stamp.test.ts's no-const check.
    const manifest = structuredClone(files.find((f) => f.name === 'index.json')!.body) as Record<string, unknown>;
    const notes = Object.keys(manifest).filter((k) => k.endsWith('Note'));
    expect(notes).toEqual(expect.arrayContaining(['scopeNote', 'placementNote', 'versionNote']));
    for (const k of notes) manifest[k] = `${String(manifest[k])} Reworded.`;
    expect(() => assertValid('index.json', manifest)).not.toThrow();
  });

  it('stamps a real date when none is supplied', () => {
    // Every other test passes corpusDate explicitly, so none of them exercise the
    // default. A shorthand `{ corpusDate }` once captured the same-named function
    // instead of the string, and JSON.stringify silently dropped it: the output was
    // deterministic and every assertion still passed while the field was undefined.
    const dflt = buildAgentApi({ graph: fixtureGraph, papers, catalog, datasets, inventory, topics, taxonomy, reports });
    for (const f of dflt) {
      const d =
        f.name === 'openapi.json'
          ? (f.body as { 'x-corpus-date'?: unknown })['x-corpus-date']
          : (f.body as { corpusDate?: unknown }).corpusDate;
      expect(typeof d, `${f.name} corpusDate is not a string`).toBe('string');
      expect(d as string).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    }
  });

  it('derives the date from the corpus, not the clock, so the CI sync guard is stable', () => {
    // The emitted files are committed and CI re-runs the parse to diff them. A
    // build-time `new Date()` would differ on any later day and fail the guard.
    const a = buildAgentApi({ graph: fixtureGraph, papers, catalog, datasets, inventory, topics, taxonomy, reports });
    const b = buildAgentApi({ graph: fixtureGraph, papers, catalog, datasets, inventory, topics, taxonomy, reports });
    expect(JSON.stringify(a)).toBe(JSON.stringify(b));

    // Asserting the date differs from today would be flaky: a stamp made today makes them
    // legitimately equal. The real properties are that it comes from the corpus stamp and
    // is not in the future by more than the order guard allows, read from the guard's own
    // rule: a stricter one here would fail a stamp the guard let onto main.
    const d = (a[0]!.body as { corpusDate: string }).corpusDate;
    expect(d).toBe(readCorpusDate(REPO_ROOT));
    expect(d).toBe(readStampedDate(NDJSON_DIR));
    expect(d <= latestStampDate(new Date().toISOString().slice(0, 10))).toBe(true);
  });

  it('dates its output from the corpus stamp with no git at all, and refuses a stale stamp', () => {
    // The date used to come from `git log -- site/db/ndjson`, which a shallow clone answered
    // wrongly and a tarball not at all. The stamp is a file, so a directory that is not a git
    // repository dates its output the same way (tucca-cellag/caail-planning#655).
    const root = mkdtempSync(join(tmpdir(), 'caail-no-git-'));
    try {
      const dir = ndjsonDirOf(root);
      mkdirSync(dir, { recursive: true });
      writeFileSync(join(dir, 'items.ndjson'), '{}\n');
      stampCorpus(dir, new Date('2026-11-14T12:00:00Z'));
      expect(readCorpusDate(root)).toBe('2026-11-14');

      writeFileSync(join(dir, 'items.ndjson'), '{"edited":true}\n');
      expect(() => readCorpusDate(root)).toThrow(/changed after it was stamped.*db:stamp/);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it('serialises without throwing (no cycles, no undefined-only bodies)', () => {
    for (const f of files) {
      const json = JSON.stringify(f.body);
      expect(json.length, `${f.name} serialised empty`).toBeGreaterThan(100);
    }
  });
});

// ---------------------------------------------------------------------------
// reports.json — the field-report endpoint must carry enough to stop a stale
// recommendation: the derived recency fields, and a manifest promise that says so.
// ---------------------------------------------------------------------------

describe('reports.json (field reports)', () => {
  const files = buildAgentApi({ graph: fixtureGraph, papers, catalog, datasets, inventory, topics, taxonomy, reports, corpusDate: DATE });
  const body = files.find((f) => f.name === 'reports.json')!.body as any;
  const manifest = files.find((f) => f.name === 'index.json')!.body as any;

  it('is emitted and advertised, so an agent can discover it from the manifest', () => {
    expect(body, 'reports.json was not emitted').toBeDefined();
    expect(manifest.endpoints.map((e: any) => e.path)).toContain('reports.json');
  });

  it('carries every record from the model, one per edition', () => {
    // Ground truth is the built model, never a literal, so this cannot drift as editions land.
    expect(body.reports).toHaveLength(reports.reports.length);
    expect(manifest.counts.fieldReportEditions).toBe(reports.reports.length);
  });

  it('ships the derived recency fields on every record, which is the whole point of the endpoint', () => {
    expect(body.reports.length).toBeGreaterThan(0); // sanity: the fixture is not empty
    for (const r of body.reports) {
      expect(typeof r.current, `${r.id} has no current flag`).toBe('boolean');
      // present-and-typed rather than truthy: supersededBy is legitimately null on a current
      // record, and seriesSlug is null on a one-off.
      expect(r).toHaveProperty('supersededBy');
      expect(r).toHaveProperty('seriesSlug');
      expect(typeof r.editionLabel).toBe('string');
      expect(Array.isArray(r.seriesEditions)).toBe(true);
    }
  });

  it('marks exactly one edition current per series, so "grab the latest" is unambiguous', () => {
    // The stale-recommendation guard: within a series, one and only one record is current, and
    // every superseded record points at THAT record's id. A one-off (seriesSlug null) is its
    // own latest and points nowhere.
    const bySeries = new Map<string, any[]>();
    for (const r of body.reports) {
      if (r.seriesSlug === null) {
        expect(r.current, `${r.id} is a one-off but not current`).toBe(true);
        expect(r.supersededBy).toBeNull();
        continue;
      }
      (bySeries.get(r.seriesSlug) ?? bySeries.set(r.seriesSlug, []).get(r.seriesSlug)!).push(r);
    }
    for (const [series, list] of bySeries) {
      const current = list.filter((r) => r.current);
      expect(current, `series ${series} must have exactly one current edition`).toHaveLength(1);
      const currentId = current[0].id;
      for (const r of list.filter((r) => !r.current)) {
        expect(r.supersededBy, `${r.id} must point at its current edition`).toBe(currentId);
      }
    }
  });

  it('states the latest-edition rule in the manifest, where an agent will read it', () => {
    // If this wording is softened, an agent stops being told to prefer the current edition and
    // can recommend a superseded report as the state of the field — the exact failure tucca-cellag/caail-planning#140
    // exists to prevent.
    const use = manifest.endpoints.find((e: any) => e.path === 'reports.json').use as string;
    expect(use).toMatch(/current/i);
    expect(use).toMatch(/supersed/i);
  });
});

// ---------------------------------------------------------------------------
// datasets.json — the endpoint must carry what its own manifest advertises
// ---------------------------------------------------------------------------

/** An inventory table's rows whose Species cell is `cell`, the page's own record of which animal a row is about. */
const rowsOfSpecies = (table: { header: string[]; rows: string[][] }, cell: string): string[][] => {
  const at = table.header.indexOf('Species');
  expect(at).toBeGreaterThanOrEqual(0);
  return table.rows.filter((r) => r[at] === cell);
};

/**
 * The manifest calls this endpoint "Curated dataset entries AND per-species inventory",
 * and the inventory rows are the per-study deposits — accession, tissue, assay, size —
 * i.e. the only things in the corpus a researcher could actually combine their own run
 * with. Shipping the 45 curated entries alone left an agent seeing 3 bovine datasets
 * where a reader of the bovine inventory saw 34, and the count-only treatment of inventory
 * rows in the /topics/ hub is no precedent: that is a browsing-UI choice about
 * unlinkable rows, this is an endpoint naming them in its own manifest.
 *
 * Ground truth is the canonical Markdown, never a literal, so these can't drift as the
 * corpus grows.
 */
describe('datasets.json inventory', () => {
  const mammals = extractInventory(join(REPO_ROOT, 'Datasets', 'Mammals.md'))!;
  const cowRows = rowsOfSpecies(mammals, '*Bos taurus*');
  const files = buildAgentApi({ graph: fixtureGraph, papers, catalog, datasets, inventory, topics, taxonomy, reports, corpusDate: DATE });
  const body = files.find((f) => f.name === 'datasets.json')!.body as any;
  const manifest = files.find((f) => f.name === 'index.json')!.body as any;

  /** Everything the endpoint offers for one species, however it is partitioned. */
  const itemsForSpecies = (b: any, species: string): any[] =>
    [...(b.entries ?? []), ...(b.inventory ?? [])].filter((e: any) => e.species.includes(species));

  /** Everything the endpoint offers for one dataset page, however it is partitioned. */
  const itemsForPage = (b: any, page: string): any[] =>
    [...(b.entries ?? []), ...(b.inventory ?? [])].filter((e: any) => e.page === page);

  it('delivers the inventory its manifest promises', () => {
    // If this ever fails, the fix is to carry the rows — NOT to soften the manifest.
    const promise = manifest.endpoints.find((e: any) => e.path === 'datasets.json').use;
    expect(promise).toMatch(/inventory/i);
    expect(cowRows.length).toBeGreaterThan(0);
    expect(itemsForSpecies(body, 'cow').length).toBeGreaterThanOrEqual(cowRows.length);
  });

  it('reaches the deposits an agent would integrate against, not just the curated three', () => {
    // The behavioural check from the issue: "which bovine datasets could I combine my own
    // run with". Answering it needs accessions/repository links, which only the inventory
    // rows carry — every curated bovine entry is a portal or a model file.
    const deposits = cowRows.filter((r) => /\]\(https?:\/\//.test(r.join(' ')));
    expect(deposits.length).toBeGreaterThan(10); // sanity: the ground truth is not empty

    const reachable = itemsForSpecies(body, 'cow').flatMap((e: any) => e.links ?? []);
    expect(new Set(reachable).size).toBeGreaterThanOrEqual(deposits.length);
  });

  it('labels a row so a consumer can tell it from a curated entry', () => {
    for (const row of body.inventory ?? []) expect(row.kind).toBe('inventory');
    for (const e of body.entries ?? []) expect(e.kind).not.toBe('inventory');
    expect((body.inventory ?? []).length).toBeGreaterThan(0);
  });

  it('reaches the benchmark datasets, which live under H2 rather than H3 headings', () => {
    // #156. Every other dataset page puts one curated entry per `###`; Datasets/Benchmarks.md
    // puts one per `##`. The extractor keyed on depth 3, so the benchmarks fell through the gap
    // between two heading conventions and reached the endpoint in neither partition.
    //
    // Ground truth is read from the Markdown — a different path from the endpoint, which is
    // built from the committed NDJSON. It must be `curatedEntryCount`, not a raw H2 count: the
    // page is explicitly allowed to grow a `## Further reading` footer, and a raw count would
    // then demand an 18th dataset and fail against correct code.
    const onPage = curatedEntryCount(REPO_ROOT, 'Benchmarks');
    expect(onPage).toBeGreaterThan(10); // sanity: the ground truth is not empty
    expect(itemsForPage(body, 'Benchmarks').length).toBe(onPage);
  });

  it('answers "what evaluation data does CAAIL index" with resources, not just names', () => {
    // The behavioural check: an agent choosing a benchmark needs somewhere to fetch it.
    const benchmarks = itemsForPage(body, 'Benchmarks');
    const named = benchmarks.find((e: any) => /MassSpecGym/i.test(e.name));
    expect(named, 'MassSpecGym should be reachable from the datasets endpoint').toBeDefined();
    expect(named.url).toMatch(/^https?:\/\//);
    // Every benchmark should be fetchable: an eval dataset an agent cannot reach is a name,
    // not a resource. `url` is nullable in the schema (unlinked GEM headings on the species
    // pages use it, and emit.test.ts covers that shape) — but on this page it should never
    // be exercised, because a benchmark always has a canonical home to link.
    for (const e of benchmarks) {
      expect(e.url, `${e.name} has no URL — link its heading`).toMatch(/^https?:\/\//);
    }
  });

  it('names its columns, since they differ per page', () => {
    // The header is each page's own, so positional cells would be unreadable without it.
    const onMammals = (body.inventory ?? []).filter((r: any) => r.page === 'Mammals');
    expect(onMammals.length).toBe(mammals.rows.length);
    for (const r of onMammals) expect(Object.keys(r.columns)).toEqual(mammals.header);
  });
});

/**
 * The same properties, asserted against the COMMITTED ARTIFACT rather than the freshly
 * built model. The two can disagree — that is exactly what the CI sync guard (`parse`
 * then `git diff --exit-code -- site/public/api`) exists to catch — and a model-only
 * assertion would pass while the file an agent actually fetches is still wrong.
 */
describe('site-relative hrefs in the API', () => {
  it('absolutizes every root-relative href or src and leaves the rest of the HTML alone', () => {
    expect(
      absolutizeSiteHrefs(
        `<a href="${SITE_BASE}/papers/explorer/">P</a> <img src="${SITE_BASE}/og.png"> <span data-href="${SITE_BASE}/x/">d</span> ` +
          `<a href="https://x.org/">x</a> <a href="//cdn.x.org/a">c</a> see ${SITE_BASE}/talks/`,
      ),
    ).toBe(
      `<a href="${SITE_URL}papers/explorer/">P</a> <img src="${SITE_URL}og.png"> <span data-href="${SITE_BASE}/x/">d</span> ` +
        `<a href="https://x.org/">x</a> <a href="//cdn.x.org/a">c</a> see ${SITE_BASE}/talks/`,
    );
  });

  it('fails on a root-relative link outside the base instead of publishing a 404', () => {
    // Every site link the rewriters emit carries the base; one that does not is a bug.
    // Run under a subpath base whatever the deployed one is: at a domain root every
    // root-relative path is inside '', so the deployed base cannot reach this branch.
    const [base, url] = ['/sub', 'https://example.org/sub/'];
    expect(() => absolutizeSiteHrefs('<a href="/talks/">T</a>', base, url)).toThrow(/outside the site base/);
    expect(() => absolutizeSiteHrefs('<a href="/subx/">T</a>', base, url)).toThrow(/outside the site base/);
    expect(absolutizeSiteHrefs('<a href="/sub/talks/">T</a>', base, url)).toBe('<a href="https://example.org/sub/talks/">T</a>');
  });

  it('fails on a link under a retired base instead of publishing a 404', () => {
    // Runs at any base, unlike the test above: a stale `/caail/...` href is the defect a
    // domain-root base cannot see, since every root-relative path is inside ''.
    const retired = RETIRED_BASES.filter((b) => b !== SITE_BASE);
    expect(retired.length).toBeGreaterThan(0);
    for (const b of retired) {
      expect(() => absolutizeSiteHrefs(`<a href="${b}/datasets/mammals/">C</a>`)).toThrow(/retired base/);
      expect(() => absolutizeSiteHrefs(`<a href="${b}">C</a>`)).toThrow(/retired base/);
      expect(() => absolutizeSiteHrefs(`<a href="${b}?t=x">C</a>`)).toThrow(/retired base/);
      expect(() => absolutizeSiteHrefs(`<a href="${b}#matrix">C</a>`)).toThrow(/retired base/);
    }
    // A current-base path that merely starts with the same letters is not retired.
    expect(absolutizeSiteHrefs(`<a href="${SITE_BASE}/caailx/">C</a>`)).toBe(`<a href="${SITE_URL}caailx/">C</a>`);
  });

  it('fails on any link the API cannot make absolute, so the spec promise holds', () => {
    // A relative non-.md link passes both rewrites untouched and is broken everywhere.
    expect(() => assertAbsoluteLinks('<a href="./site/db/schema.sql">s</a>')).toThrow(/not an absolute URL/);
    expect(() => assertAbsoluteLinks('<a href="https://x.org/">x</a> <a href="mailto:a@b.c">m</a>')).not.toThrow();
  });

  it('leaves a data-href fragment alone, like the site-href pass does', () => {
    expect(absolutizeFragments('<span data-href="#x">d</span>', 'Software.md')).toBe('<span data-href="#x">d</span>');
  });

  it('builds the absolute URL from site-config, the module astro.config.mjs reads', () => {
    expect(SITE_URL).toBe(`${SITE_ORIGIN}${SITE_BASE}/`);
    expect(readFileSync(join(REPO_ROOT, 'site', 'astro.config.mjs'), 'utf-8'))
      .toMatch(/from '\.\/src\/content\/site-config\.ts'/);
  });

  it('resolves a summary fragment against its own source file', () => {
    // No anchor map for Software.md yet, so the fragment goes where it was written to resolve.
    expect(absolutizeFragments('<a href="#causalbench">x</a>', 'Software.md'))
      .toBe('<a href="https://github.com/tucca-cellag/caail/blob/main/Software.md#causalbench">x</a>');
  });

  it("resolves a dataset cell's relative links: a .md target as the site does, a fragment to the page's GitHub source (tucca-cellag/caail-planning#348)", () => {
    const rewrite = (md: string): string => absolutizeCellLinks(md, 'Datasets/Birds.md').md;
    // A card or island route takes no unknown anchor, so Papers.md#193 keeps its GitHub blob.
    expect(rewrite('companion to [Papers.md #193](../Papers.md#193)'))
      .toBe('companion to [Papers.md #193](https://github.com/tucca-cellag/caail/blob/main/Papers.md#193)');
    // A root-relative target is read from the repo root, as GitHub reads it.
    expect(rewrite('[r](/Papers.md#193)')).toBe('[r](https://github.com/tucca-cellag/caail/blob/main/Papers.md#193)');
    // A rendered prose page becomes its site route.
    expect(rewrite('see [Mammals.md](./Mammals.md)')).toBe(`see [Mammals.md](${SITE_URL}datasets/mammals/)`);
    // A fragment resolves against the cell's own page, where it was written to resolve.
    expect(rewrite('[above](#featured-atlases)'))
      .toBe('[above](https://github.com/tucca-cellag/caail/blob/main/Datasets/Birds.md#featured-atlases)');
    // Every title and destination form remark reads is rewritten, and only the destination changes.
    for (const [md, want] of [
      ['[c](./Mammals.md "Mammals page")', `[c](${SITE_URL}datasets/mammals/ "Mammals page")`],
      ["[c](./Mammals.md 'Mammals')", `[c](${SITE_URL}datasets/mammals/ 'Mammals')`],
      ['[c](./Mammals.md (Mammals))', `[c](${SITE_URL}datasets/mammals/ (Mammals))`],
      ['[c](<./Mammals.md>)', `[c](<${SITE_URL}datasets/mammals/>)`],
    ] as const) {
      expect(rewrite(md), md).toBe(want);
    }
    const absolute = '[`GSE1`](https://www.ncbi.nlm.nih.gov/geo/query/acc.cgi?acc=GSE1) and [m](mailto:a@b.c)';
    expect(rewrite(absolute)).toBe(absolute);
    // Link syntax quoted in a code span is not a link, so it is left as written.
    expect(rewrite('write `[x](./Mammals.md)` to link')).toBe('write `[x](./Mammals.md)` to link');
    // A title holding the destination's own text is not mistaken for the destination.
    expect(rewrite('[Mammals](./Mammals.md "see ](./Mammals.md")'))
      .toBe(`[Mammals](${SITE_URL}datasets/mammals/ "see ](./Mammals.md")`);
    // A cell is inline content, as in its table: HTML at its start cannot hide its links,
    // and text shaped like a definition is text.
    for (const [md, want] of [
      ['<div>[x](./Mammals.md)</div>', `<div>[x](${SITE_URL}datasets/mammals/)</div>`],
      ['<!-- note --> [x](./Mammals.md)', `<!-- note --> [x](${SITE_URL}datasets/mammals/)`],
      ['<details><summary>s</summary>[x](./Mammals.md)</details>', `<details><summary>s</summary>[x](${SITE_URL}datasets/mammals/)</details>`],
      ['[a]: ./Mammals.md', '[a]: ./Mammals.md'],
    ] as const) {
      expect(rewrite(md), md).toBe(want);
    }
  });

  it('finds every link target that is not absolute, and nothing in a code span', () => {
    for (const md of [
      '[s](./site/db/schema.sql)', '[s](<../a b.csv>)', "[x](../a.csv 't')", '[x](../a.csv (t))',
      '[x](../wiki_(a).csv)', '![f](fig.png)', '<a href="../x.csv">x</a>', '[x](#)',
      '[x](https://github.com/tucca-cellag/caail/blob/main/../outside.md)',
      '[x](https://github.com/tucca-cellag/caail/blob/main/Datasets/Birds.md#)',
      // An unquoted value: remark reads one holding '/' as text, but CommonMark reads it as a tag.
      '<a href=data.csv>x</a>', '<a href=../data/x.csv>x</a>', "<img src='fig.png'>", '<img alt="a > b" src="../fig.png">',
      '<a title="<!--" href="../x.csv">x</a> <!-- note -->',
    ]) {
      expect(nonAbsoluteMarkdownTargets(md), md).toHaveLength(1);
    }
    for (const md of [
      '[x](https://x.org/a?b=1#c) [m](mailto:a@b.c)', 'quoted `[x](../y.csv)` syntax', 'see https://x.org/a', 'no links',
      '[ENA FTP](ftp://ftp.sra.ebi.ac.uk/vol1/fastq/SRR123/)', '[q](https://x.org/view?path=./data)',
      // Another site's URL is taken as written, dot segment, empty fragment and all.
      '[x](https://h.org/a/./b)', 'www.example.org/a/../b', 'see https://tool.org/app# here',
      // data-src is no link a browser follows.
      '<img data-src="fig.png" src="https://x.org/a.png">',
      // Attribute-like text outside a tag is not an attribute, nor is a comment.
      '[v](https://x.org/view?id=1&src=GEO)', '<!-- src=fig.png --> text', 'cited as [1] and [2]', 'quoted `[a][b]` syntax',
      // A reference link is a link only where its page defines the label, which no dataset
      // page may, so in a cell it is text; so are citation brackets and escaped brackets.
      'see [GEO][geo]', 'see [*GEO*][geo]', 'cited as [1][2]', 'escaped \\[a\\]\\[b\\]',
      // A tag quoted inside a comment is no link.
      '<!-- <img src=fig.png> --> text',
    ]) {
      expect(nonAbsoluteMarkdownTargets(md), md).toEqual([]);
    }
  });

  it('holds the catalog HTML check to the same rule as the dataset Markdown check', () => {
    for (const url of ['https://github.com/tucca-cellag/caail/blob/main/../x.md', `${SITE_URL}datasets/mammals/#`]) {
      expect(() => assertAbsoluteLinks(`<a href="${url}">x</a>`), url).toThrow(/not an absolute URL/);
    }
    // A third-party link with a dot segment or an empty fragment is that site's own URL.
    for (const url of ['https://host.org/docs/./index.html', 'https://tool.org/app#']) {
      expect(() => assertAbsoluteLinks(`<a href="${url}">x</a>`), url).not.toThrow();
    }
    expect(() => assertAbsoluteLinks('<a href="ftp://ftp.ebi.ac.uk/pub/">f</a>')).not.toThrow();
    // It finds single-quoted and bare values too, and passes over data-src.
    for (const html of ["<a href='../x.md'>x</a>", '<a href=x.csv>x</a>']) {
      expect(() => assertAbsoluteLinks(html), html).toThrow(/not an absolute URL/);
    }
    expect(() => assertAbsoluteLinks('<img data-src="fig.png" src="https://x.org/a.png">')).not.toThrow();
    // An attribute-like run in visible text, or in a comment, is not read as an attribute.
    expect(() => assertAbsoluteLinks('<a href="https://x.org/view?id=1&amp;src=GEO">https://x.org/view?id=1&amp;src=GEO</a>')).not.toThrow();
    expect(() => assertAbsoluteLinks('<p>see <!-- src=fig.png --> here</p>')).not.toThrow();
    expect(() => assertAbsoluteLinks('<p><!-- <img src="x.png"> --></p>')).not.toThrow();
    // A quoted '>' does not end the tag, so a later src is still read.
    expect(() => assertAbsoluteLinks('<img alt="a > b" src="../fig.png">')).toThrow(/not an absolute URL/);
    // It never reads less than the whole-string check before it: no space between
    // attributes, an empty comment, and a '<!--' quoted inside a tag all still fail.
    for (const html of [
      '<a href="/software/"title="t">x</a>', '<!--> <a href="../x.md">x</a> <!-- n -->',
      '<a title="<!--" href="../x.csv">x</a> <!-- note -->',
    ]) {
      expect(() => assertAbsoluteLinks(html), html).toThrow(/not an absolute URL/);
    }
  });

  it('fails the build on a cell link left not absolute, naming the row and the file once', () => {
    const bad: typeof inventory = {
      ...inventory,
      inventory: [...inventory.inventory, {
        ...inventory.inventory[0]!, id: 'ds:fixture-bad-link', page: 'Birds', columns: { Description: '[s](./site/db/schema.sql)' },
      }],
    };
    expect(() => buildAgentApi({ graph: fixtureGraph, papers, catalog, datasets, inventory: bad, topics, taxonomy, reports, corpusDate: DATE }))
      .toThrow(/^agent-api: inventory row ds:fixture-bad-link: Datasets\/Birds\.md: Markdown link target "\.\/site\/db\/schema\.sql" is not an absolute URL\.$/);
    const empty: typeof inventory = {
      ...inventory,
      inventory: [...inventory.inventory, {
        ...inventory.inventory[0]!, id: 'ds:fixture-empty-link', page: 'Birds', columns: { Description: 'see [GEO]()' },
      }],
    };
    expect(() => buildAgentApi({ graph: fixtureGraph, papers, catalog, datasets, inventory: empty, topics, taxonomy, reports, corpusDate: DATE }))
      .toThrow(/Datasets\/Birds\.md: a link has an empty target/);
    // An empty fragment is not rewritten to a URL ending in a bare '#'; it is reported instead.
    expect(absolutizeCellLinks('[x](#)', 'Datasets/Birds.md')).toEqual({ md: '[x](#)', notAbsolute: ['#'] });
  });

  it('ships no relative Markdown link target in any emitted endpoint', () => {
    // An agent reading the JSON off-site resolves ../Papers.md against the API URL and 404s.
    // A row of its own carries the relative links, so this holds whatever the corpus says.
    const fixture: typeof inventory = {
      ...inventory,
      inventory: [...inventory.inventory, {
        ...inventory.inventory[0]!, id: 'ds:fixture-relative-links', page: 'Birds',
        columns: { Description: 'see [Mammals.md](./Mammals.md) and [Papers.md #193](../Papers.md#193)' },
      }],
    };
    const files = buildAgentApi({ graph: fixtureGraph, papers, catalog, datasets, inventory: fixture, topics, taxonomy, reports, corpusDate: DATE });
    const row = (files.find((f) => f.name === 'datasets.json')!.body as any).inventory
      .find((r: any) => r.id === 'ds:fixture-relative-links');
    expect(row.columns.Description).toBe(
      `see [Mammals.md](${SITE_URL}datasets/mammals/) and [Papers.md #193](https://github.com/tucca-cellag/caail/blob/main/Papers.md#193)`);
    const strings = (v: unknown): string[] =>
      typeof v === 'string' ? [v] : v && typeof v === 'object' ? Object.values(v).flatMap(strings) : [];
    for (const f of files.filter((f) => f.name !== 'openapi.json')) {
      const bad = strings(f.body).flatMap(nonAbsoluteMarkdownTargets);
      expect(bad, f.name).toEqual([]);
    }
  });

  it('ships no root-relative or fragment-only href in any emitted endpoint', () => {
    // An agent reading the JSON off-site (or from the raw mirror) cannot resolve
    // "/…" or "#…"; the parser's catalog summaries carry both forms for the site.
    const files = buildAgentApi({ graph: fixtureGraph, papers, catalog, datasets, inventory, topics, taxonomy, reports, corpusDate: DATE });
    const input = JSON.stringify(catalog);
    expect(input).toContain(`href=\\"${SITE_BASE}/`); // the input really has them
    expect(input).toContain('href=\\"#');
    for (const f of files) {
      const out = JSON.stringify(f.body);
      // any root-relative href or src, base or not (protocol-relative // excepted)
      expect(out, f.name).not.toMatch(/\b(?:href|src)=\\"\/(?!\/)/);
      expect(out, f.name).not.toContain('href=\\"#');
    }
  });
});

describe('site/public/api/datasets.json (the shipped file)', () => {
  const shipped = JSON.parse(
    readFileSync(join(REPO_ROOT, 'site', 'public', 'api', 'datasets.json'), 'utf-8'),
  );
  const cowRows = rowsOfSpecies(extractInventory(join(REPO_ROOT, 'Datasets', 'Mammals.md'))!, '*Bos taurus*');

  it('carries no relative Markdown link in any inventory cell (tucca-cellag/caail-planning#348)', () => {
    const relative = (shipped.inventory ?? []).flatMap((r: any) =>
      Object.values(r.columns as Record<string, string>).flatMap((cell) =>
        nonAbsoluteMarkdownTargets(cell).map((t) => `${r.id}: ${t}`)));
    expect(relative).toEqual([]);
  });

  it('shows an agent as many bovine datasets as a reader of Datasets/Mammals.md sees', () => {
    const cow = [...(shipped.entries ?? []), ...(shipped.inventory ?? [])].filter(
      (e: any) => e.species.includes('cow'),
    );
    expect(cowRows.length).toBeGreaterThan(0);
    expect(cow.length).toBeGreaterThanOrEqual(cowRows.length);
  });

  it('shows an agent every benchmark a reader of Datasets/Benchmarks.md sees', () => {
    const shippedBenchmarks = [...(shipped.entries ?? []), ...(shipped.inventory ?? [])].filter(
      (e: any) => e.page === 'Benchmarks',
    );
    expect(shippedBenchmarks.length).toBe(curatedEntryCount(REPO_ROOT, 'Benchmarks'));
  });
});

/**
 * The compact indexes.
 *
 * These exist because two agents, given only the published skill and the live endpoints,
 * were measured answering from a silently truncated fetch: "No matches found" for terms
 * that are in the corpus, "Total database entries: 0" against 150 databases, and a section
 * that exists reported as absent. The endpoints were complete and correct; the failure was
 * their size meeting a fetch tool that summarises rather than returning bytes.
 *
 * So the property under test is SIZE and COVERAGE together: every item present, and small
 * enough that the tool which truncated the parent does not truncate this. A shape-only
 * test would pass happily on an index that had quietly grown back to the parent's size.
 */
describe('the compact indexes', () => {
  const built = buildAgentApi({ graph: fixtureGraph, papers, catalog, datasets, inventory, topics, taxonomy, reports, corpusDate: DATE });
  const body = (name: string) => built.find((f) => f.name === name)!.body as any;
  const bytes = (name: string) => Buffer.byteLength(serializeApiFile(name, built.find((f) => f.name === name)!.body));

  it('carries EVERY reference, including the ones no matrix cell reaches', () => {
    const rows = body('papers-index.json').references as { id: number; methods: string[] }[];
    expect(rows).toHaveLength(papers.references.length);
    expect(new Set(rows.map((r) => r.id)).size).toBe(papers.references.length);

    // The exact failure this endpoint was built after: references that answer a question
    // directly, are indexed, and appear in no cell. Derived rather than hardcoded — if the
    // corpus ever holds none, this assertion should be deleted, not weakened.
    const offMatrix = rows.filter((r) => r.methods.length === 0);
    expect(offMatrix.length, 'no off-matrix references, so this endpoint guards nothing').toBeGreaterThan(0);
  });

  it('gives index.json a figure for every index, or the check it prescribes is impossible', () => {
    // The skill tells a reader to compare the rows they parsed against index.json, because
    // index.json is small enough to be the least likely to be cut. That only works if index.json
    // actually counts the thing. It counted papers and datasets and not the catalogue —
    // so the one endpoint measured reporting "0 databases" against 150 was also the one
    // whose real figure a truncated reader could not reach. Found by an agent, not by us.
    const manifest = built.find((f) => f.name === 'index.json')!.body as any;
    expect(manifest.counts.software + manifest.counts.databases).toBe(body('catalog-index.json').count);
    expect(manifest.counts.catalogTotal).toBe(body('catalog-index.json').count);
    expect(manifest.counts.papersAllSections).toBe(body('papers-index.json').count);
  });

  it('states its own row count BEFORE the rows, so a truncation is detectable', () => {
    // The point of the count is to survive the truncation it exists to reveal. A count
    // emitted after the array would be lost in exactly the case it is needed.
    for (const [file, key] of [['papers-index.json', 'references'], ['catalog-index.json', 'entries']] as const) {
      expect(body(file).count).toBe(body(file)[key].length);
      const text = serializeApiFile(file, body(file));
      expect(
        text.indexOf('"count"'),
        `${file}: count must precede the rows or a truncated read cannot use it`,
      ).toBeLessThan(text.indexOf(`"${key}"`));
      expect(body(file).truncationNote).toMatch(/count/);
    }
  });

  it('names the trap in the payload, where an agent will actually meet it', () => {
    const note = body('papers-index.json').matrixNote as string;
    expect(note).toMatch(/matrix/i);
    // It must say what to do instead, not merely that a limit exists.
    expect(note).toMatch(/topics\.json|search this index/i);
  });

  it('is materially smaller than the endpoint it indexes, which is the whole point', () => {
    // Ratios rather than byte ceilings: the corpus grows, and a fixed ceiling would either
    // fail on growth or stop meaning anything. What must hold is that the index stays a
    // small fraction of the file it lets an agent avoid fetching.
    expect(bytes('papers-index.json')).toBeLessThan(bytes('papers.json') / 4);
    expect(bytes('catalog-index.json')).toBeLessThan(bytes('catalog.json') / 6);
  });

  it('states the size each large file is served at, and no other size', () => {
    const uses = (body('index.json').endpoints as { path: string; use: string }[]);
    const stated = (path: string) =>
      [...uses.find((e) => e.path === path)!.use.matchAll(/(\d+) KB/g)].map((m) => Number(m[1]));
    const kb = (name: string) => Math.round(bytes(name) / 10_000) * 10;
    expect(stated('papers.json')).toEqual([kb('papers.json')]);
    expect(stated('papers-index.json')).toEqual([kb('papers-index.json'), kb('papers.json')]);
    expect(stated('catalog.json')).toEqual([kb('catalog.json')]);
    expect(stated('catalog-index.json')).toEqual([kb('catalog-index.json'), kb('catalog.json')]);
    const sized = ['papers.json', 'papers-index.json', 'catalog.json', 'catalog-index.json'];
    for (const e of uses) if (!sized.includes(e.path)) expect(e.use, e.path).not.toMatch(/\d ?KB/);
  });

  it('says more than half of catalog.json is its summaries, which is why the index drops them', () => {
    const use = (body('index.json').endpoints as any[]).find((e) => e.path === 'catalog.json').use;
    expect(use).toContain('more than half of it the same summary prose');
    const { software, databases } = body('catalog.json');
    const prose = [...software, ...databases]
      .flatMap((e: any) => [e.summary, e.summaryHtml])
      .reduce((n: number, t: string | null) => n + Buffer.byteLength(JSON.stringify(t ?? '')), 0);
    expect(prose / bytes('catalog.json')).toBeGreaterThan(0.5);
  });

  it('omits the fields that made the parent large, rather than trimming a little', () => {
    const row = body('papers-index.json').references[0] as object;
    for (const heavy of ['raw', 'authors', 'authorsText', 'topics', 'summary', 'summaryHtml']) {
      expect(Object.keys(row), `${heavy} is back in the index row`).not.toContain(heavy);
    }
  });

  it('covers software and databases in one list, each labelled by kind', () => {
    const rows = body('catalog-index.json').entries as { kind: string }[];
    const cat = catalog as unknown as { software: unknown[]; databases: unknown[] };
    expect(rows).toHaveLength(cat.software.length + cat.databases.length);
    expect(rows.filter((r) => r.kind === 'software')).toHaveLength(cat.software.length);
    expect(rows.filter((r) => r.kind === 'database')).toHaveLength(cat.databases.length);
  });

  it('serialises one row per line, so a committed artifact stays diff-reviewable', () => {
    const text = serializeApiFile('papers-index.json', body('papers-index.json'));
    expect(JSON.parse(text).references).toHaveLength(papers.references.length);

    // One line per reference, each opening with its id: that is what makes a change to one
    // paper show up as one changed line rather than as a rewritten file.
    const rowLines = text.split('\n').filter((l) => l.trimStart().startsWith('{"id":'));
    expect(rowLines).toHaveLength(papers.references.length);
  });

  it('emits a $ in row data literally, rather than as a replacement directive', () => {
    // `String.prototype.replace` given a STRING replacement expands `$$`, `$&`, "$`" and
    // `$'` inside that replacement (ECMA-262 GetSubstitution). The replacement here is the
    // stringified corpus rows, so a dollar sign in any title, tool name or URL would be
    // interpreted. The pattern is a plain string with no capture groups, which is exactly
    // why the mechanism reads as inert and the two-arg form looked safe. It was caught
    // while still latent — no corpus row has ever carried one — so this guards an entry
    // nobody has authored yet rather than repairing something that shipped.
    //
    // The oracle has to be the SOURCE STRING, not the shape of the output. `$$` yields
    // valid JSON that parses, validates against the published schema, and regenerates
    // byte-identically under the CI sync guard, so every check the repo already had would
    // pass on a corrupted title. Only comparing back to what was authored catches it.
    const roundTrip = (titles: string[]) => {
      const rows = titles.map((title, i) => ({ id: i + 1, title }));
      const text = serializeApiFile('papers-index.json', { count: rows.length, references: rows });
      const parsed = JSON.parse(text) as { references: { title: string }[] };
      return parsed.references.map((r) => r.title);
    };

    // `$$` gets its own assertion, serialised alone, because it is the only one of the four
    // that stays VALID JSON when mishandled. Bundled with the others it would never be
    // reached: `$&` throws in JSON.parse first, so a fix that addressed only the noisy
    // sequences would turn a combined test green while the silent corruption survived.
    expect(roundTrip(['Cost $$ per litre'])).toEqual(['Cost $$ per litre']);

    const noisy = ['A $& B', "Media $' design", 'Before $` after'];
    expect(roundTrip(noisy)).toEqual(noisy);
  });

  it('degrades instead of throwing ahead of the validator', () => {
    // These builders run before assertValid. Throwing here would replace "catalog.json
    // failed its schema", which names the file and the key, with a bare TypeError that
    // names neither — which is exactly what the first version of this code did.
    expect(() => buildCatalogIndex({ software: 'not an array' }, DATE)).not.toThrow();
    expect(() => buildPapersIndex({ references: null } as never, DATE)).not.toThrow();
  });

  it('flags in the index exactly the papers that carry a post-publication notice (tucca-cellag/caail-planning#656)', () => {
    const rows = (buildPapersIndex(papers, DATE) as { references: { id: number; hasNotice: boolean }[] }).references;
    const noticed = papers.references.filter((r) => r.notices.length > 0).map((r) => r.id);
    expect(noticed.length).toBeGreaterThan(0);
    expect(rows.filter((r) => r.hasNotice).map((r) => r.id)).toEqual(noticed);
  });
});

describe('network.json, the Citation Network page in the API (tucca-cellag/caail-planning#882)', () => {
  // Built with both caches, as generate-data builds the page's graph.json, so the test covers
  // the citation edges and the different-people exclusions rather than the no-cache fallback.
  const graph = fixtureGraph;
  const files = buildAgentApi({ graph, papers, catalog, datasets, inventory, topics, taxonomy, reports, corpusDate: DATE });
  const body = files.find((f) => f.name === 'network.json')!.body as any;
  const manifest = files.find((f) => f.name === 'index.json')!.body as any;

  it('serves the edges and per-mode stats of the graph it is given, unchanged', () => {
    expect(graph.citationEdges.length).toBeGreaterThan(0);
    expect(body.sharedAuthorEdges).toEqual(graph.edges);
    expect(body.citationEdges).toEqual(graph.citationEdges);
    expect(body.sharedAuthor).toEqual(graph.metadata.sharedAuthor);
    expect(body.citation).toEqual(graph.metadata.citation);
    expect(body.nodeCount).toBe(papers.references.length);
  });

  it('puts the counts and notes before the edges, so a truncated read keeps them', () => {
    const keys = Object.keys(body);
    for (const k of ['sharedAuthor', 'citation', 'edgesNote', 'limitsNote', 'truncationNote']) {
      expect(keys.indexOf(k), k).toBeLessThan(keys.indexOf('sharedAuthorEdges'));
    }
    const text = serializeApiFile('network.json', body);
    expect(text.indexOf('"edgesNote"')).toBeLessThan(text.indexOf('"sharedAuthorEdges"'));
  });

  it('names only reference ids that papers-index.json serves', () => {
    const ids = new Set(papers.references.map((r) => r.id));
    for (const e of [...body.sharedAuthorEdges, ...body.citationEdges]) {
      expect(ids.has(e.source) && ids.has(e.target), `${e.source}-${e.target}`).toBe(true);
    }
  });

  it('counts both edge sets in index.json, the file least likely to be cut', () => {
    expect(manifest.counts.networkSharedAuthorEdges).toBe(graph.edges.length);
    expect(manifest.counts.networkCitationEdges).toBe(graph.citationEdges.length);
    expect(body.nodeCount).toBe(manifest.counts.papersAllSections);
  });

  it('serialises one edge per line and parses back to the same body', () => {
    const text = serializeApiFile('network.json', body);
    expect(JSON.parse(text)).toEqual(body);
    const edgeLines = text.split('\n').filter((l) => /^ {4}\{"source":/.test(l));
    expect(edgeLines.length).toBe(graph.edges.length + graph.citationEdges.length);
  });

  it('serialises an empty edge set as an empty array', () => {
    const empty = buildNetwork({ ...graph, edges: [], citationEdges: [] }, DATE) as any;
    const text = serializeApiFile('network.json', empty);
    expect(text).toContain('"sharedAuthorEdges": [],');
    expect(text).toContain('"citationEdges": []\n');
    const parsed = JSON.parse(text);
    expect(parsed.sharedAuthorEdges).toEqual([]);
    expect(parsed.citationEdges).toEqual([]);
  });

  it('refuses a build with no graph, rather than serving a network the page does not draw', () => {
    const noGraph = { papers, catalog, datasets, inventory, topics, taxonomy, reports, corpusDate: DATE } as any;
    expect(() => buildAgentApi(noGraph)).toThrow(/needs `graph`/);
  });
});

describe('the hub filters and momentum figures, documented in index.json (tucca-cellag/caail-planning#882)', () => {
  const manifest = buildAgentApi({ graph: fixtureGraph, papers, catalog, datasets, inventory, topics, taxonomy, reports, corpusDate: DATE })
    .find((f) => f.name === 'index.json')!.body as any;
  const use = (path: string) => manifest.endpoints.find((e: any) => e.path === path).use as string;

  it('states the Licenses hub filter with every tier licenses.ts classifies into', () => {
    expect(use('catalog-index.json')).toContain(LICENSES_HUB_NOTE);
    expect(LICENSES_HUB_NOTE).toContain(`${SITE_URL}licenses/`);
    expect(CITATIONS_HUB_NOTE).toContain(`${SITE_URL}citations/`);
    for (const t of LICENSE_TIERS) expect(LICENSES_HUB_NOTE).toContain(t);
    // papers.json's note spells out how a license maps to a tier, which no endpoint serves.
    expect(use('papers.json')).toContain(PAPER_LICENSE_NOTE);
    expect(PAPER_LICENSE_NOTE).toContain('cc-by is permissive, cc-by-sa copyleft, one with nc or nd restricted');
    for (const [license, tier] of [
      ['cc-by', 'permissive'], ['cc-by-sa', 'copyleft'], ['cc-by-nc', 'restricted'],
      ['cc-by-nd', 'restricted'], ['cc-by-nc-sa', 'restricted'], [null, 'unknown'], ['other-oa', 'unknown'],
    ] as const) {
      expect(licenseTier(license), String(license)).toBe(tier);
    }
    // Every license a paper is served has a rule: named in the note, or carrying nc or nd.
    const served = new Set(papers.references.map((r) => r.license).filter((l) => l !== null));
    expect(served.size).toBeGreaterThan(3);
    for (const l of served) {
      const covered = new RegExp(`(^|[ (])${escapeRegExp(l)}([ ,).]|$)`).test(PAPER_LICENSE_NOTE) || /(^|-)n[cd](-|$)/.test(l);
      expect(covered, `papers.json's note gives no rule for ${l}`).toBe(true);
    }
  });

  it('names both hubs in datasets.json\'s own note, for its curated entries', () => {
    expect(use('datasets.json')).toContain(DATASETS_HUBS_NOTE);
  });

  it('states the Citations hub bands as citation-bands.ts defines them', () => {
    expect(use('papers.json')).toContain(CITATIONS_HUB_NOTE);
    for (const b of CITATION_BANDS) expect(CITATIONS_HUB_NOTE).toContain(BAND_META[b].label);
  });

  it('backticks only fields the files it names serve, so a renamed key cannot linger', () => {
    const keys = (...schemas: { shape: object }[]) => new Set(schemas.flatMap((s) => Object.keys(s.shape)));
    const catalogAndEntries = keys(CatalogEntrySchema, DatasetEntrySchema, ApiCatalogIndexRowSchema);
    // Each field, with the files it is named against: a name served by some other file fails.
    const cases: [string, Set<string>][] = [
      ['tier', catalogAndEntries],
      ['license', keys(ReferenceSchema)],
      ['isOa', keys(ReferenceSchema)],
      ['citedByOpenAlex', keys(ReferenceSchema)],
      ['citationCount', keys(CatalogEntrySchema, DatasetEntrySchema)],
      ['citationSources', keys(CatalogEntrySchema, DatasetEntrySchema)],
    ];
    const ticked = (text: string): string[] => [...text.matchAll(/`([A-Za-z]+)`/g)].map((m) => m[1]!);
    const named = new Set([...ticked(LICENSES_HUB_NOTE), ...ticked(PAPER_LICENSE_NOTE), ...ticked(CITATIONS_HUB_NOTE), ...ticked(DATASETS_HUBS_NOTE)]);
    expect([...named].sort()).toEqual(cases.map(([f]) => f).sort());
    for (const [field, served] of cases) expect(served, field).toContain(field);
    expect(keys(ReferenceSchema).has('tier'), 'a paper is served its license, not a tier').toBe(false);
    // The datasets note names its entries alone, so the catalog schemas cannot stand in for it.
    for (const f of ticked(DATASETS_HUBS_NOTE)) expect(keys(DatasetEntrySchema), f).toContain(f);
  });

  it('names the fields both hubs read, on items that carry them', () => {
    expect(CITATIONS_HUB_NOTE).toContain('`citedByOpenAlex`');
    expect(CITATIONS_HUB_NOTE).toContain('`citationCount`');
    expect(papers.references.some((r) => typeof r.citedByOpenAlex === 'number')).toBe(true);
    expect((catalog.databases as any[]).some((e) => typeof e.citationCount === 'number')).toBe(true);
    expect((catalog.software as any[]).every((e) => 'tier' in e)).toBe(true);
  });

  it('points at GitHub for the momentum figures, from the paths and rule the page uses', () => {
    const use = REPOSITORY_ACTIVITY.use;
    expect(manifest.repositoryActivity).toEqual(REPOSITORY_ACTIVITY);
    expect(REPOSITORY_ACTIVITY.url).toMatch(/^https:\/\/api\.github\.com\/repos\/[^/]+\/[^/]+\/commits$/);
    expect(use).toContain(`\`path=${MOMENTUM_PATHS.papers}\``);
    expect(use).toContain(`\`path=${MOMENTUM_PATHS.datasets}\``);
    expect(use).toContain(`across ${CONTENT_PATHS.join(', ')}, `);
    expect(use).toContain(`a lead verb of ${ADDITION_VERBS.join(', ')}.`);
    const scopes = (kind: string) => Object.keys(SCOPE_TO_KIND).filter((s) => SCOPE_TO_KIND[s] === kind).join(' or ');
    expect(use).toContain(`a first scope of ${scopes('Paper')} for a paper`);
    expect(use).toContain(`${scopes('Dataset')} for a dataset`);
    // The 30-day count and the ordering both read the committer date, as git log does.
    expect(use).toContain(`whose \`commit.committer.date\` falls in the last ${MOMENTUM_WINDOW_DAYS} days`);
    expect(use).toContain('leaving out merge commits');
    expect(use).toContain('`commit.author.date` of the newest such commit by `commit.committer.date`');
    // The exact rule is named by a link to the function, which must exist where it points.
    const link = `${REPO_BLOB_BASE}/site/scripts/parser/recent.ts`;
    expect(use).toContain(link);
    const source = readFileSync(join(REPO_ROOT, link.slice(REPO_BLOB_BASE.length + 1)), 'utf-8');
    expect(source).toContain('export function parseSubject(');
    expect(use).toContain("(git's `%s`: the first paragraph of `commit.message`, on one line)");
  });

  it('links the shared-author join rule where it lives', () => {
    const link = `${REPO_BLOB_BASE}/site/scripts/parser/authors.ts`;
    expect(NETWORK_LIMITS_NOTE).toContain(link);
    const source = readFileSync(join(REPO_ROOT, link.slice(REPO_BLOB_BASE.length + 1)), 'utf-8');
    expect(source).toContain('export function authorKeys(');
  });
});
