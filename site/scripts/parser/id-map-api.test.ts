/**
 * id-map-api.test.ts: the id map served as `site/public/api/id-map.json`.
 *
 *   A. The body: every entry, with the fields the schema holds, in `v1Id` order, under `items`;
 *      an empty map as an empty list; the corpus date every API file carries.
 *   B. Wiring: buildAgentApi emits it, index.json lists it, openapi.json describes and
 *      validates it, and the build reads the checkout's map when none is passed.
 *   C. Refusal: a map with any problem fails the build naming it, before anything is written.
 *   D. Wording: the served text names only keys the file serves, claims nothing about how
 *      much the map covers, and has no em dash.
 *
 * Every id map here is built in a temp directory, with made-up ids and reason text.
 */

import { afterAll, describe, expect, it } from 'vitest';
import { existsSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { buildAgentApi, serializeApiFile } from './agent-api.js';
import { generateData } from './generate-data.js';
import { buildIdMapApi, ID_MAP_API_FILE, ID_MAP_DESCRIPTION, ID_MAP_ITEMS_NOTE, ID_MAP_USE } from './id-map-api.js';
import { API_ENDPOINTS, assertValid, PATH_PREFIX } from './openapi.js';
import { ApiIdMapItemSchema, ApiIdMapSchema } from './types.js';
import { ID_MAP_KINDS, IdMapEntrySchema, readIdMap, type IdMapEntry } from '../db/id-map.js';
import { buildPapersModel } from './papers.js';
import { buildCatalogModel } from './catalog.js';
import { buildDatasetsModel } from './datasets-entries.js';
import { buildDatasetInventory } from './dataset-inventory.js';
import { buildTopicsModel } from './topics.js';
import { buildTaxonomyModel } from './taxonomy.js';
import { buildApiTaxonomy } from './search-terms.js';
import { buildReportsModel } from './reports.js';
import { buildGraphModel } from './graph.js';

const TMP = mkdtempSync(join(tmpdir(), 'caail-id-map-api-'));
afterAll(() => rmSync(TMP, { recursive: true, force: true }));

const DATE = '2026-01-01';

/** Made-up entries of every kind, as readIdMap returns them. */
const RAW = {
  retiredTool: {
    kind: 'retired', v1Id: 'sw:fixture-gone', doi: null, url: 'https://example.org/fixture-gone',
    title: 'Fixture tool that leaves', reason: 'Made-up reason: out of scope.', date: '2026-01-15',
  },
  renamed: {
    kind: 'renamed', v1Id: 'ds:fixture-old-name', doi: '10.0000/fixture-1', url: null,
    title: 'Fixture dataset', reason: 'Made-up reason: renamed.', date: '2026-01-15', successor: 'ds:fixture-new-name',
  },
  crossType: {
    kind: 'renamed', v1Id: 'db:fixture-moved', doi: null, url: 'https://example.org/fixture-moved',
    title: 'Fixture resource', reason: 'Made-up reason: a tool, not a database.', date: '2026-01-16',
    successor: 'sw:fixture-moved', crossType: true,
  },
  duplicate: {
    kind: 'duplicate', v1Id: 'db:fixture-twin', doi: null, url: null,
    title: 'Fixture database twin', reason: 'Made-up reason: listed twice.', date: '2026-01-16', successor: 'db:fixture-held',
  },
  // paper:10 and paper:9 sort by character code, so 10 comes first.
  paper9: {
    kind: 'retired', v1Id: 'paper:9', doi: '10.0000/fixture-9', url: null,
    title: 'Fixture paper nine', reason: 'Made-up reason: out of scope.', date: '2026-01-17',
  },
  paper10: {
    kind: 'retired', v1Id: 'paper:10', doi: '10.0000/fixture-10', url: null,
    title: 'Fixture paper ten', reason: 'Made-up reason: out of scope.', date: '2026-01-17',
  },
} as const;

const entry = (raw: object): IdMapEntry => IdMapEntrySchema.parse(raw);
/** In file order, which is not v1Id order. */
const ENTRIES: IdMapEntry[] = [RAW.retiredTool, RAW.renamed, RAW.paper9, RAW.crossType, RAW.duplicate, RAW.paper10].map(entry);

/** The keys every served entry carries, in the order it carries them, crossType aside. */
const SERVED_KEYS = ['kind', 'v1Id', 'doi', 'url', 'title', 'reason', 'date', 'successor'];

let files = 0;
/** Write `content` as an id map in a fresh temp file and return its path. */
function mapFile(content: unknown): string {
  const path = join(TMP, `id-map-${files++}.json`);
  writeFileSync(path, typeof content === 'string' ? content : JSON.stringify(content));
  return path;
}

// ---------------------------------------------------------------------------
// A. The body
// ---------------------------------------------------------------------------

describe('the served id map', () => {
  const body = buildIdMapApi(ENTRIES, DATE) as { corpusDate: string; itemsNote: string; items: Record<string, unknown>[] };

  it('carries the corpus date, the note, then the item entries under `items`', () => {
    expect(Object.keys(body)).toEqual(['corpusDate', 'itemsNote', 'items']);
    expect(body.corpusDate).toBe(DATE);
    expect(body.itemsNote).toBe(ID_MAP_ITEMS_NOTE);
  });

  it('serves every entry, sorted by v1Id in character-code order', () => {
    expect(body.items.map((i) => i.v1Id)).toEqual([
      'db:fixture-moved', 'db:fixture-twin', 'ds:fixture-old-name', 'paper:10', 'paper:9', 'sw:fixture-gone',
    ]);
  });

  it('serves each entry with every field the schema holds, successor null when retired, crossType only where set', () => {
    const byId = new Map(body.items.map((i) => [i.v1Id, i]));
    expect(byId.get('sw:fixture-gone')).toEqual({ ...RAW.retiredTool, successor: null });
    expect(byId.get('ds:fixture-old-name')).toEqual(RAW.renamed);
    expect(byId.get('db:fixture-moved')).toEqual(RAW.crossType);
    expect(byId.get('db:fixture-twin')).toEqual(RAW.duplicate);
    for (const item of body.items) {
      const keys = Object.keys(item);
      expect(keys, String(item.v1Id)).toEqual(item.v1Id === 'db:fixture-moved' ? [...SERVED_KEYS, 'crossType'] : SERVED_KEYS);
    }
  });

  it('serves the same body whatever order the file lists the entries in', () => {
    expect(body.items?.length).toBe(ENTRIES.length);
    expect(buildIdMapApi([...ENTRIES].reverse(), DATE)).toEqual(body);
  });

  it('serves an empty map as an empty list', () => {
    expect(buildIdMapApi([], DATE)).toEqual({ corpusDate: DATE, itemsNote: ID_MAP_ITEMS_NOTE, items: [] });
  });

  it('allows exactly the kinds the id map has', () => {
    expect(ApiIdMapItemSchema?.shape.kind.options).toEqual([...ID_MAP_KINDS]);
  });
});

// ---------------------------------------------------------------------------
// B. Wiring
// ---------------------------------------------------------------------------

const papers = buildPapersModel();
const inputs = {
  graph: buildGraphModel(papers),
  papers,
  catalog: buildCatalogModel(),
  datasets: buildDatasetsModel(),
  inventory: buildDatasetInventory(),
  topics: buildTopicsModel(),
  taxonomy: buildApiTaxonomy(buildTaxonomyModel()),
  reports: buildReportsModel(),
  corpusDate: DATE,
};

describe('the id map among the agent API files', () => {
  const built = buildAgentApi({ ...inputs, idMap: ENTRIES } as Parameters<typeof buildAgentApi>[0]);
  const file = (name: string) => built.find((f) => f.name === name);

  it(`is emitted as ${ID_MAP_API_FILE}, with the body buildIdMapApi gives`, () => {
    expect(file(ID_MAP_API_FILE), `buildAgentApi emitted no ${ID_MAP_API_FILE}`).toBeDefined();
    expect(file(ID_MAP_API_FILE)!.body).toEqual(buildIdMapApi(ENTRIES, DATE));
  });

  it('is listed in index.json with its use line', () => {
    const endpoints = (file('index.json')!.body as { endpoints: { path: string; use: string }[] }).endpoints;
    expect(endpoints.find((e) => e.path === ID_MAP_API_FILE)?.use).toBe(ID_MAP_USE);
  });

  it('is described in openapi.json, by its own schema', () => {
    const spec = API_ENDPOINTS.find((e) => e.file === ID_MAP_API_FILE);
    expect(spec, `API_ENDPOINTS has no ${ID_MAP_API_FILE}`).toBeDefined();
    expect(spec!.schema).toBe(ApiIdMapSchema);
    expect(spec!.description).toBe(ID_MAP_DESCRIPTION);
    const doc = file('openapi.json')!.body as { paths: Record<string, { get: { description: string } }> };
    expect(doc.paths[`${PATH_PREFIX}${ID_MAP_API_FILE}`]?.get.description).toBe(ID_MAP_DESCRIPTION);
  });

  it('is validated against that schema, and refuses an entry it does not describe', () => {
    const body = file(ID_MAP_API_FILE)!.body as { items: Record<string, unknown>[] };
    expect(() => assertValid(ID_MAP_API_FILE, body)).not.toThrow();
    const nested = { ...body, items: body.items.map((i, n) => (n === 0 ? { ...i, sneaky: true } : i)) };
    expect(() => assertValid(ID_MAP_API_FILE, nested)).toThrow(/id-map\.json does not match its published schema/);
    const kind = { ...body, items: body.items.map((i, n) => (n === 0 ? { ...i, kind: 'archived' } : i)) };
    expect(() => assertValid(ID_MAP_API_FILE, kind)).toThrow(/id-map\.json/);
  });

  it('serialises and parses back to the same body', () => {
    const f = file(ID_MAP_API_FILE)!;
    expect(JSON.parse(serializeApiFile(f.name, f.body))).toEqual(f.body);
  });

  it("reads the checkout's id map when none is passed", () => {
    const dflt = buildAgentApi(inputs).find((f) => f.name === ID_MAP_API_FILE);
    expect(dflt?.body).toEqual(buildIdMapApi(readIdMap(), DATE));
  });
});

// ---------------------------------------------------------------------------
// C. Refusal
// ---------------------------------------------------------------------------

describe('a map with any problem', () => {
  it.each([
    ['one bad entry beside a good one', { entries: [RAW.retiredTool, { ...RAW.renamed, kind: 'archived' }] }, /entries\[1\] \(ds:fixture-old-name\)/],
    ['not JSON', '{ "entries": [ ', /not JSON/],
    ['no entries list', '[]', /must be an object holding one key, "entries"/],
  ])('fails the build when it holds %s, naming it, before anything is written', (_name, content, named) => {
    const path = mapFile(content);
    const out = join(TMP, `out-${files}`);
    const api = join(TMP, `api-${files}`);
    expect(() => generateData(DATE, out, api, 1, path)).toThrow(/cannot be used/);
    expect(() => generateData(DATE, out, api, 1, path)).toThrow(named);
    expect(existsSync(out), 'site data was written').toBe(false);
    expect(existsSync(api), 'the agent API was written').toBe(false);
    expect(readdirSync(TMP).filter((n) => n.startsWith('out-') || n.startsWith('api-'))).toEqual([]);
  });
});

// ---------------------------------------------------------------------------
// D. Wording
// ---------------------------------------------------------------------------

describe('what the id map tells a reader', () => {
  const texts = { itemsNote: ID_MAP_ITEMS_NOTE, use: ID_MAP_USE, description: ID_MAP_DESCRIPTION };

  it.each(Object.entries(texts))('%s is written', (_name, text) => {
    expect(text.length).toBeGreaterThan(40);
  });

  it.each(Object.entries(texts))('%s backticks only keys the file serves, and the kinds', (_name, text) => {
    const served = new Set<string>([
      ...Object.keys(ApiIdMapSchema?.shape ?? {}), ...Object.keys(ApiIdMapItemSchema?.shape ?? {}), ...ID_MAP_KINDS,
    ]);
    const ticked = [...text.matchAll(/`([A-Za-z0-9]+)`/g)].map((m) => m[1]!);
    expect(ticked.length).toBeGreaterThan(0);
    for (const t of ticked) expect(served, t).toContain(t);
  });

  /** Words that would say how much of v1 the map covers. */
  const COVERAGE = /\b(every|all|complete|completely|full|exhaustive|whole)\b/i;
  const EM_DASH = '\u2014';

  it.each(Object.entries(texts))('%s claims nothing about how much the map covers', (_name, text) => {
    expect(COVERAGE.test('it lists every v1 id'), 'the guard catches a claim').toBe(true);
    expect(text.length).toBeGreaterThan(40);
    expect(text).not.toMatch(COVERAGE);
  });

  it.each(Object.entries(texts))('%s has no em dash', (_name, text) => {
    expect(`a${EM_DASH}b`.includes(EM_DASH), 'the guard catches one').toBe(true);
    expect(text.length).toBeGreaterThan(40);
    expect(text).not.toContain(EM_DASH);
  });
});
