/**
 * v1-dry-run.test.ts: the pinned copy of the placement spec's v1 dry run, which the subject half
 * of the id map is generated from, and the vendoring that writes it.
 *
 * The committed copy is checked as committed. Each refusal is then shown on a copy built in a
 * scratch directory with that one defect, pinned so it reaches the check rather than stopping at
 * the pin. Expectations are read from the committed copy, so none of the spec's keys or counts is
 * typed here; the fixture keys that are typed are made up.
 */

import { afterAll, describe, expect, it } from 'vitest';
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import {
  PINNED_FILES,
  PLACEMENT_SPEC_DIR,
  V1_DRY_RUN_FILE,
  VOCABULARY_FILE,
  extractV1DryRun,
  loadPlacementSpecVocabulary,
  loadV1DryRun,
} from './placement-spec';
import { KEY_FORM, OTHER_TARGET_TOKENS } from './subject-id-map-api';
import { buildCopy, installCopy, readSource } from './vendor-placement-spec';

const read = (dir: string, f: string) => readFileSync(join(dir, f), 'utf-8');
const sha256 = (data: string | Buffer) => createHash('sha256').update(data).digest('hex');
const json = (value: unknown) => `${JSON.stringify(value, null, 2)}\n`;

const vocabText = read(PLACEMENT_SPEC_DIR, VOCABULARY_FILE);
const vocab = JSON.parse(vocabText);
const dryText = read(PLACEMENT_SPEC_DIR, V1_DRY_RUN_FILE);
const dry = JSON.parse(dryText);
const pin = JSON.parse(read(PLACEMENT_SPEC_DIR, 'PIN.json'));

const scratch = mkdtempSync(join(tmpdir(), 'v1-dry-run-'));
afterAll(() => rmSync(scratch, { recursive: true, force: true }));
let dirs = 0;
const fresh = () => {
  const dir = join(scratch, `d-${++dirs}`);
  mkdirSync(dir);
  return dir;
};

/** A pinned copy: the committed words and the dry run with `mutate` applied, each hashed in its PIN. */
function copy(mutate: (d: typeof dry, v: typeof vocab) => void = () => {}, opts: { repin?: boolean } = { repin: true }): string {
  const dir = fresh();
  const d = structuredClone(dry);
  mutate(d, vocab);
  const text = json(d);
  writeFileSync(join(dir, VOCABULARY_FILE), vocabText);
  writeFileSync(join(dir, V1_DRY_RUN_FILE), text);
  const files = { ...pin.files, [V1_DRY_RUN_FILE]: opts.repin ? sha256(text) : pin.files[V1_DRY_RUN_FILE] };
  writeFileSync(join(dir, 'PIN.json'), json({ ...pin, files }));
  return dir;
}

/** Rules as the spec might write them: the committed copies, prose beside them, keys in another order. */
function rules(): Record<string, unknown> {
  const shuffle = (rows: Record<string, { v2_keys: string[]; other_targets: string[]; split: boolean }>) =>
    Object.fromEntries(Object.entries(rows).reverse().map(([k, r]) => [k, { split: r.split, other_targets: r.other_targets, v2_keys: r.v2_keys }]));
  // Cloned, so a case that changes its rules leaves the committed copy's objects as read.
  const d = structuredClone(dry);
  const v = structuredClone(vocab);
  return {
    spec_version: '0.0.0-fixture',
    rulings: [{ id: 'fixture', rule: 'prose the copy must not carry' }],
    v1_dry_run: { other_targets: d.other_targets, topics: shuffle(d.topics), areas: shuffle(d.areas) },
    ...v,
    search_terms: { contract: 'prose the copy must not carry', terms: v.search_terms.terms },
  };
}
const SHA = 'a'.repeat(40);

describe('the committed dry run', () => {
  const loaded = loadV1DryRun();

  it('loads, under the same pin as the words', () => {
    expect(loaded.pin).toEqual(loadPlacementSpecVocabulary().pin);
    expect(Object.keys(pin.files)).toEqual([...PINNED_FILES]);
    for (const f of PINNED_FILES) expect(sha256(read(PLACEMENT_SPEC_DIR, f)), f).toBe(pin.files[f]);
  });
  it('holds keys, targets and flags alone, every string in key form', () => {
    expect(Object.keys(dry)).toEqual(['areas', 'topics', 'other_targets']);
    for (const rows of [dry.areas, dry.topics]) {
      for (const [k, row] of Object.entries(rows) as [string, Record<string, unknown>][]) {
        expect(k).toMatch(KEY_FORM);
        expect(Object.keys(row), k).toEqual(['v2_keys', 'other_targets', 'split']);
        expect(typeof row.split, k).toBe('boolean');
        for (const s of [...(row.v2_keys as string[]), ...(row.other_targets as string[])]) expect(s, k).toMatch(KEY_FORM);
      }
    }
    for (const t of dry.other_targets) expect(OTHER_TARGET_TOKENS).toContain(t);
  });
  it('is what the extract gives from rules that write it in another order, beside prose', () => {
    expect(json(extractV1DryRun(rules()))).toBe(dryText);
  });
});

describe('extracting the dry run', () => {
  it('copies only the dry run, whatever else the rules hold', () => {
    expect(Object.keys(extractV1DryRun(rules()))).toEqual(['areas', 'topics', 'other_targets']);
  });
  const withDry = (change: (d: Record<string, unknown>) => void) => {
    const r = rules();
    change(r.v1_dry_run as Record<string, unknown>);
    return r;
  };
  const firstRow = (d: Record<string, unknown>) => Object.values(d.areas as Record<string, Record<string, unknown>>)[0]!;
  it.each([
    ['a key beside the three', (d: Record<string, unknown>) => { d.note = 'prose'; }],
    ['a field beside a row\'s three', (d: Record<string, unknown>) => { firstRow(d).reason = 'prose'; }],
    ['a target that is not a key', (d: Record<string, unknown>) => { (firstRow(d).v2_keys as string[]).push('Cell lines and more'); }],
    ['a split flag that is not true or false', (d: Record<string, unknown>) => { firstRow(d).split = 'yes'; }],
    ['a v1 key that is not a key', (d: Record<string, unknown>) => { (d.topics as Record<string, unknown>)['Not A Key'] = firstRow(d); }],
  ])('refuses %s rather than dropping it', (_what, change) => {
    expect(() => extractV1DryRun(withDry(change))).toThrow(/is not keys, targets and flags alone/);
  });
  it('refuses rules with no dry run', () => {
    const { v1_dry_run: _gone, ...r } = rules();
    expect(() => extractV1DryRun(r)).toThrow(/have no v1_dry_run/);
  });
});

describe('what the loader refuses', () => {
  it('the unchanged copy, re-pinned, as the other direction of each case below', () => {
    expect(() => loadV1DryRun(copy())).not.toThrow();
  });
  it('a dry run edited after it was pinned, naming the file', () => {
    const dir = copy((d) => { d.areas[Object.keys(d.areas)[0]!].split = !d.areas[Object.keys(d.areas)[0]!].split; }, { repin: false });
    expect(() => loadV1DryRun(dir)).toThrow(`placement-spec: ${join(dir, V1_DRY_RUN_FILE)} no longer matches its pin`);
    // The word-list loader reads the same pin, so parse refuses the edit too.
    expect(() => loadPlacementSpecVocabulary(dir)).toThrow(/no longer matches its pin/);
  });
  it('a pin that records no hash for the dry run', () => {
    const dir = copy();
    const { [V1_DRY_RUN_FILE]: _gone, ...files } = pin.files;
    writeFileSync(join(dir, 'PIN.json'), json({ ...pin, files }));
    expect(() => loadV1DryRun(dir)).toThrow(`placement-spec: ${join(dir, 'PIN.json')} failed to load: `);
  });
  it('a copy with no dry run, naming the file', () => {
    const dir = copy();
    rmSync(join(dir, V1_DRY_RUN_FILE));
    expect(() => loadV1DryRun(dir)).toThrow(`placement-spec: ${join(dir, V1_DRY_RUN_FILE)} cannot be read`);
  });

  type Row = { v2_keys: string[]; other_targets: string[]; split: boolean };
  /** The first row of `family` that `test` holds for, so each case starts from a row of the shape it needs. */
  const rowWhere = (d: Record<string, Record<string, Row>>, family: 'areas' | 'topics', test: (r: Row) => boolean): Row => {
    const row = Object.values(d[family]!).find(test);
    if (row === undefined) throw new Error(`fixture: no ${family} row of the shape this case needs`);
    return row;
  };
  const someSplit = (d: typeof dry) => rowWhere(d, 'topics', (r) => r.split);
  const someId = (d: typeof dry) => rowWhere(d, 'areas', (r) => !r.split);
  it.each([
    ['other_targets naming one twice', (d: typeof dry) => { d.other_targets.push(d.other_targets[0]); }, /other_targets lists "[a-z-]+" twice/],
    ['an other target the catalog cannot explain', (d: typeof dry) => {
      d.other_targets.push('elsewhere');
      someSplit(d).other_targets.push('elsewhere');
    }, /other_targets names "elsewhere", which the catalog has no explanation for/],
    ['a row naming an other target its block does not list', (d: typeof dry) => {
      const t = d.other_targets[0];
      d.other_targets = d.other_targets.filter((x: string) => x !== t);
    }, /names "[a-z-]+", which other_targets does not list/],
    ['a row naming a v2 key twice', (d: typeof dry) => {
      const r = rowWhere(d, 'topics', (x) => x.split && x.v2_keys.length > 0);
      r.v2_keys.push(r.v2_keys[0]!);
    }, /twice in v2_keys/],
    ['a row naming an other target twice', (d: typeof dry) => {
      const r = rowWhere(d, 'topics', (x) => x.other_targets.length > 0);
      r.other_targets.push(r.other_targets[0]!);
    }, /twice in other_targets/],
    ['a v2 key that is no area or sub-area', (d: typeof dry) => { someId(d).v2_keys = ['not-a-spec-key']; }, /names "not-a-spec-key", which is no research area or sub-area of the spec/],
    ['a v2 key that is a whitespace record', (d: typeof dry, v: typeof vocab) => { someId(d).v2_keys = [v.whitespace_keys[0]]; }, /names the whitespace record "[a-z-]+", which no item is placed on/],
    ['a row that is not split but names an other target', (d: typeof dry) => { someId(d).other_targets = [d.other_targets[0]]; }, /is not split but names other targets/],
    ['a row that is not split and names only an other target', (d: typeof dry) => {
      const r = someId(d);
      r.v2_keys = [];
      r.other_targets = [d.other_targets[0]];
    }, /is not split but names other targets/],
    ['a row that is not split and names nothing', (d: typeof dry) => { const r = someId(d); r.v2_keys = []; }, /names no target, and a v1 subject id has no retired form/],
    ['a split row that names nothing', (d: typeof dry) => { const r = someSplit(d); r.v2_keys = []; r.other_targets = []; }, /names no target, and a v1 subject id has no retired form/],
  ])('%s', (_what, mutate, message) => {
    expect(() => loadV1DryRun(copy(mutate))).toThrow(message);
  });

  // Not split, several keys: the spec's keys together are the whole answer. Today's dry run has
  // no such row, so a fixture makes one.
  it('a row that is not split and names several v2 keys, which it accepts', () => {
    let key = '';
    const dir = copy((d, v) => {
      const r = someId(d);
      key = Object.entries(d.areas as Record<string, Row>).find(([, x]) => x === r)![0];
      r.v2_keys = [v.areas[0], v.sub_areas[0]];
    });
    expect(loadV1DryRun(dir).areas[key]).toEqual({ v2_keys: [vocab.areas[0], vocab.sub_areas[0]], other_targets: [], split: false });
  });
});

describe('vendoring', () => {
  const bytes = Buffer.from(JSON.stringify(rules()));
  const DAY = '2001-02-03';

  it('builds the committed files from rules that hold them, each hashed in the pin', () => {
    const c = buildCopy(bytes, SHA, DAY, fresh());
    expect(c.files[VOCABULARY_FILE]).toBe(vocabText);
    expect(c.files[V1_DRY_RUN_FILE]).toBe(dryText);
    expect(c.pin).toEqual({
      sha: SHA,
      spec_version: '0.0.0-fixture',
      vendored_at: DAY,
      source: { path: pin.source.path, sha256: sha256(bytes) },
      files: { [VOCABULARY_FILE]: sha256(vocabText), [V1_DRY_RUN_FILE]: sha256(dryText) },
    });
  });
  it('installs both files and the pin, and a second run of the same commit and bytes rewrites nothing', () => {
    const target = fresh();
    const all = () => [...PINNED_FILES, 'PIN.json'].map((f) => read(target, f));
    installCopy(buildCopy(bytes, SHA, DAY, target), target);
    const first = all();
    expect(() => loadV1DryRun(target)).not.toThrow();
    expect(JSON.parse(read(target, 'PIN.json')).vendored_at).toBe(DAY);
    installCopy(buildCopy(bytes, SHA, '2009-09-09', target), target);
    expect(all()).toEqual(first);
  });
  it('records a new day for another commit, or other bytes at the same commit', () => {
    const target = fresh();
    installCopy(buildCopy(bytes, SHA, DAY, target), target);
    expect(buildCopy(bytes, 'b'.repeat(40), '2009-09-09', target).pin.vendored_at).toBe('2009-09-09');
    expect(buildCopy(Buffer.from(`${JSON.stringify(rules())}\n`), SHA, '2009-09-09', target).pin.vendored_at).toBe('2009-09-09');
  });
  it('leaves the copy as it was when the loader refuses the new dry run', () => {
    const target = fresh();
    installCopy(buildCopy(bytes, SHA, DAY, target), target);
    const before = [...PINNED_FILES, 'PIN.json'].map((f) => read(target, f));
    const r = rules();
    const d = r.v1_dry_run as { other_targets: string[] };
    d.other_targets = [...d.other_targets, 'elsewhere'];
    expect(() => installCopy(buildCopy(Buffer.from(JSON.stringify(r)), 'c'.repeat(40), DAY, target), target)).toThrow(/elsewhere/);
    expect([...PINNED_FILES, 'PIN.json'].map((f) => read(target, f))).toEqual(before);
  });

  it('reads a file whose sha256 is the one given, and gives the same copy as fetching the same bytes', () => {
    const path = join(fresh(), 'rules.json');
    writeFileSync(path, bytes);
    const fromFile = readSource(['--from-file', path, sha256(bytes), SHA]);
    const fetched = readSource(['fixture/spec', SHA], () => bytes);
    expect(fromFile).toEqual(fetched);
    const target = fresh();
    expect(buildCopy(fromFile.source, fromFile.sha, DAY, target)).toEqual(buildCopy(fetched.source, fetched.sha, DAY, target));
  });
  it('refuses a file whose sha256 is not the one given, naming both', () => {
    const path = join(fresh(), 'rules.json');
    writeFileSync(path, bytes);
    const wrong = 'f'.repeat(64);
    expect(() => readSource(['--from-file', path, wrong, SHA])).toThrow(`${path} has sha256 ${sha256(bytes)}, not the ${wrong} given; nothing was written`);
  });
  it.each([
    ['no arguments', []],
    ['a short commit sha', ['fixture/spec', 'abc']],
    ['a file with no hash', ['--from-file', '/x/rules.json', SHA]],
    ['a file with a short hash', ['--from-file', '/x/rules.json', 'abc', SHA]],
    ['an extra argument', ['fixture/spec', SHA, 'extra']],
  ])('refuses %s', (_what, argv) => {
    expect(() => readSource(argv, () => bytes)).toThrow(/spec:vendor: give the spec's <owner\/repo>/);
  });
});
