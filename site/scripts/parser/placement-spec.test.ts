/**
 * placement-spec.test.ts: the catalog's pinned copy of the placement spec's sub-area and
 * whitespace vocabulary, and the two blocks `taxonomy.json` serves from it.
 *
 * The committed copy is checked as committed, then each failure the loader guards is shown
 * firing on a copy built in a scratch directory with that one defect, and pinned so the defect
 * reaches the coverage checks rather than stopping at the pin. Every committed-copy assertion
 * reads its expectations from the copy itself, so none of the spec's counts is typed here.
 */

import { afterAll, describe, expect, it } from 'vitest';
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import {
  PLACEMENT_SPEC_DIR,
  V1_DRY_RUN_FILE,
  VOCABULARY_FILE,
  VOCABULARY_KEYS,
  extractVocabulary,
  loadPlacementSpecVocabulary,
} from './placement-spec';
import { buildSearchTerms } from './search-terms';
import { buildTaxonomyModel } from './taxonomy';
import { installCopy } from './vendor-placement-spec';

const committedText = readFileSync(join(PLACEMENT_SPEC_DIR, VOCABULARY_FILE), 'utf-8');
const committed = JSON.parse(committedText);
const committedPin = JSON.parse(readFileSync(join(PLACEMENT_SPEC_DIR, 'PIN.json'), 'utf-8'));
// The dry run is pinned beside the words, so every copy here carries the committed one unchanged.
const dryRunText = readFileSync(join(PLACEMENT_SPEC_DIR, V1_DRY_RUN_FILE), 'utf-8');

const scratch = mkdtempSync(join(tmpdir(), 'placement-spec-'));
afterAll(() => rmSync(scratch, { recursive: true, force: true }));
let copies = 0;

/** A pinned copy of the committed vocabulary with `mutate` applied; returns its directory. */
function copy(mutate: (v: typeof committed) => void = () => {}, opts: { repin?: boolean } = { repin: true }): string {
  const dir = join(scratch, `copy-${++copies}`);
  mkdirSync(dir);
  const v = structuredClone(committed);
  mutate(v);
  const text = `${JSON.stringify(v, null, 2)}\n`;
  writeFileSync(join(dir, VOCABULARY_FILE), text);
  writeFileSync(join(dir, V1_DRY_RUN_FILE), dryRunText);
  const sha = opts.repin ? createHash('sha256').update(text).digest('hex') : committedPin.files[VOCABULARY_FILE];
  writeFileSync(join(dir, 'PIN.json'), JSON.stringify({ ...committedPin, files: { ...committedPin.files, [VOCABULARY_FILE]: sha } }));
  return dir;
}

describe('the committed copy', () => {
  const vocab = loadPlacementSpecVocabulary();

  it('holds only the keys the catalog serves from', () => {
    expect(Object.keys(committed).sort()).toEqual([...VOCABULARY_KEYS].sort());
    expect(Object.keys(committed.search_terms)).toEqual(['terms']);
  });
  it('is copied without the spec\'s prose or any key it does not serve from', () => {
    const rules = { ...committed, rulings: ['x'], search_terms: { contract: 'x', note: 'x', terms: { a: ['b'] } } };
    const extract = extractVocabulary(rules);
    expect(Object.keys(extract).sort()).toEqual([...VOCABULARY_KEYS].sort());
    expect(extract.search_terms).toEqual({ terms: { a: ['b'] } });
    const { areas: _areas, ...short } = rules;
    expect(() => extractVocabulary(short)).toThrow(/have no areas/);
  });
  it('serves one record per sub-area and per whitespace record, and no other', () => {
    expect(Object.keys(vocab.subAreas).sort()).toEqual([...committed.sub_areas].sort());
    expect(Object.keys(vocab.whitespace).sort()).toEqual([...committed.whitespace_keys].sort());
  });
  it('serves each record the spec\'s own words and parent, the parent one of the spec\'s areas', () => {
    for (const [key, r] of [...Object.entries(vocab.subAreas), ...Object.entries(vocab.whitespace)]) {
      expect(r.terms, key).toEqual(committed.search_terms.terms[key]);
      expect(committed.areas, key).toContain(r.parent);
    }
  });
  it('matches its pin', () => {
    expect(createHash('sha256').update(committedText).digest('hex')).toBe(committedPin.files[VOCABULARY_FILE]);
  });
});

describe('what the loader refuses', () => {
  it('a copy edited after it was pinned', () => {
    const dir = copy((v) => { v.search_terms.terms[v.sub_areas[0]].push('hand edit'); }, { repin: false });
    expect(() => loadPlacementSpecVocabulary(dir)).toThrow(/no longer matches its pin/);
  });
  it.each([
    ['PIN.json cut short', 'PIN.json', () => '{ "sha": '],
    ['PIN.json with a short sha', 'PIN.json', (t: string) => JSON.stringify({ ...JSON.parse(t), sha: 'abc' })],
  ])('%s, naming the file', (_what, file, change) => {
    const path = join(copy(), file);
    writeFileSync(path, change(readFileSync(path, 'utf-8')));
    expect(() => loadPlacementSpecVocabulary(join(path, '..'))).toThrow(`placement-spec: ${path} failed to load: `);
  });
  it('a vocabulary that fails its schema, naming the file', () => {
    const dir = copy((v) => { v.sub_areas = 'none'; });
    expect(() => loadPlacementSpecVocabulary(dir)).toThrow(`placement-spec: ${join(dir, VOCABULARY_FILE)} failed to load: `);
  });
  it('the unchanged copy, re-pinned, as the other direction of each case below', () => {
    expect(() => loadPlacementSpecVocabulary(copy())).not.toThrow();
  });
  it.each([
    ['a sub-area with no word list', (v: typeof committed) => { delete v.search_terms.terms[v.sub_areas[0]]; }, /no word list for/],
    ['a whitespace record with no word list', (v: typeof committed) => { delete v.search_terms.terms[v.whitespace_keys[0]]; }, /no word list for/],
    ['a word list naming no record', (v: typeof committed) => { v.search_terms.terms['not-a-record'] = ['stray word']; }, /which name no sub-area or whitespace record/],
    ['a key that is both kinds', (v: typeof committed) => {
      const k = v.whitespace_keys[0];
      v.sub_areas.push(k);
      v.sub_area_parent[k] = v.whitespace_parent[k];
    }, /is both a sub-area and a whitespace record/],
    ['a sub-area with no parent', (v: typeof committed) => { delete v.sub_area_parent[v.sub_areas[0]]; }, /no parent for the sub-area/],
    // A key every object inherits has no parent of its own, so it must not pass as having one.
    ['a key named like a built-in, with no parent', (v: typeof committed) => {
      v.whitespace_keys.push('constructor');
      Object.defineProperty(v.search_terms.terms, 'constructor', { value: ['some word'], enumerable: true });
    }, /no parent for the whitespace record "constructor"/],
    ['a copy holding the spec\'s prose', (v: typeof committed) => { v.search_terms.contract = 'x'; }, /unrecognized_keys|Unrecognized key/],
    ['a whitespace parent that is not an area', (v: typeof committed) => { v.whitespace_parent[v.whitespace_keys[0]] = 'not-an-area'; }, /parent that is not a research area/],
    ['a word not in the contract\'s form', (v: typeof committed) => { v.search_terms.terms[v.sub_areas[0]].push('Mixed Case'); }, /not in the contract's form/],
    ['an empty word list', (v: typeof committed) => { v.search_terms.terms[v.whitespace_keys[0]] = []; }, /an empty word list/],
  ])('%s', (_what, mutate, message) => {
    expect(() => loadPlacementSpecVocabulary(copy(mutate))).toThrow(message);
  });
});

describe('the served searchTerms block', () => {
  const taxonomy = buildTaxonomyModel();

  it('serves both spec blocks, complete, beside the curated lists', () => {
    const terms = buildSearchTerms(taxonomy);
    const vocab = loadPlacementSpecVocabulary();
    expect(terms.subAreas).toEqual(vocab.subAreas);
    expect(terms.whitespace).toEqual(vocab.whitespace);
  });
  // The spec's lists are served under the catalog's contract, so a word listed twice as a
  // consumer reads it (here a word and its regular plural) fails as it would in search-terms.json.
  it('refuses a spec word list that repeats a word as a consumer reads it', () => {
    const dir = copy((v) => {
      const k = v.whitespace_keys[0];
      v.search_terms.terms[k].push('zzz widget', 'zzz widgets');
    });
    expect(() => buildSearchTerms(taxonomy, undefined, dir)).toThrow(
      /^placement-spec: the copy in [^]*whitespace\[".+"\]: repeated "zzz widgets"[^]*belong to the spec/);
  });

  it('keeps its hash for the same words re-pinned', () => {
    expect(buildSearchTerms(taxonomy, undefined, copy()).sha256).toBe(buildSearchTerms(taxonomy).sha256);
  });
  const reparent = (v: typeof committed, parents: Record<string, string>, key: string) => {
    parents[key] = v.areas.find((a: string) => a !== parents[key]);
  };
  it.each([
    ['a sub-area word', (v: typeof committed) => { v.search_terms.terms[v.sub_areas[0]].push('another word'); }],
    ['a whitespace word', (v: typeof committed) => { v.search_terms.terms[v.whitespace_keys[0]].push('another word'); }],
    ['a sub-area parent', (v: typeof committed) => reparent(v, v.sub_area_parent, v.sub_areas[0])],
    ['a whitespace parent', (v: typeof committed) => reparent(v, v.whitespace_parent, v.whitespace_keys[0])],
  ])('moves its hash when %s changes', (_what, mutate) => {
    expect(buildSearchTerms(taxonomy, undefined, copy(mutate)).sha256).not.toBe(buildSearchTerms(taxonomy).sha256);
  });
});

describe('installing a vendored copy', () => {
  const read = (dir: string) => [VOCABULARY_FILE, 'PIN.json'].map((f) => readFileSync(join(dir, f), 'utf-8'));
  const copyOf = (text: string) => ({
    files: { [VOCABULARY_FILE]: text, [V1_DRY_RUN_FILE]: dryRunText },
    pin: { ...committedPin, files: { ...committedPin.files, [VOCABULARY_FILE]: createHash('sha256').update(text).digest('hex') } },
  });

  it('replaces the copy with one the build accepts', () => {
    const target = copy();
    const v = structuredClone(committed);
    v.search_terms.terms[v.sub_areas[0]].push('zzz new word');
    const text = `${JSON.stringify(v, null, 2)}\n`;
    installCopy(copyOf(text), target);
    expect(read(target)[0]).toBe(text);
  });
  // The loader accepts a repeated word and only the vocabulary build refuses it, so checking a new
  // copy with the loader alone once let such a copy replace a good one.
  it('leaves the copy as it was when only the vocabulary build would refuse the new one', () => {
    const target = copy();
    const before = read(target);
    const v = structuredClone(committed);
    v.search_terms.terms[v.sub_areas[0]].push('zzz widget', 'zzz widgets');
    const text = `${JSON.stringify(v, null, 2)}\n`;
    expect(() => installCopy(copyOf(text), target)).toThrow(/repeated "zzz widgets"/);
    expect(read(target)).toEqual(before);
  });
});
