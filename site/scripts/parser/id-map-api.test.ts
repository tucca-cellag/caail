/**
 * id-map-api.test.ts: the id map served as `site/public/api/id-map.json`.
 *
 *   A. The body: every entry, with the fields the schema holds, in `v1Id` order, under `items`;
 *      an empty map as an empty list; the corpus date every API file carries.
 *   B. Wiring: buildAgentApi emits it, index.json lists it, openapi.json describes and
 *      validates it, and the build reads the checkout's map when none is passed.
 *   C. Refusal: a map with any problem fails the build naming it, before anything is written.
 *   D. Wording: the served text names only keys the file serves, claims nothing about how
 *      much the map covers, and has no em dash. It, the query skill's row and llms.txt's gloss
 *      each say an id missing from the map is not evidence, and the last two claim no coverage
 *      either.
 *
 * Every id map here is built in a temp directory, with made-up ids and reason text.
 */

import { afterAll, describe, expect, it } from 'vitest';
import Ajv2020 from 'ajv/dist/2020.js';
import addFormats from 'ajv-formats';
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { buildAgentApi, serializeApiFile } from './agent-api.js';
import { generateData } from './generate-data.js';
import { buildIdMapApi, ID_MAP_API_FILE, ID_MAP_DESCRIPTION, ID_MAP_ITEMS_NOTE, ID_MAP_USE } from './id-map-api.js';
import { API_ENDPOINTS, assertValid, buildOpenApiDocument, PATH_PREFIX } from './openapi.js';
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
import { guideEndpoints } from '../../src/lib/agent-api-guide.ts';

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

/** The served entry schema's variants, one per shape `kind` selects (one, untied, before it was a union). */
const ITEM_VARIANTS: ReadonlyArray<{ shape: Record<string, unknown> }> =
  'options' in ApiIdMapItemSchema ? (ApiIdMapItemSchema.options as never) : [ApiIdMapItemSchema as never];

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
    const sample = (kind: string) => ({ ...RAW.retiredTool, kind, successor: kind === 'retired' ? null : 'sw:fixture-new' });
    for (const k of ID_MAP_KINDS) expect(ApiIdMapItemSchema.safeParse(sample(k)).success, k).toBe(true);
    expect(ApiIdMapItemSchema.safeParse(sample('archived')).success).toBe(false);
    expect(ITEM_VARIANTS.length, 'one variant for retired, one for the moved kinds').toBe(2);
  });
});

// ---------------------------------------------------------------------------
// A2. The entry's shape, as the id map's own schema holds it
// ---------------------------------------------------------------------------

describe('the served entry shape', () => {
  const base = { v1Id: 'sw:fixture-gone', doi: null, url: null, title: 'Fixture', reason: 'Made-up reason.', date: '2026-01-15' };
  const bodyOf = (item: object) => ({ corpusDate: DATE, itemsNote: ID_MAP_ITEMS_NOTE, items: [item] });

  const BAD: Array<[string, object]> = [
    ['a renamed entry with a null successor', { kind: 'renamed', ...base, successor: null }],
    ['a duplicate entry with a null successor', { kind: 'duplicate', ...base, successor: null }],
    ['a retired entry with a successor', { kind: 'retired', ...base, successor: 'sw:fixture-new' }],
    ['a retired entry with crossType', { kind: 'retired', ...base, successor: null, crossType: true }],
    ['a v1Id that is not an id v1 served', { kind: 'retired', ...base, v1Id: 'topic:fixture', successor: null }],
    ['a successor that is not an item id', { kind: 'renamed', ...base, successor: 'fixture-new' }],
    ['a topic successor', { kind: 'renamed', ...base, successor: 'topic:fixture' }],
    ['a DOI written as a link', { kind: 'retired', ...base, doi: 'https://doi.org/10.1000/fixture', successor: null }],
    ['a DOI with a capital', { kind: 'retired', ...base, doi: '10.1000/Fixture', successor: null }],
    ['a url that is not a URL', { kind: 'retired', ...base, url: 'fixture', successor: null }],
    ['a url that is not http(s)', { kind: 'retired', ...base, url: 'ftp://example.org/fixture', successor: null }],
    ['a title over two lines', { kind: 'retired', ...base, title: 'Fixture\ntool', successor: null }],
    ['an empty title', { kind: 'retired', ...base, title: '', successor: null }],
    ['a reason over two lines', { kind: 'retired', ...base, reason: 'Made-up\nreason.', successor: null }],
    ['a reason with a space at its end', { kind: 'retired', ...base, reason: 'Made-up reason. ', successor: null }],
  ];

  it.each(BAD)('refuses %s, in the zod schema and in the published one', (_name, item) => {
    expect(ApiIdMapItemSchema.safeParse(item).success).toBe(false);
    expect(() => assertValid(ID_MAP_API_FILE, bodyOf(item))).toThrow(/id-map\.json does not match its published schema/);
  });

  const V1_IDS = ['sw:fixture-a', 'db:fixture-a-b', 'ds:fixture-a', 'report:fixture-a', 'paper:9', 'paper:09', 'paper:0',
    'topic:fixture-a', 'SW:fixture-a', 'sw:Fixture', 'sw:fixture--a', 'sw:', 'fixture-a'];
  const SUCCESSORS = ['sw:fixture-b', 'db:fixture-b', 'ds:fixture-b', 'paper:3', 'report:fixture-b', 'ds:', 'topic:fixture-b', 'fixture-b', 'SW:fixture-b'];
  const DOIS = [null, '10.1000/fixture', '10.1000.1/fixture', 'https://doi.org/10.1000/fixture', '10.1000/Fixture', 'fixture'];

  it('serves, and the published schema accepts, every entry the id map accepts', () => {
    let accepted = 0;
    for (const kind of ID_MAP_KINDS) for (const v1Id of V1_IDS) for (const successor of SUCCESSORS) for (const doi of DOIS) {
      const raw = kind === 'retired' ? { kind, ...base, v1Id, doi } : { kind, ...base, v1Id, doi, successor };
      const parsed = IdMapEntrySchema.safeParse(raw);
      if (!parsed.success) continue;
      accepted += 1;
      const served = buildIdMapApi([parsed.data], DATE);
      const item = served.items[0]!;
      expect(ApiIdMapItemSchema.safeParse(item).success, JSON.stringify(item)).toBe(true);
      expect(() => assertValid(ID_MAP_API_FILE, served), JSON.stringify(item)).not.toThrow();
    }
    expect(accepted, 'the corpus reaches entries the id map accepts').toBeGreaterThan(50);
  });

  it('refuses a v1Id or a successor exactly where the id map refuses it', () => {
    for (const v1Id of V1_IDS) {
      const raw = { kind: 'retired', ...base, v1Id };
      expect(ApiIdMapItemSchema.safeParse({ ...raw, successor: null }).success, v1Id).toBe(IdMapEntrySchema.safeParse(raw).success);
    }
    for (const successor of SUCCESSORS) {
      const raw = { kind: 'renamed', ...base, successor };
      expect(ApiIdMapItemSchema.safeParse(raw).success, successor).toBe(IdMapEntrySchema.safeParse(raw).success);
    }
    // Both directions reached, so agreement is not agreement over all-accept or all-refuse.
    expect(V1_IDS.filter((v) => IdMapEntrySchema.safeParse({ kind: 'retired', ...base, v1Id: v }).success).length).toBeGreaterThan(0);
    expect(V1_IDS.filter((v) => !IdMapEntrySchema.safeParse({ kind: 'retired', ...base, v1Id: v }).success).length).toBeGreaterThan(0);
  });

  /** Values for one field at a time, each tried in every kind. */
  const URLS = [null, 'https://example.org/fixture', 'http://example.org', 'HTTPS://example.org/fixture', 'https://example.org/a b',
    'https://example.org/?q=a|b', 'https://example.org/f\u00fcr', 'ftp://example.org/fixture', 'mailto:fixture@example.org', 'fixture',
    'http://localhost', ''];
  const FIELD_DOIS = [...DOIS, '10.1000/FIXTURE', '10.1000/fixture-\u00c9'];
  const LINES = ['Fixture', 'Fixture tool, made up.', '', ' ', ' Fixture', 'Fixture ', 'Fixture\ntool', 'Fixture\r\ntool',
    'Fixture\u2028tool', '\tFixture'];
  const FIELD_VALUES: Array<[keyof typeof base, readonly unknown[]]> = [
    ['url', URLS], ['doi', FIELD_DOIS], ['title', LINES], ['reason', LINES],
  ];
  /** Each entry the corpus builds, as the id map holds it and as id-map.json serves it. */
  const fieldCases = FIELD_VALUES.flatMap(([field, values]) => ID_MAP_KINDS.flatMap((kind) => values.map((value) => {
    const raw = { kind, ...base, [field]: value, ...(kind === 'retired' ? {} : { successor: 'sw:fixture-new' }) };
    return { field, value, raw, served: { ...raw, successor: kind === 'retired' ? null : 'sw:fixture-new' } };
  })));

  it("refuses each field's value in the zod schema exactly where the id map refuses it", () => {
    for (const c of fieldCases) {
      const label = `${c.raw.kind} ${c.field} ${JSON.stringify(c.value)}`;
      expect(ApiIdMapItemSchema.safeParse(c.served).success, label).toBe(IdMapEntrySchema.safeParse(c.raw).success);
    }
    // Both directions reached for every field.
    for (const [field] of FIELD_VALUES) {
      const own = fieldCases.filter((c) => c.field === field);
      expect(own.some((c) => IdMapEntrySchema.safeParse(c.raw).success), field).toBe(true);
      expect(own.some((c) => !IdMapEntrySchema.safeParse(c.raw).success), field).toBe(true);
    }
  });

  it('publishes a schema that accepts every value the id map accepts, and refuses the rest but for what its comment names', () => {
    const doc = buildOpenApiDocument(DATE, 1) as { components: Record<string, unknown> };
    const ajv = new Ajv2020({ strict: false, allErrors: true });
    addFormats(ajv);
    ajv.addSchema({ $id: 'caail', components: doc.components });
    const published = ajv.compile({ $ref: 'caail#/components/schemas/IdMapItem' });
    /** What the published schema leaves out, as the comment on ApiIdMapItemSchema says. */
    const leftOut = (field: string, value: unknown): boolean =>
      (field === 'url' && typeof value === 'string') ||
      (field === 'doi' && typeof value === 'string' && /[^\x00-\x7f]/.test(value) && value !== value.toLowerCase());
    for (const c of fieldCases) {
      const label = `${c.raw.kind} ${c.field} ${JSON.stringify(c.value)}`;
      const source = IdMapEntrySchema.safeParse(c.raw).success;
      expect(published(c.served), label).toBe(source || leftOut(c.field, c.value));
    }
    // What is left out is reached, so the exception is not an exception over nothing.
    expect(fieldCases.some((c) => leftOut(c.field, c.value) && !IdMapEntrySchema.safeParse(c.raw).success)).toBe(true);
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

/** The committed lines outside the parser that send an agent to the id map. */
const REPO_ROOT = fileURLToPath(new URL('../../../', import.meta.url));
/** The query skill's row on the id map: every line of plugin/skills/caail/SKILL.md naming it. */
const SKILL_ROWS = readFileSync(join(REPO_ROOT, 'plugin', 'skills', 'caail', 'SKILL.md'), 'utf-8')
  .split('\n').filter((l) => l.includes(ID_MAP_API_FILE));
/** llms.txt's gloss on the id map: the parenthesis after its name in the endpoint list. */
const LLMS_GLOSSES = [...readFileSync(join(REPO_ROOT, 'site', 'public', 'llms.txt'), 'utf-8')
  .matchAll(/`id-map\.json` \(([^)]*)\)/g)].map((m) => m[1]!);

describe('what the id map tells a reader', () => {
  const texts = { itemsNote: ID_MAP_ITEMS_NOTE, use: ID_MAP_USE, description: ID_MAP_DESCRIPTION };
  /** The texts that tell an agent to look an id up here, each of which must say what a miss means. */
  const lookups = { use: ID_MAP_USE, skillRow: SKILL_ROWS.join('\n'), llmsGloss: LLMS_GLOSSES.join('\n') };

  it('finds the one line on the id map in the query skill, and the one gloss in llms.txt', () => {
    expect(SKILL_ROWS).toHaveLength(1);
    expect(LLMS_GLOSSES).toHaveLength(1);
  });

  // A map lists only what was recorded in it, so an id it lacks may still have left or moved.
  it.each(Object.entries(lookups))('%s says an id missing from the map is no evidence about it', (_name, text) => {
    expect(text).toMatch(/an id missing from the map is not evidence about what became of it/);
  });

  it.each(Object.entries(texts))('%s is written', (_name, text) => {
    expect(text.length).toBeGreaterThan(40);
  });

  it.each(Object.entries(texts))('%s backticks only keys the file serves, and the kinds', (_name, text) => {
    const served = new Set<string>([
      ...Object.keys(ApiIdMapSchema?.shape ?? {}), ...ITEM_VARIANTS.flatMap((v) => Object.keys(v.shape)), ...ID_MAP_KINDS,
    ]);
    const ticked = [...text.matchAll(/`([A-Za-z0-9]+)`/g)].map((m) => m[1]!);
    expect(ticked.length).toBeGreaterThan(0);
    for (const t of ticked) expect(served, t).toContain(t);
  });

  /** Words that would say how much of v1 the map covers. */
  const COVERAGE = /\b(every|all|complete|completely|full|exhaustive|whole)\b/i;
  const EM_DASH = '\u2014';

  /** The id map's summary and 200 response description, as openapi.json publishes them. */
  const op = (buildOpenApiDocument(DATE, 1) as {
    paths: Record<string, { get: { summary: string; responses: { '200': { description: string } } } }>;
  }).paths[`${PATH_PREFIX}${ID_MAP_API_FILE}`]!.get;
  const MISS = /an id missing from the map is not evidence about what became of it/;
  // A text can read as the whole list without a word above, so each also says what a miss means;
  // a summary, too short for that, says the ids are the ones recorded.
  const qualified: Array<[string, string, RegExp]> = [
    ...Object.entries({ ...texts, ...lookups, response: op.responses['200'].description })
      .map(([name, text]): [string, string, RegExp] => [name, text, MISS]),
    ['summary', op.summary, /\brecorded as\b/],
  ];

  it.each(qualified)('%s claims nothing about how much the map covers', (_name, text, qualifier) => {
    expect(COVERAGE.test('it lists every v1 id'), 'the guard catches a claim').toBe(true);
    expect(text.length).toBeGreaterThan(40);
    expect(text).not.toMatch(COVERAGE);
    expect(text).toMatch(qualifier);
  });

  // The /agent-api/ page shows only the use line's first sentence until a reader unfolds the
  // rest, so that sentence alone must not read as the whole list.
  it('the use line\'s first sentence, which the /agent-api/ page shows, says the ids are the recorded ones', () => {
    const [shown] = guideEndpoints([{ path: ID_MAP_API_FILE, use: ID_MAP_USE }]);
    expect(shown!.summary.length).toBeLessThan(ID_MAP_USE.length);
    expect(shown!.summary).toMatch(/\brecorded as\b/);
  });

  it.each(Object.entries(texts))('%s has no em dash', (_name, text) => {
    expect(`a${EM_DASH}b`.includes(EM_DASH), 'the guard catches one').toBe(true);
    expect(text.length).toBeGreaterThan(40);
    expect(text).not.toContain(EM_DASH);
  });
});
