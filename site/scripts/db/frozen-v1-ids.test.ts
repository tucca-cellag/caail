/**
 * frozen-v1-ids.test.ts: db:check refuses an item id the frozen v1 API serves that resolves
 * neither as a live item nor as a v1Id in the id map.
 *
 *   A. Families: the id families read, and the subject families left to a later slice, are named.
 *   B. Today: today's committed API, frozen, reads whole, and with today's registry and no id map
 *      every id it serves resolves.
 *   C. Forms: a made-up id in any one field is named in its item-id form, and passes once the
 *      map lists it.
 *   D. Registry: with items of each form missing, each is named; the map listing them passes.
 *   E. Shape: a file, key, value or entry of a shape the reader does not know fails the rule, and
 *      so does a file or directory that is there but cannot be read, without throwing.
 *   F. Absent: no v1/ is nothing to check.
 *   G. Wiring: db:check runs it, so db:remove refuses an item the frozen copy serves until the
 *      map lists it.
 *
 * The frozen copy in every fixture is built from today's committed site/public/api/*.json, which
 * the real copy will be made from, in a temp directory; no real v1/ is read or written. Ids and
 * reason text added to it are made up.
 */

import { afterAll, describe, expect, it } from 'vitest';
import {
  chmodSync, cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import {
  fieldName, FROZEN_V1_IDS_LABEL, frozenV1DirOf, readFrozenV1ItemIds, unresolvedV1Ids, V1_CHECKED_FAMILIES,
  V1_FILES_WITHOUT_ITEM_IDS, V1_ID_FIELDS, V1_UNCHECKED_FAMILIES,
} from './frozen-v1-ids.js';
import { checkFrozenV1Ids, runChecks, type CheckResult } from './check.js';
import { importNdjson, NDJSON_DIR, openDb, RefusalError, REPO_ROOT, type Db } from './lib.js';
import { ITEM_PREFIX, itemTypeOf, type ItemType } from './item-ids.js';
import { idMapPathOf, type IdMapEntry } from './id-map.js';
import { stampPathFor } from './corpus-stamp.js';
import { dbRemove } from './remove-item.js';
import { removeItem } from './mutate.js';
import { FROZEN_API_DIR, FROZEN_MANIFEST } from '../parser/frozen-api.js';
import { buildIdMapApi, ID_MAP_API_FILE, type ApiIdMapItem } from '../parser/id-map-api.js';
import { ApiIdMapItemSchema } from '../parser/types.js';

const TMP = mkdtempSync(join(tmpdir(), 'caail-frozen-v1-ids-'));
afterAll(() => rmSync(TMP, { recursive: true, force: true }));

const API_DIR = join(REPO_ROOT, 'site', 'public', 'api');

/**
 * Today's committed agent API, which the frozen copy will be made from: every top-level file,
 * id-map.json included, since nothing fixes whether the tag is cut before or after it is served.
 */
const TODAY: Readonly<Record<string, string>> = Object.fromEntries(
  readdirSync(API_DIR)
    .filter((n) => n.endsWith('.json'))
    .sort()
    .map((n) => [n, readFileSync(join(API_DIR, n), 'utf-8')]),
);
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const today = (name: string): any => JSON.parse(TODAY[name]!);

/** A stand-in manifest: the reader skips FROZEN.json, and parse is what checks it. */
const MANIFEST = JSON.stringify({ tag: 'fixture-tag-not-a-real-tag', removeOn: '2000-01-01' });

let roots = 0;
/**
 * A root (fresh unless given) whose `site/public/api/v1/` holds `files` and a FROZEN.json, and
 * whose `site/db/id-map.json` holds `idMap` when it is given.
 */
function rootWith(
  files: Readonly<Record<string, string>> = TODAY,
  idMap?: unknown,
  root: string = join(TMP, `root-${roots++}`),
): string {
  const v1 = frozenV1DirOf(root);
  mkdirSync(v1, { recursive: true });
  writeFileSync(join(v1, FROZEN_MANIFEST), MANIFEST);
  for (const [name, text] of Object.entries(files)) writeFileSync(join(v1, name), text);
  if (idMap !== undefined) {
    mkdirSync(join(root, 'site', 'db'), { recursive: true });
    writeFileSync(idMapPathOf(root), JSON.stringify(idMap));
  }
  return root;
}

/** Today's files with `name` replaced by `mutate` applied to a parsed copy of it. */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
function todayWith(name: string, mutate: (json: any) => void): Record<string, string> {
  const json = today(name);
  mutate(json);
  return { ...TODAY, [name]: JSON.stringify(json) };
}

/** An in-memory DB whose registry holds exactly `ids` (foreign keys off: no detail rows needed). */
function dbWith(ids: Iterable<string>): Db {
  const db = openDb();
  db.exec('PRAGMA foreign_keys = OFF');
  const ins = db.prepare('INSERT INTO items(id,type,slug) VALUES(?,?,?)');
  for (const id of ids) ins.run(id, itemTypeOf(id)!, id.slice(id.indexOf(':') + 1));
  return db;
}

/** Every id the committed registry holds. */
const LIVE: readonly string[] = (importNdjson().prepare('SELECT id FROM items').all() as { id: string }[]).map((r) => r.id);

/** A schema-valid retired entry for `v1Id`, made up. */
const retired = (v1Id: string) => ({
  kind: 'retired', v1Id, doi: null, url: null, title: 'Fixture item', reason: 'Made-up reason: a test fixture.', date: '2026-01-15',
});

/**
 * `entry`, as site/db/id-map.json holds it, as id-map.json serves it. Built by today's builder
 * rather than typed here, since v1's shape is today's shape until the tag is cut: a key added to
 * the served entry before then fails the reader's tests now, not db:remove at launch. After the
 * freeze, v1's shape is the frozen copy's, and these are to be pinned to it rather than built.
 */
const served = (entry: object): ApiIdMapItem => buildIdMapApi([entry as IdMapEntry], '2026-01-15').items[0]!;

/** A retired entry as id-map.json serves it, made up: `successor` is there, and null. */
const servedRetired = (v1Id: string) => served(retired(v1Id));

/** A renamed entry as id-map.json serves it, made up. */
const servedRenamed = (v1Id: string, successor: unknown) => served({ ...retired(v1Id), kind: 'renamed', successor });

/** Today's files with the served id map listing `items` (today's may list none, as a map can when a tag is cut). */
const withServedMap = (items: unknown[]) => todayWith(ID_MAP_API_FILE, (j) => { j.items = items; });

/** A live id of each type, for a served entry that must resolve. */
const liveOf = (t: ItemType) => LIVE.find((x) => itemTypeOf(x) === t)!;

/** The one result the rule gives. */
function result(db: Db, root: string): CheckResult {
  const results = checkFrozenV1Ids(db, root);
  expect(results.map((r) => r.label)).toEqual([FROZEN_V1_IDS_LABEL]);
  return results[0]!;
}

// ---------------------------------------------------------------------------
// A. Families
// ---------------------------------------------------------------------------

describe('the id families the rule reads, and the ones it leaves', () => {
  it('reads the item ids of papers, software, databases, datasets and field reports', () => {
    expect(V1_CHECKED_FAMILIES).toEqual(['paper', 'software', 'database', 'dataset', 'report']);
  });

  it('leaves the subject ids to a later slice, and says so', () => {
    expect(V1_UNCHECKED_FAMILIES).toEqual(['topic slug', 'area key', 'alias', 'method label']);
  });

  it('reads every item type but the topic, whose ids are subject ids', () => {
    const types = Object.keys(ITEM_PREFIX) as ItemType[];
    expect(types.filter((t) => !V1_CHECKED_FAMILIES.includes(t))).toEqual(['topic']);
  });

  it('names as read exactly the families its fields read', () => {
    // A field that takes an id of any family read (the id map's) reads them all by construction,
    // so the families are held to the fields that each read their own.
    const own = V1_ID_FIELDS.filter((f) => f.form.as !== 'anyId');
    expect(own.length).toBeGreaterThan(0);
    expect(new Set(own.flatMap((f) => f.families))).toEqual(new Set(V1_CHECKED_FAMILIES));
    for (const f of V1_ID_FIELDS.filter((x) => x.form.as === 'anyId')) expect(f.families, fieldName(f)).toEqual(V1_CHECKED_FAMILIES);
  });

  it('names each family it reads in its label, by prefix', () => {
    expect(V1_CHECKED_FAMILIES.length).toBeGreaterThan(0);
    for (const f of V1_CHECKED_FAMILIES) expect(FROZEN_V1_IDS_LABEL, f).toContain(`${ITEM_PREFIX[f]}:`);
  });
});

// ---------------------------------------------------------------------------
// B. Today's API as the frozen copy
// ---------------------------------------------------------------------------

describe("today's committed API, frozen", () => {
  const root = rootWith();
  const read = readFrozenV1ItemIds(frozenV1DirOf(root));

  it('reads whole by the v1 shape, with no problem', () => {
    expect(read.status).toBe('read');
    expect(read.problems).toEqual([]);
  });

  it('reads at least one id from each field it declares, and knows every file the copy holds', () => {
    // Today's id map may list nothing, so its fields are read from a copy whose map lists an entry.
    const full = readFrozenV1ItemIds(frozenV1DirOf(rootWith(withServedMap([
      servedRetired('sw:fixture-gone'), servedRenamed('ds:fixture-old', 'ds:fixture-new'),
    ]))));
    expect(full.problems).toEqual([]);
    const seen = new Set([...full.ids.values()].flat());
    for (const f of V1_ID_FIELDS) expect(seen, fieldName(f)).toContain(fieldName(f));
    const known = new Set([...V1_ID_FIELDS.map((f) => f.file), ...V1_FILES_WITHOUT_ITEM_IDS]);
    expect(Object.keys(TODAY).filter((n) => !known.has(n))).toEqual([]);
  });

  it("reads an id map entry of each kind as today's builder serves it, crossType included, with no problem", () => {
    const items = [
      servedRetired('sw:fixture-gone'),
      servedRenamed('ds:fixture-old', 'ds:fixture-new'),
      served({ ...retired('db:fixture-second'), kind: 'duplicate', successor: 'db:fixture-held' }),
      served({ ...retired('ds:fixture-moved'), kind: 'renamed', successor: 'sw:fixture-moved', crossType: true }),
    ];
    // Each is an entry the served schema accepts, and one carries crossType, which only a move
    // between types does.
    for (const e of items) expect(ApiIdMapItemSchema.safeParse(e).success, JSON.stringify(e)).toBe(true);
    expect(items.filter((e) => 'crossType' in e)).toHaveLength(1);
    expect(readFrozenV1ItemIds(frozenV1DirOf(rootWith(withServedMap(items)))).problems).toEqual([]);
  });

  it('holds every file today serves, the id map included', () => {
    expect(Object.keys(TODAY)).toContain(ID_MAP_API_FILE);
    expect(readdirSync(frozenV1DirOf(root)).filter((n) => n !== FROZEN_MANIFEST).sort()).toEqual(Object.keys(TODAY));
  });

  it('passes with the committed registry and no id map: nothing v1 serves has left yet', () => {
    // Read for real: thousands of ids, so a pass here is not a pass over nothing.
    expect(read.ids.size).toBeGreaterThan(500);
    const r = result(importNdjson(), root);
    expect(r.detail).toBe('');
    expect(r.ok).toBe(true);
  });

  it('passes as well from a tag cut before the id map was served, which holds no id-map.json', () => {
    const before = rootWith(Object.fromEntries(Object.entries(TODAY).filter(([n]) => n !== ID_MAP_API_FILE)));
    expect(readFrozenV1ItemIds(frozenV1DirOf(before)).problems).toEqual([]);
    const r = result(importNdjson(), before);
    expect(r.detail).toBe('');
    expect(r.ok).toBe(true);
  });
});

// ---------------------------------------------------------------------------
// C. Each form, on its own
// ---------------------------------------------------------------------------

const N = 999999;
const S = 'fixture-not-an-item';
const id = (t: ItemType) => `${ITEM_PREFIX[t]}:${S}`;
const PAPER = `${ITEM_PREFIX.paper}:${N}`;
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const firstIndexEntry = (j: any) => j.index[Object.keys(j.index)[0]!];

// eslint-disable-next-line @typescript-eslint/no-explicit-any
const CASES: Array<{ name: string; field: string; mutate: (j: any) => void; id: string }> = [
  { name: 'a paper number', field: 'papers.json references[].id', mutate: (j) => { j.references[0].id = N; }, id: PAPER },
  { name: 'a paper number', field: 'papers.json cells[].refIds[]', mutate: (j) => { j.cells[0].refIds.push(N); }, id: PAPER },
  { name: 'a paper number', field: 'papers-index.json references[].id', mutate: (j) => { j.references[0].id = N; }, id: PAPER },
  { name: 'a paper number', field: 'matrix.json cells[].refIds[]', mutate: (j) => { j.cells[0].refIds.push(N); }, id: PAPER },
  { name: 'a paper number', field: 'network.json sharedAuthorEdges[].source', mutate: (j) => { j.sharedAuthorEdges[0].source = N; }, id: PAPER },
  { name: 'a paper number', field: 'network.json sharedAuthorEdges[].target', mutate: (j) => { j.sharedAuthorEdges[0].target = N; }, id: PAPER },
  { name: 'a paper number', field: 'network.json citationEdges[].source', mutate: (j) => { j.citationEdges[0].source = N; }, id: PAPER },
  { name: 'a paper number', field: 'network.json citationEdges[].target', mutate: (j) => { j.citationEdges[0].target = N; }, id: PAPER },
  { name: 'an itemId', field: 'catalog.json software[].itemId', mutate: (j) => { j.software[0].itemId = id('software'); }, id: id('software') },
  { name: 'a slug', field: 'catalog.json software[].slug', mutate: (j) => { j.software[0].slug = S; }, id: id('software') },
  { name: 'an itemId', field: 'catalog.json databases[].itemId', mutate: (j) => { j.databases[0].itemId = id('database'); }, id: id('database') },
  { name: 'a slug', field: 'catalog.json databases[].slug', mutate: (j) => { j.databases[0].slug = S; }, id: id('database') },
  {
    name: 'a slug of kind software', field: 'catalog-index.json entries[]',
    mutate: (j) => { j.entries.find((e: { kind: string }) => e.kind === 'software').slug = S; }, id: id('software'),
  },
  {
    name: 'a slug of kind database', field: 'catalog-index.json entries[]',
    mutate: (j) => { j.entries.find((e: { kind: string }) => e.kind === 'database').slug = S; }, id: id('database'),
  },
  { name: 'a ds: id', field: 'datasets.json entries[].id', mutate: (j) => { j.entries[0].id = id('dataset'); }, id: id('dataset') },
  { name: 'a ds: id', field: 'datasets.json inventory[].id', mutate: (j) => { j.inventory[0].id = id('dataset'); }, id: id('dataset') },
  {
    name: 'a ds: id', field: 'datasets.json inventory[].subseries[].id',
    mutate: (j) => { j.inventory[0].subseries.push({ accession: 'GSE0', id: id('dataset') }); }, id: id('dataset'),
  },
  { name: 'a report: id', field: 'reports.json reports[].id', mutate: (j) => { j.reports[0].id = id('report'); }, id: id('report') },
  { name: 'a report: id', field: 'reports.json reports[].supersededBy', mutate: (j) => { j.reports[0].supersededBy = id('report'); }, id: id('report') },
  { name: 'a report: id', field: 'reports.json reports[].seriesEditions[]', mutate: (j) => { j.reports[0].seriesEditions.push(id('report')); }, id: id('report') },
  { name: 'a paper number', field: 'topics.json index{}.papers[]', mutate: (j) => { firstIndexEntry(j).papers.push(N); }, id: PAPER },
  { name: 'a slug', field: 'topics.json index{}.software[]', mutate: (j) => { firstIndexEntry(j).software.push(S); }, id: id('software') },
  { name: 'a slug', field: 'topics.json index{}.databases[]', mutate: (j) => { firstIndexEntry(j).databases.push(S); }, id: id('database') },
  { name: 'a ds: id', field: 'topics.json index{}.datasets[]', mutate: (j) => { firstIndexEntry(j).datasets.push(id('dataset')); }, id: id('dataset') },
  { name: 'a report: id', field: 'topics.json index{}.reports[]', mutate: (j) => { firstIndexEntry(j).reports.push(id('report')); }, id: id('report') },
  { name: 'an sw: id', field: 'id-map.json items[].v1Id', mutate: (j) => { j.items.push(servedRetired(id('software'))); }, id: id('software') },
  { name: 'a paper id', field: 'id-map.json items[].v1Id', mutate: (j) => { j.items.push(servedRetired(PAPER)); }, id: PAPER },
  {
    // The v1Id is a live one, so the successor is the only id that does not resolve.
    name: 'a ds: id', field: 'id-map.json items[].successor',
    mutate: (j) => { j.items.push(servedRenamed(liveOf('dataset'), id('dataset'))); }, id: id('dataset'),
  },
];

describe('each form v1 serves an id in, on its own', () => {
  it('has a case for every field the reader declares, and no other', () => {
    expect(V1_ID_FIELDS.length).toBeGreaterThan(0);
    expect(new Set(CASES.map((c) => c.field))).toEqual(new Set(V1_ID_FIELDS.map((f) => `${f.file} ${f.path}`)));
  });

  it.each(CASES.map((c) => [`${c.name} in ${c.field}`, c] as const))('%s: named in its item-id form, then passes once the map lists it', (_n, c) => {
    expect(LIVE, `${c.id} is live in the corpus`).not.toContain(c.id);
    const files = todayWith(c.field.split(' ')[0]!, c.mutate);

    const read = readFrozenV1ItemIds(frozenV1DirOf(rootWith(files)));
    expect(read.problems).toEqual([]);
    expect(unresolvedV1Ids(read, new Set(LIVE), new Set())).toEqual([{ id: c.id, where: [c.field] }]);

    const bad = result(dbWith(LIVE), rootWith(files));
    expect(bad.ok).toBe(false);
    expect(bad.detail).toContain(c.id);
    expect(bad.detail).toContain(c.field);

    expect(result(dbWith(LIVE), rootWith(files, { entries: [retired(c.id)] })).ok).toBe(true);
  });
});

// ---------------------------------------------------------------------------
// D. A registry missing items of each form
// ---------------------------------------------------------------------------

describe('a registry missing items v1 served', () => {
  const catalogIndex = today('catalog-index.json').entries as { slug: string; kind: string }[];
  const datasets = today('datasets.json');
  const reports = today('reports.json').reports as { id: string; supersededBy: string | null }[];
  const subseriesMember = (datasets.inventory as { subseries: { id: string | null }[] }[])
    .flatMap((r) => r.subseries).find((m) => m.id !== null)!.id!;

  /** One id per form, each worked out here from the files rather than by the reader. */
  const MISSING = [
    `${ITEM_PREFIX.paper}:${today('papers-index.json').references.at(-1).id}`,
    today('catalog.json').software[0].itemId as string,
    `${ITEM_PREFIX.database}:${catalogIndex.find((e) => e.kind === 'database')!.slug}`,
    datasets.entries[0].id as string,
    datasets.inventory[0].id as string,
    subseriesMember,
    reports.find((r) => r.supersededBy !== null)!.supersededBy!,
    reports[0]!.id,
  ];
  const live = LIVE.filter((x) => !MISSING.includes(x));

  it('picks ids that are live today, of every family read', () => {
    for (const m of MISSING) expect(LIVE, m).toContain(m);
    expect(new Set(MISSING.map((m) => itemTypeOf(m)))).toEqual(new Set(V1_CHECKED_FAMILIES));
  });

  it('fails with no id map, naming each missing id in its item-id form', () => {
    const r = result(dbWith(live), rootWith());
    expect(r.ok).toBe(false);
    for (const m of MISSING) expect(r.detail, m).toContain(m);
  });

  it('passes once the id map lists each of them', () => {
    expect(result(dbWith(live), rootWith()).ok, 'the same copy and registry with no map').toBe(false);
    const map = { entries: [...new Set(MISSING)].map(retired) };
    expect(result(dbWith(live), rootWith(TODAY, map)).ok).toBe(true);
  });

  it('still fails, naming the rest, when the map lists only some', () => {
    const [first, ...rest] = [...new Set(MISSING)];
    const r = result(dbWith(live), rootWith(TODAY, { entries: [retired(first!)] }));
    expect(r.ok).toBe(false);
    expect(r.detail).not.toContain(`${first} (`);
    for (const m of rest) expect(r.detail, m).toContain(m);
  });

  it('passes with every item live', () => {
    expect(result(dbWith(live), rootWith()).ok, 'the same copy with the items missing').toBe(false);
    expect(result(dbWith(LIVE), rootWith()).ok).toBe(true);
  });

  /** A root whose id map lists every missing id, written with a trailing comma, so it is not JSON. */
  const rootWithBrokenMap = (): string => {
    const root = rootWith(TODAY, { entries: [...new Set(MISSING)].map(retired) });
    const text = readFileSync(idMapPathOf(root), 'utf-8');
    expect(text.endsWith(']}'), 'the map ends its list where the comma goes').toBe(true);
    writeFileSync(idMapPathOf(root), `${text.slice(0, -2)},]}`);
    return root;
  };

  it('says once that an id map it cannot read cannot be read, rather than naming each id it may list', () => {
    const r = result(dbWith(live), rootWithBrokenMap());
    expect(r.ok).toBe(false);
    expect(r.detail).toMatch(/site\/db\/id-map\.json cannot be read .*not JSON/);
    expect(r.detail).not.toMatch(/resolve neither/);
    for (const m of MISSING) expect(r.detail, m).not.toContain(m);
  });

  it('names the first 10 unresolved ids and counts the rest, as the id map rules do', () => {
    const tools = (today('catalog.json').software as { itemId: string }[]).map((e) => e.itemId).filter((x) => LIVE.includes(x));
    const gone = tools.slice(0, 25);
    expect(gone).toHaveLength(25);
    const r = result(dbWith(LIVE.filter((x) => !gone.includes(x))), rootWith());
    expect(r.ok).toBe(false);
    const sorted = [...gone].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
    const named = sorted.filter((x) => r.detail.includes(`${x} (`));
    expect(named, 'the ids named').toEqual(sorted.slice(0, 10));
    expect(r.detail).toMatch(/^25 id\(s\) resolve neither/);
    expect(r.detail).toContain(', and 15 more. Record each there');
  });

  it('passes with an id map it cannot read when every id v1 served is live, since none needs the map', () => {
    expect(result(dbWith(live), rootWithBrokenMap()).ok, 'the same map with items missing').toBe(false);
    expect(result(dbWith(LIVE), rootWithBrokenMap()).ok).toBe(true);
  });
});

// ---------------------------------------------------------------------------
// E. A shape the reader does not know
// ---------------------------------------------------------------------------

describe('a frozen copy of a shape the reader does not know fails the rule, naming where', () => {
  const without = (name: string) => Object.fromEntries(Object.entries(TODAY).filter(([n]) => n !== name));
  const cases: Array<[string, () => string, RegExp]> = [
    ['a file it reads is missing', () => rootWith(without('papers.json')), /papers\.json: missing/],
    ['a file is not JSON', () => rootWith({ ...TODAY, 'matrix.json': '{ "cells": [' }), /matrix\.json: not JSON/],
    ['a key is renamed', () => rootWith(todayWith('papers.json', (j) => { j.refs = j.references; delete j.references; })), /papers\.json: references is missing/],
    ['an id is a string where v1 served a number', () => rootWith(todayWith('papers-index.json', (j) => { j.references[0].id = '1'; })), /papers-index\.json: references\[0\]\.id is "1", not a paper number/],
    ['a list is an object', () => rootWith(todayWith('network.json', (j) => { j.sharedAuthorEdges = {}; })), /network\.json: sharedAuthorEdges is not a list/],
    ['an entry is not an object', () => rootWith(todayWith('reports.json', (j) => { j.reports.push('report:x'); })), /reports\.json: reports\[\d+\] is not an object/],
    ['a field yields no ids where v1 always served some', () => rootWith(todayWith('matrix.json', (j) => { for (const c of j.cells) c.refIds = []; })), /matrix\.json cells\[\]\.refIds\[\]: holds no id/],
    ['an id of another type', () => rootWith(todayWith('datasets.json', (j) => { j.entries[0].id = 'sw:fixture-x'; })), /datasets\.json: entries\[0\]\.id is "sw:fixture-x", not a ds: id/],
    ['a slug that is an id', () => rootWith(todayWith('catalog.json', (j) => { j.software[0].slug = 'sw:fixture-x'; })), /catalog\.json: software\[0\]\.slug is "sw:fixture-x", not a slug/],
    ['a catalog-index kind it does not know', () => rootWith(todayWith('catalog-index.json', (j) => { j.entries[0].kind = 'dataset'; })), /catalog-index\.json: entries\[0\]\.kind is "dataset", not one of "software", "database"/],
    ['a topic index entry with a list it does not know', () => rootWith(todayWith('topics.json', (j) => { firstIndexEntry(j).talks = []; })), /topics\.json: index\[".+"\] holds the key "talks"/],
    ['a topic index entry missing a list', () => rootWith(todayWith('topics.json', (j) => { delete firstIndexEntry(j).reports; })), /topics\.json: index\[".+"\]\.reports is missing/],
    ['a file it does not know', () => rootWith({ ...TODAY, 'extra.json': '{}' }), /api\/v1\/extra\.json: a file the v1 reader does not know/],
    ['a directory it does not know', () => { const r = rootWith(); mkdirSync(join(frozenV1DirOf(r), 'nested')); return r; }, /api\/v1\/nested: a directory the v1 reader does not know/],
    ['v1 is a file, not a directory', () => { const r = join(TMP, `root-${roots++}`); mkdirSync(join(r, 'site', 'public', 'api'), { recursive: true }); writeFileSync(frozenV1DirOf(r), '{}'); return r; }, /api\/v1 is not a directory/],
    ['the id map has no items list', () => rootWith(todayWith(ID_MAP_API_FILE, (j) => { delete j.items; })), /id-map\.json: items is missing/],
    ['the id map items are an object', () => rootWith(todayWith(ID_MAP_API_FILE, (j) => { j.items = {}; })), /id-map\.json: items is not a list/],
    ['an id map entry is not an object', () => rootWith(withServedMap(['sw:fixture-x'])), /id-map\.json: items\[0\] is not an object/],
    ['an id map v1Id of no family read', () => rootWith(withServedMap([servedRetired('topic:fixture-x')])), /id-map\.json: items\[0\]\.v1Id is "topic:fixture-x", not an item id/],
    ['an id map successor that is not a string', () => rootWith(withServedMap([servedRenamed(liveOf('software'), 42)])), /id-map\.json: items\[0\]\.successor is 42, not an item id/],
    ['an id map entry without its successor', () => rootWith(withServedMap([retired(liveOf('software'))])), /id-map\.json: items\[0\]\.successor is missing/],
    ['an id map entry with a key it does not know', () => rootWith(withServedMap([{ ...servedRetired(liveOf('software')), successors: [] }])), /id-map\.json: items\[0\] holds the key "successors"/],
    ['an id map with a key beside items it does not know', () => rootWith(todayWith(ID_MAP_API_FILE, (j) => { j.subjects = []; })), /id-map\.json: the file holds the key "subjects"/],
  ];

  it.each(cases)('%s', (_name, makeRoot, named) => {
    const root = makeRoot();
    const read = readFrozenV1ItemIds(frozenV1DirOf(root));
    expect(read.status).toBe('read');
    expect(read.problems.join('\n')).toMatch(named);
    // With every item live, so nothing but the shape can fail it.
    const r = result(dbWith(LIVE), root);
    expect(r.ok).toBe(false);
    expect(r.detail).toMatch(named);
  });

  it('a directory named as a file it reads, once, as that: not as a name it does not know, nor as missing', () => {
    const root = rootWith(without('matrix.json'));
    mkdirSync(join(frozenV1DirOf(root), 'matrix.json'));
    expect(readFrozenV1ItemIds(frozenV1DirOf(root)).problems).toEqual([
      `api/${FROZEN_API_DIR}/matrix.json: a directory, where the v1 reader reads a file`,
    ]);
    const r = result(dbWith(LIVE), root);
    expect(r.ok).toBe(false);
    expect(r.detail).toContain('matrix.json: a directory, where the v1 reader reads a file');
  });

  it('names the first 10 problems and counts the rest, as it does unresolved ids', () => {
    const extra = Array.from({ length: 25 }, (_, i) => `extra-${String(i).padStart(2, '0')}.json`);
    const root = rootWith({ ...TODAY, ...Object.fromEntries(extra.map((n) => [n, '{}'])) });
    expect(readFrozenV1ItemIds(frozenV1DirOf(root)).problems).toHaveLength(25);
    const r = result(dbWith(LIVE), root);
    expect(r.ok).toBe(false);
    expect(extra.filter((n) => r.detail.includes(`/${n}:`)), 'the problems named').toEqual(extra.slice(0, 10));
    expect(r.detail).toMatch(/^25 problem\(s\) reading it/);
    expect(r.detail).toMatch(/, and 15 more$/);
  });
});

describe('a frozen copy that is there but cannot be read fails the rule, naming where, and throws nothing', () => {
  // Root reads a mode-000 file or directory anyway, so these prove nothing run as root.
  const asRoot = process.getuid?.() === 0;

  /** `fn`'s result with `path` at mode 000 meanwhile, its mode put back whether or not `fn` throws. */
  function unreadable<T>(path: string, fn: () => T): T {
    const mode = statSync(path).mode & 0o7777;
    chmodSync(path, 0o000);
    try {
      return fn();
    } finally {
      chmodSync(path, mode);
    }
  }

  it.skipIf(asRoot)('reports a file it cannot read as unreadable, not as one that is not JSON', () => {
    const root = rootWith();
    const [read, r] = unreadable(join(frozenV1DirOf(root), 'matrix.json'), () =>
      [readFrozenV1ItemIds(frozenV1DirOf(root)), result(dbWith(LIVE), root)] as const);
    expect(read.problems).toEqual([expect.stringMatching(/^matrix\.json: cannot read \(EACCES/)]);
    expect(r.ok).toBe(false);
    expect(r.detail).toMatch(/matrix\.json: cannot read/);
  });

  it.skipIf(asRoot)('reports a v1/ it cannot list as one problem naming it, rather than throwing', () => {
    const root = rootWith();
    const [read, r] = unreadable(frozenV1DirOf(root), () =>
      [readFrozenV1ItemIds(frozenV1DirOf(root)), result(dbWith(LIVE), root)] as const);
    expect(read.status).toBe('read');
    expect(read.problems).toEqual([expect.stringMatching(/^api\/v1: cannot read \(EACCES: .*scandir/)]);
    expect(r.ok).toBe(false);
    expect(r.detail).toMatch(/api\/v1: cannot read/);
  });

  it.skipIf(asRoot)('reports a v1/ it cannot look at as one problem naming it, rather than throwing', () => {
    const root = rootWith();
    const [read, r] = unreadable(join(root, 'site', 'public', 'api'), () =>
      [readFrozenV1ItemIds(frozenV1DirOf(root)), result(dbWith(LIVE), root)] as const);
    expect(read.status).toBe('read');
    expect(read.problems).toEqual([expect.stringMatching(/^api\/v1: cannot read \(EACCES: .*lstat/)]);
    expect(r.ok).toBe(false);
    expect(r.detail).toMatch(/api\/v1: cannot read/);
  });
});

// ---------------------------------------------------------------------------
// F. No copy
// ---------------------------------------------------------------------------

describe('no frozen copy', () => {
  it('passes with nothing to check, as verifyFrozenApi treats an absent v1/', () => {
    const root = join(TMP, `root-${roots++}`);
    mkdirSync(root);
    expect(readFrozenV1ItemIds(frozenV1DirOf(root))).toEqual({ status: 'absent', ids: new Map(), problems: [] });
    expect(result(dbWith([]), root).ok).toBe(true);
    // A root that holds a copy is not read as absent, and with an empty registry it fails.
    const held = rootWith();
    expect(readFrozenV1ItemIds(frozenV1DirOf(held)).status).toBe('read');
    expect(result(dbWith([]), held).ok).toBe(false);
  });

  it('reads the copy where the frozen API lives under a root', () => {
    expect(frozenV1DirOf('/fixture-root')).toBe(join('/fixture-root', 'site', 'public', 'api', FROZEN_API_DIR));
  });
});

// ---------------------------------------------------------------------------
// G. Wiring: db:check, and the db:remove that runs it
// ---------------------------------------------------------------------------

/**
 * A repo-shaped fixture: a copy of the committed NDJSON, and a root holding the canonical
 * Markdown the checks read, today's API frozen under site/public/api/v1/, and `idMap`, when given.
 */
function repoFixture(idMap?: unknown): { ndjsonDir: string; root: string } {
  // Each in a directory of its own, since the corpus stamp is written beside the NDJSON.
  const base = mkdtempSync(join(TMP, 'repo-'));
  const root = rootWith(TODAY, idMap, join(base, 'root'));
  const ndjsonDir = join(base, 'ndjson');
  cpSync(NDJSON_DIR, ndjsonDir, { recursive: true });
  for (const f of readdirSync(REPO_ROOT)) if (f.endsWith('.md')) cpSync(join(REPO_ROOT, f), join(root, f));
  for (const d of ['Datasets', 'ResearchAreas']) cpSync(join(REPO_ROOT, d), join(root, d), { recursive: true });
  return { ndjsonDir, root };
}

describe('db:check runs the rule', () => {
  // A tool no curator override names, so removing it trips no other guard (an override keyed by
  // a removed entry's URL is refused by db:check in its own right).
  const overridden = new Set(['dois-manual.json', 'licenses-manual.json', 'dois-related.json'].flatMap((f) =>
    Object.keys((JSON.parse(readFileSync(join(REPO_ROOT, 'site', 'scripts', 'db', f), 'utf-8')) as { catalog?: object }).catalog ?? {})));
  const tool = (today('catalog.json').software as { itemId: string; url: string }[]).find((e) => !overridden.has(e.url))!.itemId;

  it('as part of runChecks, against the root it is given', () => {
    const { ndjsonDir, root } = repoFixture();
    const db = importNdjson(ndjsonDir);
    removeItem(db, tool);
    const r = runChecks(db, root).find((x) => x.label === FROZEN_V1_IDS_LABEL);
    expect(r, 'runChecks does not run the rule').toBeDefined();
    expect(r!.ok).toBe(false);
    expect(r!.detail).toContain(tool);
  });

  it('so db:remove refuses an item the frozen copy serves, writing nothing, until the id map lists it', () => {
    const paths = repoFixture();
    expect(() => dbRemove(tool, paths)).toThrow(RefusalError);
    expect(() => dbRemove(tool, paths)).toThrow(FROZEN_V1_IDS_LABEL);
    expect(existsSync(stampPathFor(paths.ndjsonDir)), 'a refused removal stamped the NDJSON').toBe(false);

    const listed = repoFixture({ entries: [retired(tool)] });
    expect(dbRemove(tool, listed).written.length).toBeGreaterThan(0);
    expect(existsSync(stampPathFor(listed.ndjsonDir))).toBe(true);
  });
});
