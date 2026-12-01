/**
 * species.test.ts: the species vocabulary (species.ts), the `species` column it serves, and the
 * `db:check` guard (checkSpecies in db/check.ts) that holds the column to its input file.
 *
 * The committed vocabulary is checked as committed, then each refusal is shown firing on a copy
 * with one defect, and the unchanged copy passing beside it.
 */

import { describe, expect, it } from 'vitest';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { SPECIES_PATH, loadSpeciesVocabulary, parseSpeciesColumn } from './species';
import { buildDatasetInventory } from './dataset-inventory';
import { buildDatasetsModel } from './datasets-entries';
import { checkSpecies, SPECIES_LABEL, SPECIES_VOCABULARY_LABEL } from '../db/check';
import { importNdjson } from '../db/lib';
import { DATASET_SPECIES_PATH, seedSpecies } from '../db/seed';

const committed = JSON.parse(readFileSync(SPECIES_PATH, 'utf-8')) as { species: Record<string, any> };
const scratch = mkdtempSync(join(tmpdir(), 'species-'));
let copies = 0;

/** A copy of the vocabulary with `mutate` applied; returns its path. */
function copy(mutate: (species: Record<string, any>) => void = () => {}): string {
  const v = structuredClone(committed);
  mutate(v.species);
  const path = join(scratch, `species-${++copies}.json`);
  writeFileSync(path, JSON.stringify(v));
  return path;
}

describe('loadSpeciesVocabulary', () => {
  it('loads the committed vocabulary', () => {
    expect(Object.keys(loadSpeciesVocabulary())).toEqual(Object.keys(committed.species));
  });

  it('accepts an unchanged copy, as the other direction of each refusal below', () => {
    expect(() => loadSpeciesVocabulary(copy())).not.toThrow();
  });

  const first = Object.keys(committed.species)[0];
  const second = Object.keys(committed.species)[1];
  it.each([
    ['a key not in the contract\'s form', (s: Record<string, any>) => { s['Mixed Case'] = s[first]; delete s[first]; }, /"Mixed Case" is not in the contract's form/],
    ['a name not in the contract\'s form', (s) => { s[first].common = ['Mixed Case']; }, /failed to load/],
    ['a name listed twice', (s) => { s[first].common = [s[first].common[0], s[first].common[0]]; }, /lists ".+" twice/],
    ['a name in two entries', (s) => { s[second].common = [...s[second].common, s[first].scientific[0] ?? s[first].common[0]]; }, /is a name of both/],
    ['a Taxonomy ID in two entries', (s) => { s[second].taxa = [s[first].taxa[0]]; }, /Taxonomy ID \d+ is in both/],
    ['an entry with no name', (s) => { s[first].scientific = []; s[first].common = []; }, /has no scientific or common name/],
    ['an entry with no taxon', (s) => { s[first].taxa = []; }, /failed to load/],
    ['an unknown field', (s) => { s[first].extra = true; }, /failed to load/],
  ] as [string, (s: Record<string, any>) => void, RegExp][])('refuses %s', (_what, mutate, message) => {
    expect(() => loadSpeciesVocabulary(copy(mutate))).toThrow(message);
  });

  it('names the file when it is not JSON', () => {
    const path = join(scratch, 'cut.json');
    writeFileSync(path, '{ "species": ');
    expect(() => loadSpeciesVocabulary(path)).toThrow(`species: ${path} failed to load: `);
  });

  // The old and current names of one species are one entry, so one filter value holds both.
  it('holds the two species CAAIL records under two names, each under one entry', () => {
    const v = loadSpeciesVocabulary();
    const keyOf = (name: string) => Object.entries(v).find(([, e]) => e.scientific.includes(name))?.[0];
    expect(keyOf('litopenaeus vannamei')).toBe(keyOf('penaeus vannamei'));
    expect(keyOf('marsupenaeus japonicus')).toBe(keyOf('penaeus japonicus'));
  });
});

describe('parseSpeciesColumn', () => {
  it('reads a list, and none for a null or absent column', () => {
    expect(parseSpeciesColumn('ds:x', '["fish","atlantic salmon"]')).toEqual(['fish', 'atlantic salmon']);
    expect(parseSpeciesColumn('ds:x', null)).toEqual([]);
    expect(parseSpeciesColumn('ds:x', undefined)).toEqual([]);
  });
  it.each(['not json', '"fish"', '[1]'])('throws on %s, naming the id', (raw) => {
    expect(() => parseSpeciesColumn('ds:x', raw)).toThrow(/ds:x: species is not/);
  });
});

describe('the served datasets', () => {
  it('give every inventory row a species the vocabulary holds', () => {
    const known = new Set(Object.keys(loadSpeciesVocabulary()));
    const rows = buildDatasetInventory().inventory;
    expect(rows.filter((r) => r.species.length === 0).map((r) => r.id)).toEqual([]);
    expect([...new Set(rows.flatMap((r) => r.species))].filter((s) => !known.has(s))).toEqual([]);
  });
  it('put a group before the species it holds', () => {
    const group = new Set(['fish', 'crustacean', 'mollusk']);
    for (const r of buildDatasetInventory().inventory) {
      if (r.species.length > 1) expect(group.has(r.species[0]), r.id).toBe(true);
    }
  });
  it('serve the curated entries\' species too', () => {
    const entries = buildDatasetsModel().entries;
    expect(entries.filter((e) => e.species.length > 0).length).toBeGreaterThan(0);
    expect(entries.find((e) => e.name.includes('Mouse-Genecorpus'))?.species).toEqual(['murine-model']);
  });
});

describe('seedSpecies', () => {
  // The committed NDJSON is already folded, so a fold that skipped a table would leave every other test green.
  it('fills the column of both tables from the file, and nothing it does not name', () => {
    const db = importNdjson();
    try {
      const count = (t: string) => (db.prepare(`SELECT COUNT(*) n FROM ${t} WHERE species IS NOT NULL`).get() as { n: number }).n;
      const [rows, entries] = [count('dataset_rows'), count('dataset_entries')];
      db.exec('UPDATE dataset_rows SET species=NULL; UPDATE dataset_entries SET species=NULL;');
      const { rows: filled } = seedSpecies(db);
      expect([count('dataset_rows'), count('dataset_entries'), filled]).toEqual([rows, entries, rows + entries]);
      expect(rows).toBeGreaterThan(0);
      expect(entries).toBeGreaterThan(0);
    } finally { db.close(); }
  });
});

describe('checkSpecies', () => {
  const run = (path: string = DATASET_SPECIES_PATH, vocabulary = () => loadSpeciesVocabulary(), prepare: (db: ReturnType<typeof importNdjson>) => void = () => {}) => {
    const db = importNdjson();
    try { prepare(db); return checkSpecies(db, path, vocabulary); } finally { db.close(); }
  };
  const label = (rs: ReturnType<typeof run>, l: string) => rs.find((r) => r.label === l)!;

  /** The committed assignment with `mutate` applied, in a file of its own. */
  function assignment(mutate: (d: Record<string, string[]>) => void): string {
    const d = JSON.parse(readFileSync(DATASET_SPECIES_PATH, 'utf-8'));
    mutate(d.datasets);
    const path = join(scratch, `assignment-${++copies}.json`);
    writeFileSync(path, JSON.stringify(d));
    return path;
  }
  const some = Object.keys(JSON.parse(readFileSync(DATASET_SPECIES_PATH, 'utf-8')).datasets)[0];

  it('passes the committed data', () => {
    const rs = run();
    expect(rs.map((r) => r.ok)).toEqual([true, true]);
    expect(rs.every((r) => r.warn === undefined)).toBe(true);
  });
  it.each([
    ['an edit to the file without a reseed', (d: Record<string, string[]>) => { d[some] = ['goat']; }, /run db:reseed-axes/],
    ['a dataset that does not exist', (d) => { d['ds:no-such-dataset'] = ['cow']; }, /not a dataset/],
    ['an empty list', (d) => { d[some] = []; }, /non-empty list/],
    ['a name listed twice', (d) => { d[some] = ['cow', 'cow']; }, /twice/],
  ] as [string, (d: Record<string, string[]>) => void, RegExp][])('refuses %s', (_what, mutate, message) => {
    const r = label(run(assignment(mutate)), SPECIES_LABEL);
    expect(r.ok).toBe(false);
    expect(r.detail).toMatch(message);
  });

  // The column and the file agree that there is none, which is what losing an item's species looks like.
  it.each(['dataset_rows', 'dataset_entries'])('refuses a species-page item with no species in %s', (table) => {
    const db0 = importNdjson();
    const id = (db0.prepare(`SELECT item_id FROM ${table} WHERE page='Cow' LIMIT 1`).get() as { item_id: string }).item_id;
    db0.close();
    const rs = run(assignment((d) => { delete d[id]; }), undefined, (db) => db.exec(`UPDATE ${table} SET species=NULL WHERE item_id='${id}'`));
    const r = label(rs, SPECIES_LABEL);
    expect(r.ok).toBe(false);
    expect(r.detail).toMatch(new RegExp(`${id}: no species recorded, and it is on the species page Cow`));
  });

  // #894: a name new to the vocabulary is a prompt to add one, and never a refusal.
  it('warns on a name the vocabulary lacks, and passes', () => {
    const vocabulary = () => { const v = { ...loadSpeciesVocabulary() }; delete (v as Record<string, unknown>).cow; return v; };
    const rs = run(undefined, vocabulary);
    expect(label(rs, SPECIES_VOCABULARY_LABEL).ok).toBe(true);
    expect(label(rs, SPECIES_VOCABULARY_LABEL).warn).toMatch(/no entry in species\.json for: cow \(\d+ dataset/);
  });
  it('fails when the vocabulary cannot be loaded, or names a page that is not a dataset page', () => {
    const broken = label(run(undefined, () => { throw new Error('species.json is broken'); }), SPECIES_VOCABULARY_LABEL);
    expect(broken.ok).toBe(false);
    expect(broken.detail).toMatch(/species\.json is broken/);
    const stray = label(run(undefined, () => ({ ...loadSpeciesVocabulary(), cow: { ...loadSpeciesVocabulary().cow, page: 'Cattle' } })), SPECIES_VOCABULARY_LABEL);
    expect(stray.ok).toBe(false);
    expect(stray.detail).toMatch(/page "Cattle" is no dataset page/);
  });
});

// Nothing above writes outside the scratch directory.
process.on('exit', () => rmSync(scratch, { recursive: true, force: true }));
