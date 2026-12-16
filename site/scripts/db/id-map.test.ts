/**
 * id-map.test.ts: the committed list of v1 ids that leave or change at v2 (`site/db/id-map.json`).
 *
 *   A. Reader: an absent file reads as an empty list, silently; a valid file reads back whole;
 *      every schema violation is reported naming its entry, and the reader refuses it. The
 *      repeated-key scan stops at the end of its text.
 *   B. Guard: `checkIdMap`, which db:check runs, passes an absent or valid file and fails each
 *      rule it holds, naming the entry, against an in-memory DB.
 *   C. Root: `runChecks` and `checkAndRegenerate` read the id map of the root they are given.
 *   D. Minting: db:add's minter keeps clear of every v1Id the id map lists.
 *   E. Seeding: db:bootstrap's seed keeps clear of the same v1Ids.
 *   F. Bootstrap: a v1Id the committed NDJSON still holds as live is refused before any seeding.
 *
 * Every fixture is built here, in a temp directory or an in-memory DB, with made-up ids and
 * reason text.
 */

import { afterAll, afterEach, describe, it, expect, vi } from 'vitest';
import { spawnSync } from 'node:child_process';
import { chmodSync, cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import {
  ID_MAP_CHECKS, ID_MAP_KINDS, ID_MAP_PATH, IdMapEntrySchema, idMapPathOf, loadIdMap, readIdMap, repeatedKeys, reservedV1Ids,
  type IdMapRef, type RepeatedKey,
} from './id-map.js';
import { seedCatalog, seedDatasets, seedPapers, seedReports } from './seed.js';
import { extractCatalogEntries, extractReports } from './extract.js';
import { buildPapersModel } from '../parser/papers.js';
import { checkIdMap, checkIntegrity, checkV1IdShape, runChecks, runDbCheck, V1_ID_SHAPE_LABEL, type CheckResult } from './check.js';
import { importNdjson, NDJSON_DIR, openDb, RefusalError, REPO_ROOT, SITE_ROOT, type Db } from './lib.js';
import { checkAndRegenerate } from './regenerate.js';
import { addItem, type ItemAdd } from './mutate.js';
import { itemTypeOf } from './item-ids.js';
import { stampPathFor } from './corpus-stamp.js';
import { refuseStillLiveV1Ids } from './bootstrap.js';

const TMP = mkdtempSync(join(tmpdir(), 'caail-id-map-'));
afterAll(() => rmSync(TMP, { recursive: true, force: true }));
afterEach(() => vi.restoreAllMocks());

let files = 0;
/** Write `content` (JSON-encoded unless already a string) to a fresh temp file and return its path. */
function mapFile(content: unknown): string {
  const path = join(TMP, `id-map-${files++}.json`);
  writeFileSync(path, typeof content === 'string' ? content : JSON.stringify(content));
  return path;
}

const RETIRED = {
  kind: 'retired', v1Id: 'sw:fixture-gone', doi: null, url: 'https://example.org/fixture-gone',
  title: 'Fixture tool that leaves', reason: 'Made-up reason: out of scope.', date: '2026-01-15',
};
const RENAMED = {
  kind: 'renamed', v1Id: 'ds:fixture-old-name', doi: '10.0000/fixture-1', url: null,
  title: 'Fixture dataset', reason: 'Made-up reason: renamed.', date: '2026-01-15', successor: 'ds:fixture-new-name',
};
const DUPLICATE = {
  kind: 'duplicate', v1Id: 'db:fixture-twin', doi: null, url: null,
  title: 'Fixture database twin', reason: 'Made-up reason: listed twice.', date: '2026-01-16', successor: 'db:fixture-held',
};

/** The problems loadIdMap reports for a file holding `entries`. */
const problemsFor = (...entries: unknown[]) => loadIdMap(mapFile({ entries })).problems;

describe('readIdMap', () => {
  it('defaults to site/db/id-map.json, outside the NDJSON directory', () => {
    expect(ID_MAP_PATH.endsWith(join('site', 'db', 'id-map.json'))).toBe(true);
  });

  it('returns an empty list, and prints nothing, when the file does not exist', () => {
    const spies = (['log', 'info', 'warn', 'error', 'debug'] as const).map((m) => vi.spyOn(console, m));
    expect(readIdMap(join(TMP, 'no-such-id-map.json'))).toEqual([]);
    expect(loadIdMap(join(TMP, 'no-such-id-map.json'))).toEqual({ entries: [], problems: [], refs: [], fileProblem: null });
    for (const s of spies) expect(s).not.toHaveBeenCalled();
  });

  it('reads back a file holding all three kinds', () => {
    const entries = [RETIRED, RENAMED, DUPLICATE];
    expect(readIdMap(mapFile({ entries }))).toEqual(entries);
  });

  it('accepts a retired entry whose successor is null as well as one with none', () => {
    expect(readIdMap(mapFile({ entries: [{ ...RETIRED, successor: null }] }))).toEqual([{ ...RETIRED, successor: null }]);
  });

  it('reads an empty list as an empty list', () => {
    expect(readIdMap(mapFile({ entries: [] }))).toEqual([]);
  });

  it('throws, naming the file and the entry, when an entry breaks the schema', () => {
    const path = mapFile({ entries: [RETIRED, { ...RENAMED, date: '2026-13-01' }] });
    expect(() => readIdMap(path)).toThrow(path);
    expect(() => readIdMap(path)).toThrow('entries[1] (ds:fixture-old-name)');
  });
});

describe('loadIdMap: schema violations name their entry', () => {
  it('reports nothing for a valid file', () => {
    expect(problemsFor(RETIRED, RENAMED, DUPLICATE)).toEqual([]);
  });

  it('refuses a kind outside retired, renamed and duplicate, naming every kind it takes', () => {
    const [p] = problemsFor({ ...RETIRED, kind: 'archived' });
    expect(p).toContain('entries[0] (sw:fixture-gone)');
    expect(p).toContain('kind');
    expect(ID_MAP_KINDS).toEqual(['retired', 'renamed', 'duplicate']);
    for (const k of ID_MAP_KINDS) expect(p).toContain(`"${k}"`);
  });

  it('refuses a date that is not a real YYYY-MM-DD date', () => {
    for (const date of ['2026-1-15', '2026-02-30', '15/01/2026', '2026-01-15T00:00:00Z', '']) {
      const [p] = problemsFor(RETIRED, { ...RENAMED, date });
      expect(p, date).toContain('entries[1] (ds:fixture-old-name)');
      expect(p, date).toContain('date');
    }
  });

  it('refuses a successor on a retired entry', () => {
    const [p] = problemsFor({ ...RETIRED, successor: 'sw:fixture-new' });
    expect(p).toContain('entries[0] (sw:fixture-gone)');
    expect(p).toContain('successor');
  });

  it('refuses a renamed or duplicate entry with no successor, or a null one', () => {
    for (const base of [RENAMED, DUPLICATE]) {
      const { successor: _omit, ...without } = base;
      for (const bad of [without, { ...base, successor: null }]) {
        const [p] = problemsFor(bad);
        expect(p, base.kind).toContain(`entries[0] (${base.v1Id})`);
        expect(p, base.kind).toContain('successor');
      }
    }
  });

  it('refuses a v1Id that is not an id v1 served', () => {
    for (const v1Id of ['topic:fixture', 'sw:Fixture_Old', 'paper:07', 'paper:fixture', 'fixture', 'sw:']) {
      const [p] = problemsFor({ ...RETIRED, v1Id });
      expect(p, v1Id).toContain('entries[0]');
      expect(p, v1Id).toContain('v1Id');
    }
  });

  it('refuses a successor with no prefix of an item type', () => {
    for (const successor of ['https://example.org/fixture', 'fixture', 'xx:fixture', 'software:fixture', 'constructor:fixture']) {
      const [p] = problemsFor({ ...RENAMED, successor });
      expect(p, successor).toContain('entries[0] (ds:fixture-old-name)');
      expect(p, successor).toContain('successor');
    }
  });

  it('refuses a key the schema does not know, such as a misspelt successor', () => {
    const [p] = problemsFor({ ...RETIRED, sucessor: 'sw:fixture-new' });
    expect(p).toContain('entries[0] (sw:fixture-gone)');
    expect(p).toContain('sucessor');
  });

  it('refuses a missing doi, url or title key rather than reading it as null', () => {
    for (const key of ['doi', 'url', 'title', 'reason', 'date'] as const) {
      const { [key]: _omit, ...without } = RETIRED;
      const [p] = problemsFor(without);
      expect(p, key).toContain('entries[0] (sw:fixture-gone)');
      expect(p, key).toContain(key);
    }
  });

  it('refuses a DOI written as a link or in capitals, and a url that is not http(s)', () => {
    for (const doi of ['https://doi.org/10.0000/fixture-1', '10.0000/FIXTURE-1', 'fixture']) {
      const [p] = problemsFor({ ...RENAMED, doi });
      expect(p, doi).toContain('doi');
    }
    for (const url of ['ftp://example.org/fixture', 'example.org/fixture', '']) {
      const [p] = problemsFor({ ...RETIRED, url });
      expect(p, url).toContain('url');
    }
  });

  it('gives a bad DOI one message: "not a bare DOI" for a link in any case, "lowercase" only for a bare one', () => {
    for (const doi of ['https://doi.org/10.0000/FIXTURE-1', 'https://doi.org/10.0000/fixture-1']) {
      const [p] = problemsFor({ ...RENAMED, doi });
      expect(p, doi).toContain('doi is not a bare DOI');
      expect(p, doi).not.toContain('lowercase');
    }
    const [p] = problemsFor({ ...RENAMED, doi: '10.0000/FIXTURE-1' });
    expect(p).toContain('doi must be written in lowercase');
    expect(p).not.toContain('not a bare DOI');
  });

  it('refuses an empty title, and a reason that is blank, padded or runs over two lines', () => {
    expect(problemsFor({ ...RETIRED, title: '' })[0]).toContain('title');
    for (const reason of ['', ' ', ' Made-up reason.', 'Made-up reason.\nSecond line.']) {
      const [p] = problemsFor({ ...RETIRED, reason });
      expect(p, JSON.stringify(reason)).toContain('reason');
    }
  });

  it.each([['a number', 5], ['a string', 'sw:fixture'], ['null', null], ['a list', []], ['a boolean', true]])(
    'reports an entry that is %s as not an object, rather than as a bad kind', (_name, entry) => {
      const [p] = problemsFor(RETIRED, entry);
      expect(p).toMatch(/^entries\[1\]: must be an object/);
      expect(p).not.toContain('kind');
    });

  it('still reports an object with no kind by its kind', () => {
    const [p] = problemsFor({});
    expect(p).toContain('kind');
    expect(p).not.toContain('must be an object');
  });

  it('names an entry with no readable v1Id by its position alone', () => {
    const { v1Id: _omit, ...without } = RETIRED;
    const [p] = problemsFor(RETIRED, without);
    expect(p).toMatch(/^entries\[1\]: /);
  });

  it('still returns the valid entries beside an invalid one', () => {
    const { entries, problems } = loadIdMap(mapFile({ entries: [RETIRED, { ...RENAMED, kind: 'moved' }, DUPLICATE] }));
    expect(problems).toHaveLength(1);
    expect(entries).toEqual([RETIRED, DUPLICATE]);
  });

  it('reports a file it cannot read as unreadable, with the error code, not as "not JSON"', () => {
    const dir = mkdtempSync(join(TMP, 'unreadable-'));
    const asDirectory = join(dir, 'id-map.json');
    mkdirSync(asDirectory);
    const [p] = loadIdMap(asDirectory).problems;
    expect(p).toContain('cannot read');
    expect(p).toContain('EISDIR');
    expect(p).not.toContain('not JSON');
    expect(() => readIdMap(asDirectory)).toThrow('cannot read');
    expect(() => readIdMap(asDirectory)).not.toThrow('schema');
  });

  it.skipIf(process.getuid?.() === 0)('reports a file without read permission as unreadable, not as "not JSON"', () => {
    const path = mapFile({ entries: [] });
    chmodSync(path, 0o000);
    try {
      const [p] = loadIdMap(path).problems;
      expect(p).toContain('cannot read');
      expect(p).toContain('EACCES');
      expect(p).not.toContain('not JSON');
    } finally {
      chmodSync(path, 0o644);
    }
  });

  it('keeps "not JSON" for a file it read but could not parse', () => {
    const [p] = loadIdMap(mapFile('{ not json')).problems;
    expect(p).toContain('not JSON');
    expect(p).not.toContain('cannot read');
  });

  describe('a key written twice, which JSON.parse would silently collapse to its last value', () => {
    const fields = '"v1Id": "sw:fixture-old", "doi": null, "url": null, "title": "Fixture tool", "reason": "Made-up reason.", "date": "2026-01-15"';

    it('reports an entry that writes kind twice, naming it and the key, and keeps it out of the valid entries', () => {
      const text = `{ "entries": [ { "kind": "retired", ${fields}, "kind": "renamed", "successor": "sw:fixture-new" } ] }`;
      const { entries, problems } = loadIdMap(mapFile(text));
      expect(entries).toEqual([]);
      expect(problems).toHaveLength(1);
      expect(problems[0]).toContain('entries[0] (sw:fixture-old)');
      expect(problems[0]).toContain('key "kind" is written 2 times');
    });

    it('counts a key spelled with an escape as the same key', () => {
      const text = `{ "entries": [ { "kind": "retired", ${fields}, "\\u006bind": "retired" } ] }`;
      expect(loadIdMap(mapFile(text)).problems[0]).toContain('key "kind" is written 2 times');
    });

    it('fails db:check\'s schema rule for it', () => {
      const text = `{ "entries": [ { "kind": "retired", ${fields}, "kind": "renamed", "successor": "sw:fixture-new" } ] }`;
      const results = checkIdMap(dbWith(['sw:fixture-new']), mapFile(text));
      expect(failedRules(results)).toEqual(['schema']);
      expect(rule(results, 'schema').detail).toContain('entries[0] (sw:fixture-old): key "kind" is written 2 times');
    });

    it('reports a file that writes "entries" twice as a problem with the file, and reads no entries', () => {
      const { entries, problems } = loadIdMap(mapFile(`{ "entries": [ ${JSON.stringify(RETIRED)} ], "entries": [] }`));
      expect(entries).toEqual([]);
      expect(problems).toEqual(['key "entries" is written 2 times; JSON keeps only the last, so write it once']);
    });

    it('reads keys only, not text inside a value that looks like one', () => {
      const tricky = { ...RETIRED, reason: 'Made-up "kind": "retired", {reason} \\ with "quotes".' };
      expect(problemsFor(tricky, RENAMED)).toEqual([]);
    });
  });

  it('refuses a file that is not JSON, is empty, or is not an object holding only an entries list', () => {
    for (const content of ['{ not json', '', '[]', JSON.stringify([RETIRED]), JSON.stringify({ entries: [], extra: 1 }), JSON.stringify({ entries: {} })]) {
      const { entries, problems } = loadIdMap(mapFile(content));
      expect(entries, content).toEqual([]);
      expect(problems, content).toHaveLength(1);
    }
  });
});

describe('repeatedKeys: stops at the end of its text', () => {
  /** How long the child below may take; it is killed after that. */
  const CHILD_MS = 15_000;

  /**
   * What `repeatedKeys` does with each of `texts`, one result per text it finished, in order, run
   * in a child process that is killed after `CHILD_MS`. A scan that runs past the end of its text
   * never returns, and in this process a loop that never returns holds the thread vitest's own
   * timeout runs on, so it would hang the suite rather than fail the test.
   */
  const inChild = (texts: string[]): { finished: Array<{ threw?: string; returned?: RepeatedKey[] }>; killed: boolean } => {
    const script = 'const { repeatedKeys } = await import(process.argv[1]);\n' +
      'for (const text of process.argv.slice(2)) {\n' +
      '  try { console.log(JSON.stringify({ returned: repeatedKeys(text) })); }\n' +
      '  catch (err) { console.log(JSON.stringify({ threw: err instanceof Error ? err.message : String(err) })); }\n' +
      '}\n';
    const idMapModule = new URL('./id-map.ts', import.meta.url).href;
    const run = spawnSync(process.execPath, ['--import', 'tsx', '--input-type=module', '--eval', script, idMapModule, ...texts], {
      cwd: SITE_ROOT,
      encoding: 'utf-8',
      timeout: CHILD_MS,
      killSignal: 'SIGKILL',
      env: { ...process.env, NODE_OPTIONS: '--experimental-sqlite --no-warnings' },
    });
    const killed = run.signal !== null;
    if (!killed && run.status !== 0) throw new Error(`the child exited ${run.status}: ${run.stderr}`);
    return { finished: run.stdout.split('\n').filter(Boolean).map((line) => JSON.parse(line)), killed };
  };

  /** Each text, and what it leaves open when it ends. */
  const UNCLOSED: Array<[string, string]> = [
    ['{"entries": ["abc', 'a string'],
    ['{"v1Id": "sw:fixture\\', 'a string'],
    ['{"entries": [', 'a list'],
    ['[1, 2', 'a list'],
    ['{"kind": "retired"', 'an object'],
    ['{"a": {"b": 1}', 'an object'],
    ['{"kind"', 'an object'],
  ];

  it('throws, rather than reading on, when its text ends inside a string, an object or a list', () => {
    const { finished, killed } = inChild(UNCLOSED.map(([text]) => text));
    const stuck = UNCLOSED[finished.length]?.[0];
    expect(killed, `repeatedKeys did not return within ${CHILD_MS / 1000} s on ${JSON.stringify(stuck)}`).toBe(false);
    expect(finished).toHaveLength(UNCLOSED.length);
    finished.forEach((result, k) => {
      const [text, open] = UNCLOSED[k];
      expect(result, text).toEqual({ threw: `repeatedKeys: the text ends before ${open} is closed, so it is not JSON` });
    });
  }, 2 * CHILD_MS);

  it('returns what it always has on JSON that closes all it opens', () => {
    const nested = '{"a": 1, "a": 2, "b": {"c": [1, {"d": 1, "d": 2, "d": 3}]}}';
    // A value holding an escaped quote, brackets and an escaped backslash, none of which is a key.
    const tricky = '{"k": "a \\" } { [ \\\\", "k": 2, "e": {}, "l": []}';
    const plain = ['{}', '[]', '"x"', '1', 'null', '{"a": [1, 2], "b": true}'];
    for (const text of [nested, tricky, ...plain]) expect(() => JSON.parse(text), text).not.toThrow();

    expect(repeatedKeys(nested)).toEqual([
      { path: ['b', 'c', 1], key: 'd', times: 3 },
      { path: [], key: 'a', times: 2 },
    ]);
    expect(repeatedKeys(tricky)).toEqual([{ path: [], key: 'k', times: 2 }]);
    for (const text of plain) expect(repeatedKeys(text), text).toEqual([]);
  });
});

// ---------------------------------------------------------------------------
// B. Guard: checkIdMap, run by db:check
// ---------------------------------------------------------------------------

/**
 * An in-memory DB whose registry holds exactly `ids`, and whose paper tombstones are exactly
 * `tombstones` (foreign keys off: no detail rows needed).
 */
function dbWith(ids: readonly string[], tombstones: readonly number[] = []): Db {
  const db = openDb();
  db.exec('PRAGMA foreign_keys = OFF');
  const ins = db.prepare('INSERT INTO items(id,type,slug) VALUES(?,?,?)');
  for (const id of ids) ins.run(id, itemTypeOf(id)!, id.slice(id.indexOf(':') + 1));
  const tomb = db.prepare('INSERT INTO retired_paper_ids(ref_id) VALUES(?)');
  for (const n of tombstones) tomb.run(n);
  return db;
}

/** The live items the valid fixtures point at: each successor, and nothing they retire. */
const LIVE = ['ds:fixture-new-name', 'db:fixture-held', 'sw:fixture-held'];

/** checkIdMap over a file holding `entries`. */
const check = (db: Db, ...entries: unknown[]): CheckResult[] => checkIdMap(db, mapFile({ entries }));

type Rule = keyof typeof ID_MAP_CHECKS;

/** The result of one rule. */
const rule = (results: CheckResult[], key: Rule): CheckResult =>
  results.find((r) => r.label === ID_MAP_CHECKS[key])!;

/** The rules that failed. */
const failedRules = (results: CheckResult[]): Rule[] =>
  (Object.keys(ID_MAP_CHECKS) as Rule[]).filter((k) => !rule(results, k).ok);

describe('the schema rule\'s label', () => {
  it('names exactly the keys an entry may carry, as the schema itself lists them', () => {
    const keys = [...new Set(IdMapEntrySchema.options.flatMap((o) => Object.keys(o.shape)))];
    expect(keys, 'a key only one kind takes is counted').toContain('crossType');
    for (const key of keys) expect(ID_MAP_CHECKS.schema, key).toContain(key);
    const named = ID_MAP_CHECKS.schema.match(/only the keys (.+)$/)?.[1].split(/, | and /) ?? [];
    expect(named.sort()).toEqual([...keys].sort());
  });
});

describe('checkV1IdShape: every live id but a topic\'s has the shape of a v1 id while v1 is served', () => {
  const result = (ids: string[]) => checkV1IdShape(dbWith(ids)).find((r) => r.label === V1_ID_SHAPE_LABEL)!;

  it('passes v1-shaped ids of every type, and a topic id of any shape', () => {
    expect(result(['paper:12', 'sw:fixture-a', 'db:fixture-b', 'ds:fixture-c-2', 'report:fixture-d', 'topic:Odd_Topic.x']).ok).toBe(true);
  });

  it.each(['ds:foo.bar', 'sw:Foo', 'paper:012', 'sw:fixture--x', 'db:fixture_b'])('fails on the live id %s, naming it', (id) => {
    const r = result(['sw:fixture-a', id]);
    expect(r.ok).toBe(false);
    expect(r.detail).toContain(id);
    expect(r.detail).not.toContain('sw:fixture-a');
  });

  it('runs as part of db:check, and passes on the committed corpus', () => {
    expect(runDbCheck(importNdjson()).find((r) => r.label === V1_ID_SHAPE_LABEL)?.ok).toBe(true);
  });
});

describe('checkIdMap: passes', () => {
  it('reports one result per rule, all passing, when the file is absent', () => {
    const results = checkIdMap(dbWith(LIVE), join(TMP, 'absent-id-map.json'));
    expect(results.map((r) => r.label)).toEqual(Object.values(ID_MAP_CHECKS));
    expect(failedRules(results)).toEqual([]);
  });

  it('passes a valid file holding all three kinds', () => {
    expect(failedRules(check(dbWith(LIVE), RETIRED, RENAMED, DUPLICATE))).toEqual([]);
  });

  it('runs as part of db:check, and passes on the committed repo', () => {
    const results = runDbCheck(importNdjson());
    for (const label of Object.values(ID_MAP_CHECKS)) {
      expect(results.find((r) => r.label === label)?.ok, label).toBe(true);
    }
  });
});

describe('checkIdMap: schema violations fail db:check naming the entry', () => {
  const cases: Array<[string, { v1Id: string }]> = [
    ['an unknown kind', { ...RETIRED, kind: 'archived' }],
    ['a bad date', { ...RETIRED, date: '2026-02-30' }],
    ['a successor on a retired entry', { ...RETIRED, successor: 'sw:fixture-held' }],
    ['a renamed entry with no successor', { ...RENAMED, successor: undefined }],
    ['a duplicate entry with no successor', { ...DUPLICATE, successor: null }],
  ];
  it.each(cases)('fails on %s', (_name, bad) => {
    // A valid companion under its own v1Id, so the only problem is the bad entry's schema.
    const results = check(dbWith(LIVE), { ...RENAMED, v1Id: 'ds:fixture-companion' }, bad);
    expect(failedRules(results)).toEqual(['schema']);
    expect(rule(results, 'schema').detail).toContain(`entries[1] (${bad.v1Id})`);
  });

  it('fails on a file that is not JSON', () => {
    const results = checkIdMap(dbWith(LIVE), mapFile('{ not json'));
    expect(failedRules(results)).toEqual(['schema']);
    expect(rule(results, 'schema').detail).toContain('not JSON');
  });
});

describe('checkIdMap: no v1Id twice', () => {
  it('fails on a v1Id listed twice, even under two kinds, naming it', () => {
    const results = check(dbWith(LIVE), RETIRED, RENAMED, { ...RETIRED, kind: 'renamed', successor: 'sw:fixture-held' });
    expect(failedRules(results)).toEqual(['unique']);
    expect(rule(results, 'unique').detail).toContain('sw:fixture-gone is listed 2 times');
  });
});

describe('checkIdMap: no v1Id still live', () => {
  it.each([RETIRED, RENAMED, DUPLICATE])('fails on a $kind v1Id the DB still holds, naming it', (entry) => {
    const results = check(dbWith([...LIVE, entry.v1Id]), entry);
    expect(failedRules(results)).toEqual(['notLive']);
    expect(rule(results, 'notLive').detail).toContain(entry.v1Id);
  });

  it('says the listed id stays out of use, to db:remove a leaving item first or correct a mistyped v1Id, never to drop the entry', () => {
    const detail = rule(check(dbWith([...LIVE, RETIRED.v1Id]), RETIRED), 'notLive').detail;
    expect(detail).toContain('sw:fixture-gone (retired) is still a live item');
    expect(detail).toContain('an id listed here stays out of use');
    expect(detail).toContain('if the item is leaving, db:remove it first');
    expect(detail).toContain('if the v1Id is mistyped, correct it');
    expect(detail).not.toContain('drop');
  });

  it('words a retired entry\'s line as it always has', () => {
    const detail = rule(check(dbWith([...LIVE, RETIRED.v1Id]), RETIRED), 'notLive').detail;
    expect(detail).toBe('1 problem(s): sw:fixture-gone (retired) is still a live item, but an id listed here stays out of use: ' +
      'if the item is leaving, db:remove it first; if the v1Id is mistyped, correct it');
  });

  it.each([RENAMED, DUPLICATE])('tells a $kind entry\'s item to move to its successor with every reference, never to be removed', (entry) => {
    const detail = rule(check(dbWith([...LIVE, entry.v1Id]), entry), 'notLive').detail;
    expect(detail).toBe(`1 problem(s): ${entry.v1Id} (${entry.kind}) is still a live item, but an id listed here stays out of use: ` +
      `move the item to ${entry.successor} with every reference to ${entry.v1Id} (CLAUDE.md's id repair lists them); ` +
      'if the v1Id is mistyped, correct it');
    expect(detail).not.toContain('db:remove');
    expect(detail).not.toContain('drop');
  });

  it('asks a moved entry with no successor to name one, still without db:remove', () => {
    const { successor: _successor, ...noSuccessor } = RENAMED;
    const detail = rule(check(dbWith([...LIVE, RENAMED.v1Id]), noSuccessor), 'notLive').detail;
    expect(detail).toContain('ds:fixture-old-name (renamed) is still a live item');
    expect(detail).toContain('move the item to its successor, which the entry must name, with every reference to ds:fixture-old-name');
    expect(detail).not.toContain('db:remove');
  });

  it.each([
    ['a kind that is none of the three', { ...RETIRED, kind: 'archived' }, 'sw:fixture-gone (archived)'],
    ['no kind', (({ kind: _kind, ...rest }) => rest)(RETIRED), 'sw:fixture-gone'],
  ])('gives an entry with %s the retired line', (_name, entry, name) => {
    const detail = rule(check(dbWith([...LIVE, RETIRED.v1Id]), entry), 'notLive').detail;
    expect(detail).toBe(`1 problem(s): ${name} is still a live item, but an id listed here stays out of use: ` +
      'if the item is leaving, db:remove it first; if the v1Id is mistyped, correct it');
  });
});

describe('checkIdMap: a successor is held to the id rule db:check applies to live ids', () => {
  // Ids db:check's id-format rule accepts on a live item but V1_ID refuses: a successor is a
  // current id, which need not have the shape every v1 id happens to have.
  const OUTSIDE_V1 = ['ds:fixture.new', 'ds:Fixture-New', 'ds:fixture--new', 'ds:fixture_new'];

  it('db:check accepts each of them as a live item', () => {
    const db = dbWith(OUTSIDE_V1);
    expect(checkIntegrity(db).find((r) => r.label.startsWith('every id is namespaced'))?.ok).toBe(true);
  });

  it.each(OUTSIDE_V1)('passes a renamed entry whose live successor is %s', (successor) => {
    expect(failedRules(check(dbWith([...LIVE, successor]), { ...RENAMED, successor }))).toEqual([]);
  });

  it.each(OUTSIDE_V1)('still fails on %s when it is not live', (successor) => {
    const results = check(dbWith(LIVE), { ...RENAMED, successor });
    expect(failedRules(results)).toEqual(['successor']);
    expect(rule(results, 'successor').detail).toContain(`successor ${successor} is not a live item`);
  });
});

describe('checkIdMap: a topic is never a successor', () => {
  const TOPIC = 'topic:fixture-subject';
  it.each([['renamed', true], ['renamed', false], ['duplicate', true], ['duplicate', false]])(
    'fails a %s entry whose successor is a live topic (crossType set: %s), and never suggests the flag', (kind, crossType) => {
      const entry = { ...RENAMED, kind, v1Id: 'sw:fixture-old', successor: TOPIC, ...(crossType ? { crossType: true } : {}) };
      const results = check(dbWith([...LIVE, TOPIC]), entry);
      expect(failedRules(results)).toEqual(['schema']);
      expect(rule(results, 'schema').detail).toContain(`entries[0] (sw:fixture-old): successor ${'is a topic'}`);
      expect(results.filter((r) => !r.ok).map((r) => r.detail).join(' ')).not.toContain('crossType');
    });
});

describe('checkIdMap: every successor live, and no v1Id', () => {
  it.each([RENAMED, DUPLICATE])('fails on a $kind successor the DB does not hold, naming the entry', (entry) => {
    const results = check(dbWith(LIVE.filter((id) => id !== entry.successor)), entry);
    expect(failedRules(results)).toEqual(['successor']);
    expect(rule(results, 'successor').detail).toContain(`${entry.v1Id} (${entry.kind}): successor ${entry.successor} is not a live item`);
  });

  const moved = (v1Id: string, successor: string) => ({ ...RENAMED, v1Id, successor });

  it('fails on a chain: a successor that is itself listed as a v1Id', () => {
    const results = check(dbWith([...LIVE, 'ds:fixture-c']), moved('ds:fixture-a', 'ds:fixture-b'), moved('ds:fixture-b', 'ds:fixture-c'));
    expect(failedRules(results)).toEqual(['successor']);
    expect(rule(results, 'successor').detail).toContain('ds:fixture-a (renamed): successor ds:fixture-b is itself listed as a v1Id');
  });

  it('fails on a cycle, naming both entries, and on an entry that names itself', () => {
    const cycle = rule(check(dbWith(LIVE), moved('ds:fixture-a', 'ds:fixture-b'), moved('ds:fixture-b', 'ds:fixture-a')), 'successor');
    expect(cycle.ok).toBe(false);
    expect(cycle.detail).toContain('ds:fixture-a (renamed): successor ds:fixture-b is itself listed as a v1Id');
    expect(cycle.detail).toContain('ds:fixture-b (renamed): successor ds:fixture-a is itself listed as a v1Id');

    const self = rule(check(dbWith(LIVE), moved('ds:fixture-a', 'ds:fixture-a')), 'successor');
    expect(self.ok).toBe(false);
    expect(self.detail).toContain('ds:fixture-a (renamed): successor ds:fixture-a is itself listed as a v1Id');
  });
});

describe('checkIdMap: an entry that breaks the schema still counts for repeats and chains', () => {
  const moved = (v1Id: string, successor: string, date = '2026-01-15') => ({ ...RENAMED, v1Id, successor, date });

  it('reports a chain through an entry with a bad date in the same run as its schema problem', () => {
    const results = check(dbWith([...LIVE, 'ds:fixture-c']),
      moved('ds:fixture-a', 'ds:fixture-b'), moved('ds:fixture-b', 'ds:fixture-c', '2026-02-30'));
    expect(failedRules(results)).toEqual(['schema', 'successor']);
    expect(rule(results, 'schema').detail).toContain('entries[1] (ds:fixture-b)');
    expect(rule(results, 'successor').detail).toContain('ds:fixture-a (renamed): successor ds:fixture-b is itself listed as a v1Id');
  });

  it('reports a chain from an entry with a bad date in the same run', () => {
    const results = check(dbWith([...LIVE, 'ds:fixture-c']),
      moved('ds:fixture-a', 'ds:fixture-b', '2026-02-30'), moved('ds:fixture-b', 'ds:fixture-c'));
    expect(failedRules(results)).toEqual(['schema', 'successor']);
    expect(rule(results, 'successor').detail).toContain('ds:fixture-a (renamed): successor ds:fixture-b is itself listed as a v1Id');
  });

  it('reports a v1Id listed twice when one copy breaks the schema', () => {
    const results = check(dbWith(LIVE), RETIRED, { ...RETIRED, date: '2026-02-30' });
    expect(failedRules(results)).toEqual(['schema', 'unique']);
    expect(rule(results, 'unique').detail).toContain('sw:fixture-gone is listed 2 times');
  });

  it('counts no entry whose v1Id cannot be read as a repeat', () => {
    const { v1Id: _omit, ...withoutId } = RETIRED;
    expect(failedRules(check(dbWith(LIVE), withoutId, withoutId, { ...withoutId, v1Id: 5 }))).toEqual(['schema']);
  });
});

describe('checkIdMap: an entry that breaks the schema still meets every rule it has the ids for', () => {
  const BAD_DATE = '2026-02-30';

  it('reports a retired paper:12 that is live, has no tombstone and a bad date under schema, notLive and papers at once', () => {
    const results = check(dbWith([...LIVE, 'paper:12']), { ...RETIRED, v1Id: 'paper:12', date: BAD_DATE });
    expect(failedRules(results)).toEqual(['schema', 'notLive', 'papers']);
    expect(rule(results, 'notLive').detail).toContain('paper:12 (retired) is still a live item');
    expect(rule(results, 'papers').detail).toContain('paper:12 (retired) has no tombstone in retired_paper_ids');
  });

  it('reports a renamed paper with a bad date under schema and papers', () => {
    const results = check(dbWith([...LIVE, 'paper:13'], [12]), { ...RENAMED, v1Id: 'paper:12', successor: 'paper:13', date: BAD_DATE });
    expect(failedRules(results)).toEqual(['schema', 'papers']);
    expect(rule(results, 'papers').detail).toContain('paper:12 (renamed): a paper id is never renamed or a duplicate');
  });

  it('reports a ds to sw move with no crossType and a bad date under schema and type', () => {
    const results = check(dbWith(LIVE), { ...RENAMED, v1Id: 'ds:fixture-old', successor: 'sw:fixture-held', date: BAD_DATE });
    expect(failedRules(results)).toEqual(['schema', 'type']);
    expect(rule(results, 'type').detail).toContain('ds:fixture-old (renamed): successor sw:fixture-held is a software, not a dataset');
  });

  it('passes the type rule for a declared move with a bad date, and fails it for a crossType that is not true', () => {
    const moved = { ...RENAMED, v1Id: 'ds:fixture-old', successor: 'sw:fixture-held' };
    expect(failedRules(check(dbWith(LIVE), { ...moved, crossType: true, date: BAD_DATE }))).toEqual(['schema']);
    expect(failedRules(check(dbWith(LIVE), { ...moved, crossType: 'yes' }))).toEqual(['schema', 'type']);
  });

  it('reports a successor the DB does not hold, with a bad date, under schema and successor', () => {
    const results = check(dbWith(LIVE), { ...RENAMED, successor: 'ds:fixture-nowhere', date: BAD_DATE });
    expect(failedRules(results)).toEqual(['schema', 'successor']);
    expect(rule(results, 'successor').detail).toContain('ds:fixture-old-name (renamed): successor ds:fixture-nowhere is not a live item');
  });

  it('still never suggests crossType for a topic successor with a bad date', () => {
    const results = check(dbWith([...LIVE, 'topic:fixture-subject']),
      { ...RENAMED, v1Id: 'sw:fixture-old', successor: 'topic:fixture-subject', date: BAD_DATE });
    expect(failedRules(results)).toEqual(['schema']);
    expect(rule(results, 'schema').detail).not.toContain('crossType');
  });

  it.each(['topic:fixture-subject', 'sw:Fixture_Old'])('never runs the type rule, or suggests crossType, for the v1Id %s, which is no v1 id', (v1Id) => {
    const results = check(dbWith(LIVE), { ...RENAMED, v1Id, successor: 'ds:fixture-new-name' });
    expect(failedRules(results)).toEqual(['schema']);
    expect(results.filter((r) => !r.ok).map((r) => r.detail).join(' ')).not.toContain('crossType');
  });

  it('skips a rule an entry lacks the ids for: a mis-written paper id, an unknown successor prefix, a successor on a retired entry', () => {
    expect(failedRules(check(dbWith(LIVE, [7]), { ...RETIRED, v1Id: 'paper:07' }))).toEqual(['schema']);
    expect(failedRules(check(dbWith(LIVE), { ...RENAMED, successor: 'xx:fixture' }))).toEqual(['schema']);
    expect(failedRules(check(dbWith(LIVE), { ...RETIRED, successor: 'ds:fixture-nowhere' }))).toEqual(['schema']);
  });
});

describe('checkIdMap: a successor keeps its type unless the entry declares the move', () => {
  const MOVED_TO_SOFTWARE = { ...RENAMED, v1Id: 'ds:fixture-moved', successor: 'sw:fixture-held', crossType: true };

  it('passes a renamed or duplicate entry that declares a move between types', () => {
    expect(failedRules(check(dbWith(LIVE), MOVED_TO_SOFTWARE))).toEqual([]);
    expect(failedRules(check(dbWith(LIVE), { ...MOVED_TO_SOFTWARE, kind: 'duplicate' }))).toEqual([]);
  });

  it('fails on a successor of another type with no declaration, though it is live', () => {
    // One slug can be live under two prefixes (a resource listed as a database and as a
    // dataset), so a successor with the wrong prefix resolves, and only its type gives it away.
    const results = check(dbWith([...LIVE, 'db:fixture-new-name']), { ...RENAMED, successor: 'db:fixture-new-name' });
    expect(failedRules(results)).toEqual(['type']);
    expect(rule(results, 'type').detail).toContain('ds:fixture-old-name (renamed): successor db:fixture-new-name is a database, not a dataset');
    expect(rule(results, 'type').detail).toContain('"crossType": true');
  });

  it('fails on a declaration where the type does not change', () => {
    const results = check(dbWith(LIVE), { ...RENAMED, crossType: true });
    expect(failedRules(results)).toEqual(['type']);
    expect(rule(results, 'type').detail).toContain('ds:fixture-old-name (renamed): crossType is set, but successor ds:fixture-new-name is a dataset too');
  });

  it('refuses the declaration on a retired entry, and any value but true', () => {
    expect(problemsFor({ ...RETIRED, crossType: true })[0]).toContain('unknown key "crossType"');
    expect(problemsFor({ ...MOVED_TO_SOFTWARE, crossType: false })[0]).toContain('crossType');
  });
});

describe('checkIdMap: paper ids and their tombstones', () => {
  const RETIRED_PAPER = { ...RETIRED, v1Id: 'paper:9001', url: null, doi: '10.0000/fixture-paper' };

  it('passes a retired paper whose ref id is tombstoned', () => {
    expect(failedRules(check(dbWith(LIVE, [9001]), RETIRED_PAPER))).toEqual([]);
  });

  it('fails on a retired paper with no tombstone, naming it', () => {
    const results = check(dbWith(LIVE, [9002]), RETIRED_PAPER);
    expect(failedRules(results)).toEqual(['papers']);
    expect(rule(results, 'papers').detail).toContain('paper:9001 (retired) has no tombstone in retired_paper_ids');
  });

  it.each(['renamed', 'duplicate'])('fails on a paper id that is %s, even with its tombstone', (kind) => {
    const results = check(dbWith([...LIVE, 'paper:9002'], [9001]), { ...RENAMED, kind, v1Id: 'paper:9001', successor: 'paper:9002' });
    expect(failedRules(results)).toEqual(['papers']);
    expect(rule(results, 'papers').detail).toContain(`paper:9001 (${kind}): a paper id is never renamed or a duplicate`);
  });

  it('does not require a tombstone to appear in the file', () => {
    expect(failedRules(check(dbWith(LIVE, [9001, 9002]), RETIRED))).toEqual([]);
  });
});

// ---------------------------------------------------------------------------
// C. Root: the id map read is the one under the root the caller names
// ---------------------------------------------------------------------------

/**
 * A copy of what runChecks and checkAndRegenerate read and write (the NDJSON, every root-level
 * Markdown file, Datasets/ and ResearchAreas/), holding `idMap`, when given, as its own
 * site/db/id-map.json. Copied rather than linked, so a write lands in the copy.
 */
function fixtureRoot(idMap?: unknown): { ndjsonDir: string; root: string } {
  const base = mkdtempSync(join(TMP, 'root-'));
  const ndjsonDir = join(base, 'ndjson');
  const root = join(base, 'root');
  cpSync(NDJSON_DIR, ndjsonDir, { recursive: true });
  mkdirSync(root);
  for (const f of readdirSync(REPO_ROOT)) if (f.endsWith('.md')) cpSync(join(REPO_ROOT, f), join(root, f));
  for (const d of ['Datasets', 'ResearchAreas']) cpSync(join(REPO_ROOT, d), join(root, d), { recursive: true });
  if (idMap !== undefined) {
    mkdirSync(join(root, 'site', 'db'), { recursive: true });
    writeFileSync(idMapPathOf(root), JSON.stringify(idMap));
  }
  return { ndjsonDir, root };
}

describe('the id map comes from the root the caller names', () => {
  const BAD = { entries: [{ ...RETIRED, kind: 'archived' }] };

  it('derives the path from a repo root, and the default from the repo', () => {
    expect(idMapPathOf('/fixture-root')).toBe(join('/fixture-root', 'site', 'db', 'id-map.json'));
    expect(ID_MAP_PATH).toBe(idMapPathOf(REPO_ROOT));
  });

  it('runChecks fails on the bad id map a fixture root holds', () => {
    const { ndjsonDir, root } = fixtureRoot(BAD);
    const schema = runChecks(importNdjson(ndjsonDir), root).find((r) => r.label === ID_MAP_CHECKS.schema)!;
    expect(schema.ok).toBe(false);
    expect(schema.detail).toContain('entries[0] (sw:fixture-gone)');
  });

  it('runChecks passes every id map rule for a fixture root that holds none', () => {
    const { ndjsonDir, root } = fixtureRoot();
    const results = runChecks(importNdjson(ndjsonDir), root);
    for (const label of Object.values(ID_MAP_CHECKS)) expect(results.find((r) => r.label === label)?.ok, label).toBe(true);
  });

  it('checkAndRegenerate refuses, writing no stamp, when its root holds a bad id map', () => {
    const paths = fixtureRoot(BAD);
    expect(() => checkAndRegenerate(importNdjson(paths.ndjsonDir), 'fixture change', paths)).toThrow(ID_MAP_CHECKS.schema);
    expect(existsSync(stampPathFor(paths.ndjsonDir)), 'a refused change stamped the NDJSON').toBe(false);
  });
});

// ---------------------------------------------------------------------------
// D. Minting: db:add's minter keeps clear of every v1Id the id map lists
// ---------------------------------------------------------------------------

describe('db:add\'s minter keeps clear of every v1Id in the id map under its root', () => {
  const anyGroup = (db: Db) =>
    (db.prepare("SELECT grp FROM catalog WHERE item_id IN (SELECT id FROM items WHERE type='software') LIMIT 1").get() as { grp: string }).grp;
  const foo = (db: Db): ItemAdd =>
    ({ type: 'software', name: 'Foo', url: 'https://example.org/foo-new', group: anyGroup(db), body: 'Summary: a made-up tool for this test.' });
  const retireFoo = (extra: object = {}) => ({ entries: [{ ...RETIRED, v1Id: 'sw:foo', title: 'Foo', ...extra }] });
  const free = (db: Db, ...ids: string[]) => {
    for (const id of ids) expect(db.prepare('SELECT 1 FROM items WHERE id=?').get(id), `${id} is live in the corpus`).toBeUndefined();
  };

  it('mints sw:foo-2 for a new tool named Foo when the map retires sw:foo, and the db:add tail then passes', () => {
    const paths = fixtureRoot(retireFoo());
    const db = importNdjson(paths.ndjsonDir);
    free(db, 'sw:foo', 'sw:foo-2');
    expect(addItem(db, foo(db), paths.root)).toBe('sw:foo-2');
    expect(checkAndRegenerate(db, 'adding Foo', paths).written.length).toBeGreaterThan(0);
  });

  it('keeps clear of the v1Id of an entry that breaks the schema too', () => {
    const paths = fixtureRoot(retireFoo({ date: '2026-02-30' }));
    const db = importNdjson(paths.ndjsonDir);
    expect(addItem(db, foo(db), paths.root)).toBe('sw:foo-2');
  });

  it('keeps clear of a listed dataset id when it mints an inventory row', () => {
    const paths = fixtureRoot({ entries: [{ ...RETIRED, v1Id: 'ds:fixture-row-alpha' }] });
    const db = importNdjson(paths.ndjsonDir);
    free(db, 'ds:fixture-row-alpha', 'ds:fixture-row-alpha-2');
    // Page and species come from the same row, so they agree whichever row comes first.
    const row = db.prepare('SELECT page, species FROM dataset_rows LIMIT 1').get() as { page: string; species: string };
    const species = JSON.parse(row.species) as string[];
    expect(addItem(db, { type: 'dataset', page: row.page, cells: ['Fixture row alpha'], species }, paths.root)).toBe('ds:fixture-row-alpha-2');
  });

  it('still mints sw:foo when the root it is given holds no id map', () => {
    const paths = fixtureRoot();
    const db = importNdjson(paths.ndjsonDir);
    expect(addItem(db, foo(db), paths.root)).toBe('sw:foo');
  });

  /** A bare root whose id map is `text`, or a directory where the file should be. */
  const rootWithMap = (text: string | 'a directory'): string => {
    const root = mkdtempSync(join(TMP, 'map-root-'));
    mkdirSync(join(root, 'site', 'db'), { recursive: true });
    if (text === 'a directory') mkdirSync(idMapPathOf(root));
    else writeFileSync(idMapPathOf(root), text);
    return root;
  };
  const bareFoo: ItemAdd = { type: 'software', name: 'Foo', url: 'https://example.org/foo-new', group: 'Fixture group', body: 'Summary: a made-up tool.' };

  it('is matched by the seed: seeding the Software.md db:add wrote, with the same map, mints the same ids', () => {
    const paths = fixtureRoot(retireFoo());
    const db = importNdjson(paths.ndjsonDir);
    expect(addItem(db, foo(db), paths.root)).toBe('sw:foo-2');
    checkAndRegenerate(db, 'adding Foo', paths);

    const seeded = openDb();
    seedCatalog(seeded, extractCatalogEntries(join(paths.root, 'Software.md')), 'software', reservedV1Ids(paths.root));
    const ids = (d: Db) => (d.prepare("SELECT id FROM items WHERE type='software' ORDER BY id").all() as { id: string }[]).map((r) => r.id);
    expect(ids(seeded)).toContain('sw:foo-2');
    expect(ids(seeded)).toEqual(ids(db));
  });

  it.each([
    ['not JSON', `{ "entries": [ ${JSON.stringify({ ...RETIRED, v1Id: 'sw:foo' })}, ] }`],
    ['holding no entries list', '[]'],
    ['writing entries twice', '{ "entries": [], "entries": [] }'],
    ['a directory', 'a directory'],
  ])('refuses, minting nothing, when the id map under its root is %s', (_name, text) => {
    const root = rootWithMap(text);
    const db = openDb();
    expect(() => addItem(db, bareFoo, root)).toThrow(RefusalError);
    expect(() => addItem(db, bareFoo, root)).toThrow(idMapPathOf(root));
    expect(db.prepare('SELECT COUNT(*) AS n FROM items').get()).toEqual({ n: 0 });
  });
});

// ---------------------------------------------------------------------------
// E. Seeding: db:bootstrap's seed keeps clear of the id map's v1Ids as db:add does
// ---------------------------------------------------------------------------

describe('the seed keeps clear of every reserved v1Id, on every path that mints a slug', () => {
  const idsOf = (db: Db, type: string) =>
    (db.prepare('SELECT id FROM items WHERE type=? ORDER BY rowid').all(type) as { id: string }[]).map((r) => r.id);

  /** Seed one path with no reservation, then again reserving the first id it minted: that id must move. */
  const movesAside = (type: string, seed: (db: Db, reserved: ReadonlySet<string>) => void) => {
    const plain = openDb();
    seed(plain, new Set());
    const first = idsOf(plain, type)[0];
    expect(first, `the ${type} path minted nothing to reserve`).toBeDefined();
    const reserved = openDb();
    seed(reserved, new Set([first]));
    const ids = idsOf(reserved, type);
    expect(ids).not.toContain(first);
    expect(ids.length).toBe(idsOf(plain, type).length);
  };

  it('moves a reserved id aside when seeding software and databases', () => {
    movesAside('software', (db, r) => seedCatalog(db, extractCatalogEntries(join(REPO_ROOT, 'Software.md')), 'software', r));
    movesAside('database', (db, r) => seedCatalog(db, extractCatalogEntries(join(REPO_ROOT, 'Databases.md')), 'database', r));
  });

  it('moves a reserved id aside when seeding field reports', () => {
    movesAside('report', (db, r) => seedReports(db, extractReports(join(REPO_ROOT, 'FieldReports.md')), r));
  });

  it('moves a reserved id aside when seeding dataset rows and curated entries', () => {
    movesAside('dataset', (db, r) => seedDatasets(db, r));
    // The first curated entry, seeded after every row, so reserving it moves an entry's id.
    const plain = openDb();
    seedDatasets(plain, new Set());
    const entry = (plain.prepare('SELECT item_id FROM dataset_entries ORDER BY ordinal LIMIT 1').get() as { item_id: string }).item_id;
    const reserved = openDb();
    seedDatasets(reserved, new Set([entry]));
    expect((reserved.prepare('SELECT item_id FROM dataset_entries ORDER BY ordinal LIMIT 1').get() as { item_id: string }).item_id).not.toBe(entry);
  });

  /** Every non-topic id db:bootstrap's seed sequence mints from today's corpus, in memory, with `reserved`. */
  const dryBootstrap = (reserved: ReadonlySet<string>): string[] => {
    const db = openDb();
    const papersPath = join(REPO_ROOT, 'Papers.md');
    seedPapers(db, buildPapersModel(papersPath), papersPath);
    seedCatalog(db, extractCatalogEntries(join(REPO_ROOT, 'Software.md')), 'software', reserved);
    seedCatalog(db, extractCatalogEntries(join(REPO_ROOT, 'Databases.md')), 'database', reserved);
    seedReports(db, extractReports(join(REPO_ROOT, 'FieldReports.md')), reserved);
    seedDatasets(db, reserved);
    return (db.prepare("SELECT id FROM items WHERE type <> 'topic' ORDER BY id").all() as { id: string }[]).map((r) => r.id);
  };

  it.skipIf(existsSync(ID_MAP_PATH))('mints today\'s ids unchanged while this checkout holds no id map (a dry run of db:bootstrap)', () => {
    expect(reservedV1Ids(REPO_ROOT).size).toBe(0);
    expect(dryBootstrap(reservedV1Ids(REPO_ROOT))).toEqual(dryBootstrap(new Set()));
  });
});

// ---------------------------------------------------------------------------
// F. Bootstrap: a reserved v1Id that the committed NDJSON still holds is refused, not renamed
// ---------------------------------------------------------------------------

describe('db:bootstrap refuses a reserved v1Id that the committed NDJSON still holds as live', () => {
  /** An NDJSON directory whose items.ndjson holds `ids`, one row each as db:export writes them. */
  const ndjsonWith = (...ids: string[]): string => {
    const dir = mkdtempSync(join(TMP, 'ndjson-'));
    const rows = ids.map((id) => JSON.stringify({ id, type: itemTypeOf(id), slug: id.slice(id.indexOf(':') + 1) }));
    writeFileSync(join(dir, 'items.ndjson'), rows.join('\n') + '\n');
    return dir;
  };
  /** The refs `loadIdMap` reads from a map holding `entries`, as db:bootstrap's main() passes them. */
  const refsFor = (...entries: object[]): IdMapRef[] => loadIdMap(mapFile({ entries })).refs;
  /** A retired entry for `v1Id`. */
  const retired = (v1Id: string) => ({ ...RETIRED, v1Id });
  /** The message `refuseStillLiveV1Ids` refuses with, or undefined when it passes. */
  const refusal = (refs: readonly IdMapRef[], dir: string): string | undefined => {
    try {
      refuseStillLiveV1Ids(refs, dir);
    } catch (err) {
      expect(err).toBeInstanceOf(RefusalError);
      return (err as Error).message;
    }
    return undefined;
  };

  it('names every reserved v1Id that is still live, saying how to fix it, and no other id', () => {
    const dir = ndjsonWith('report:fixture-x', 'sw:fixture-kept', 'paper:9001');
    const message = refusal(refsFor(retired('report:fixture-x'), retired('sw:fixture-gone'), retired('paper:9001')), dir);
    expect(message, 'a live reserved v1Id was not refused').toBeDefined();
    expect(message).toContain(join(dir, 'items.ndjson'));
    for (const id of ['report:fixture-x', 'paper:9001']) {
      expect(message).toContain(`${id} (retired) is still a live item, but an id listed here stays out of use: ` +
        'if the item is leaving, db:remove it first; if the v1Id is mistyped, correct it');
    }
    expect(message).not.toContain('sw:fixture-gone');
    expect(message).not.toContain('sw:fixture-kept');
    // As db:check's rule never does, it never advises dropping the entry: a listed id stays out of use.
    expect(message).not.toContain('drop');
  });

  it.each([RETIRED, RENAMED, DUPLICATE])('gives a live $kind v1Id the line db:check gives it', (entry) => {
    const detail = rule(check(dbWith([...LIVE, entry.v1Id]), entry), 'notLive').detail;
    expect(detail).toMatch(/^1 problem\(s\): /);
    const fromCheck = detail.replace(/^1 problem\(s\): /, '');
    const message = refusal(refsFor(entry), ndjsonWith(entry.v1Id));
    expect(message, 'a live reserved v1Id was not refused').toBeDefined();
    expect(message).toContain(`\n  - ${fromCheck}`);
    if (entry.kind !== 'retired') {
      expect(message).toContain(`move the item to ${entry.successor}`);
      expect(message).not.toContain('db:remove');
    }
  });

  it('passes when no reserved v1Id is live', () => {
    expect(refusal(refsFor(retired('sw:fixture-gone'), retired('report:fixture-x-2')), ndjsonWith('report:fixture-x', 'sw:fixture-kept'))).toBeUndefined();
  });

  it('passes with nothing reserved', () => {
    expect(refusal([], ndjsonWith('report:fixture-x'))).toBeUndefined();
  });

  it('passes when the directory holds no items.ndjson, as on a first import', () => {
    expect(refusal(refsFor(retired('report:fixture-x')), mkdtempSync(join(TMP, 'ndjson-empty-')))).toBeUndefined();
  });
});
