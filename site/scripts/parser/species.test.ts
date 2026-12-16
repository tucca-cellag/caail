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

import { SPECIES_PATH, isSpeciesGroup, loadSpeciesVocabulary, parseSpeciesColumn, speciesBars } from './species';
import { buildDatasetInventory } from './dataset-inventory';
import { buildDatasetsModel } from './datasets-entries';
import { checkSpecies, checkSpeciesPlace, SPECIES_LABEL, SPECIES_PLACE_LABEL, SPECIES_VOCABULARY_LABEL } from '../db/check';
import { importNdjson, REPO_ROOT } from '../db/lib';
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
    // Round 13 of #907's review: a key is read as a name too (checkSpeciesPlace's word list), so one that is another
    // entry's name credited that word to whichever entry came last. Most keys are their own names, and so were caught
    // above; these two are not.
    ['a key that is another entry\'s name', (s) => { s.cattle = s.pig; delete s.pig; }, /"cattle" is a key, and a name of "cow"/],
    ['a name that is another entry\'s key', (s) => { s.cow.common = [...s.cow.common, 'cho']; }, /"cho" is a key, and a name of "cow"/],
    ['a Taxonomy ID in two entries', (s) => { s[second].taxa = [s[first].taxa[0]]; }, /Taxonomy ID \d+ is in both/],
    ['an entry with no name', (s) => { s[first].scientific = []; s[first].common = []; }, /has no scientific or common name/],
    ['a species with no scientific name', (s) => { s.cow.scientific = []; }, /"cow" has no scientific name, and is not a group/],
    ['a group with a scientific name', (s) => { s.fish.scientific = ['actinopterygii']; }, /"fish" is a group, and lists a scientific name/],
    ['a group on another page', (s) => { s.fish.page = 'Mammals'; }, /"fish" is the group of Fish, and its page is Mammals/],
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
    // The list is open: these two animals are each named by one row about several, and have no entry yet.
    expect([...new Set(rows.flatMap((r) => r.species))].filter((s) => !known.has(s)).sort()).toEqual(['deer', 'goose']);
  });
  it('put a group before the species it holds', () => {
    for (const r of buildDatasetInventory().inventory) {
      const at = r.species.findIndex((k) => isSpeciesGroup(k));
      if (at !== -1) expect(at, r.id).toBe(0);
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
    // Two names the list is open to and the vocabulary does not hold, each named by one row about several animals.
    expect(rs.map((r) => r.warn)).toEqual([undefined, 'no entry in species.json for: goose (1 dataset(s)), deer (1 dataset(s)); add one so a search can ask for it']);
  });
  it.each([
    ['an edit to the file without a reseed', (d: Record<string, string[]>) => { d[some] = ['goat']; }, /run db:reseed-axes/],
    ['a dataset that does not exist', (d) => { d['ds:no-such-dataset'] = ['cow']; }, /not a dataset/],
    ['an empty list', (d) => { d[some] = []; }, /non-empty list/],
    ['a name listed twice', (d) => { d[some] = ['cow', 'cow']; }, /twice/],
    // Round 3 of the review: the filter reads a value as a key, so one with a capital or a "|" matched nothing or split.
    ['a value with a capital', (d) => { d[some] = ['Goose']; }, /"Goose" not in a species key's form/],
    ['a value holding the filter\'s separator', (d) => { d[some] = ['red deer|elk']; }, /"red deer\|elk" not in a species key's form/],
    ['a value with spaces around it', (d) => { d[some] = [' cow']; }, /" cow" not in a species key's form/],
  ] as [string, (d: Record<string, string[]>) => void, RegExp][])('refuses %s', (_what, mutate, message) => {
    const r = label(run(assignment(mutate)), SPECIES_LABEL);
    expect(r.ok).toBe(false);
    expect(r.detail).toMatch(message);
  });

  // Round 14 of the review: a db:remove whose export fails leaves the dataset in the NDJSON and its key gone from the
  // file, the order regenerate.ts chose. The refusal said only to reseed, which wipes the species the dataset holds.
  it('says to run an interrupted db:remove again when the file has lost a dataset\'s key', () => {
    const r = label(run(assignment((d) => { delete d[some]; })), SPECIES_LABEL);
    expect(r.ok).toBe(false);
    expect(r.detail).toContain(`${some}: stored species`);
    expect(r.detail).toMatch(/if a db:remove of it stopped before writing the NDJSON, run it again/);
  });
  // Round 15: the add-side twin. A db:add whose export fails leaves its key in the file and no dataset in the NDJSON;
  // deleting the key, as the refusal said, left the emitted Markdown row with nothing behind it.
  it('says to run an interrupted db:add again when the file names a dataset the NDJSON lacks', () => {
    const r = label(run(assignment((d) => { d['ds:no-such-dataset'] = ['cow']; })), SPECIES_LABEL);
    expect(r.ok).toBe(false);
    expect(r.detail).toMatch(/ds:no-such-dataset: .*if a db:add of it stopped before writing the NDJSON, run it again/);
  });

  // Round 4 of the review: a refused list was also compared with the column, and that message's advice
  // (db:reseed-axes) would have folded the refused list in.
  it('says nothing about the stored column for a list it refuses', () => {
    const r = label(run(assignment((d) => { d[some] = ['Goose']; })), SPECIES_LABEL);
    expect(r.ok).toBe(false);
    expect(r.detail).toMatch(/^1 problem\(s\): /);
    expect(r.detail).not.toMatch(/reseed/);
  });

  // The column and the file agree that there is none, which is what losing an item's species looks like.
  it.each(['dataset_rows', 'dataset_entries'])('refuses a class-page item with no species in %s', (table) => {
    const db0 = importNdjson();
    const id = (db0.prepare(`SELECT item_id FROM ${table} WHERE page='Mammals' LIMIT 1`).get() as { item_id: string }).item_id;
    db0.close();
    const rs = run(assignment((d) => { delete d[id]; }), undefined, (db) => db.exec(`UPDATE ${table} SET species=NULL WHERE item_id='${id}'`));
    const r = label(rs, SPECIES_LABEL);
    expect(r.ok).toBe(false);
    expect(r.detail).toMatch(new RegExp(`${id}: no species recorded, and it is on the class page Mammals`));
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
    // Round 17 of the review: with no vocabulary every listed value read as one it lacks, and the failure also said
    // to add an entry for cow, pig and every other species it already holds.
    expect(broken.warn).toBeUndefined();
    const stray = label(run(undefined, () => ({ ...loadSpeciesVocabulary(), cow: { ...loadSpeciesVocabulary().cow, page: 'Cattle' } })), SPECIES_VOCABULARY_LABEL);
    expect(stray.ok).toBe(false);
    expect(stray.detail).toMatch(/page "Cattle" is no dataset page/);
  });
});

describe('checkSpeciesPlace', () => {
  const run = (prepare: (db: ReturnType<typeof importNdjson>) => void = () => {}, vocabulary = () => loadSpeciesVocabulary()) => {
    const db = importNdjson();
    try { prepare(db); return checkSpeciesPlace(db, REPO_ROOT, vocabulary); } finally { db.close(); }
  };
  /** Change one row's Species cell (the fifth) and its recorded list. */
  const edit = (id: string, cell: string | null, species: string[] | null) => (db: ReturnType<typeof importNdjson>) => {
    const r = db.prepare('SELECT cells_json FROM dataset_rows WHERE item_id=?').get(id) as { cells_json: string };
    const cells = JSON.parse(r.cells_json) as string[];
    if (cell !== null) { expect(cells[4]).toMatch(/^\*/); cells[4] = cell; }
    db.prepare('UPDATE dataset_rows SET cells_json=? WHERE item_id=?').run(JSON.stringify(cells), id);
    if (species) db.prepare('UPDATE dataset_rows SET species=? WHERE item_id=?').run(JSON.stringify(species), id);
  };
  const one = (page: string, species: string) => {
    const db = importNdjson();
    try { return (db.prepare('SELECT item_id FROM dataset_rows WHERE page=? AND species=? LIMIT 1').get(page, species) as { item_id: string }).item_id; } finally { db.close(); }
  };

  it('passes the committed data', () => {
    const [r] = run();
    expect(r!.detail).toBe('0 problem(s): ');
    expect(r!.ok).toBe(true);
    expect(r!.label).toBe(SPECIES_PLACE_LABEL);
  });
  it('refuses a cell naming one animal beside a list naming another', () => {
    const id = one('Mammals', '["cow"]');
    const [r] = run(edit(id, '*Sus scrofa*', null));
    expect(r!.ok).toBe(false);
    expect(r!.detail).toContain(`${id}: its Species cell names pig, which its list lacks`);
    expect(r!.detail).toContain(`${id}: lists cow, which its Species cell (*Sus scrofa*) does not name`);
  });
  // Round 9 of the review: a scientific name written another way (`_Bos taurus_`, `*B. taurus*`) is not read, and the
  // refusal blamed the cell's content rather than its form. It stays refused, and now says which form is read.
  it('says which form a scientific name is read in when a cell writes it another way', () => {
    const id = one('Mammals', '["cow"]');
    for (const cell of ['_Bos taurus_', '*B. taurus*']) {
      const [r] = run(edit(id, cell, null));
      expect(r!.ok, cell).toBe(false);
      expect(r!.detail, cell).toContain(`${id}: lists cow, which its Species cell (${cell}) does not name (a scientific name is read only as *Genus species*)`);
    }
  });
  it('reads a common name in the cell, in both directions', () => {
    const id = one('Mammals', '["cow"]');
    expect(run(edit(id, '*Bos taurus*, pig', ['cow', 'pig']))[0]!.ok).toBe(true);
    expect(run(edit(id, '*Bos taurus*, pig', null))[0]!.detail).toContain(`${id}: its Species cell names pig, which its list lacks`);
    expect(run(edit(id, null, ['cow', 'pig']))[0]!.detail).toContain(`${id}: lists pig, which its Species cell (*Bos taurus*) does not name`);
    // A key is matched as whole words: "guinea-pig" is not a pig.
    expect(run(edit(id, '*Bos taurus*, guinea-pig', null))[0]!.ok).toBe(true);
  });
  // Round 2 of the review: only a name that was also the key was read, so "porcine" or "cattle" in a cell went unseen.
  it('reads every common name, not only the key, and the longest one first', () => {
    const id = one('Mammals', '["cow"]');
    expect(run(edit(id, '*Bos taurus*, porcine', null))[0]!.detail).toContain(`${id}: its Species cell names pig, which its list lacks`);
    expect(run(edit(id, 'cattle', null))[0]!.ok).toBe(true);
    expect(run(edit(id, 'cattle and swine', ['cow', 'pig']))[0]!.ok).toBe(true);
    const fish = one('Fish', '["fish","zebrafish"]');
    expect(run(edit(fish, 'zebra danio', null))[0]!.ok).toBe(true);
    expect(run(edit(fish, 'zebra danio, rainbow trout', null))[0]!.detail).toContain(`${fish}: its Species cell names rainbow trout, which its list lacks`);
    // A name inside a longer one is not read again: with a "guinea pig" entry, a guinea pig is not also a pig.
    const guineaPig = () => ({
      ...loadSpeciesVocabulary(),
      'guinea pig': { page: 'Mammals', taxa: [{ id: 10141, name: 'Cavia porcellus' }], scientific: ['cavia porcellus'], common: ['guinea pig'] },
    });
    expect(run(edit(id, '*Bos taurus*, guinea pig', ['cow', 'guinea pig']), guineaPig)[0]!.ok).toBe(true);
  });
  // Round 7 of the review: a name ending a longer phrase was read as that species, so "grass carp", which has no entry
  // of its own, was common carp (whose names include "carp"), and with no "guinea pig" entry a guinea pig was a pig.
  it('reads a name that ends a longer phrase only as showing a species the list holds', () => {
    const fish = one('Fish', '["fish","zebrafish"]');
    expect(run(edit(fish, '*Ctenopharyngodon idella* (grass carp)', ['fish', 'grass carp']))[0]!.ok).toBe(true);
    const id = one('Mammals', '["cow"]');
    expect(run(edit(id, '*Bos taurus*, guinea pig', null))[0]!.ok).toBe(true);
    // It still shows the cell names a species the list holds.
    expect(run(edit(id, '*Bos taurus*, Duroc pig', ['cow', 'pig']))[0]!.ok).toBe(true);
    // A joining word does not make a phrase: "cattle and swine" names two animals.
    expect(run(edit(id, 'cattle and swine', null))[0]!.detail).toContain(`${id}: its Species cell names pig, which its list lacks`);
  });
  // Round 7 of the review: the vocabulary was read with plain property access, so a value named like an Object
  // property ("constructor") counted as a species with an entry.
  it('reads only the vocabulary\'s own entries, so a value named like an Object property has none', () => {
    const id = one('Mammals', '["cow"]');
    expect(run(edit(id, '*Bos taurus*', ['cow', 'constructor']))[0]!.ok).toBe(true);
    expect(run(edit(id, '*Bos taurus*', ['constructor']))[0]!.detail).toContain('constructor has no entry in species.json yet');
  });
  // Round 4 of the review: a species new to species.json alone on a class page is refused, as CLAUDE.md says, and the
  // refusal has to say why; beside one of the page's own it is only warned about.
  it('refuses a list whose only species has no entry yet, saying to add it, and passes one beside a species of the page', () => {
    const id = one('Mammals', '["cow"]');
    const alone = run(edit(id, '*Oryctolagus cuniculus*', ['rabbit']))[0]!;
    expect(alone.ok).toBe(false);
    expect(alone.detail).toContain(`${id}: lists rabbit, none of them a species of Mammals, where it is; rabbit has no entry in species.json yet: add it, with its page, before a dataset lists only that`);
    expect(run(edit(id, '*Bos taurus*', ['cow', 'rabbit']))[0]!.ok).toBe(true);
    // A species of another page says nothing about entries.
    expect(run(edit(id, 'turkey', ['turkey']))[0]!.detail).not.toContain('no entry');
  });
  it('lets a row about several animals list those of other pages, beside one of its own', () => {
    const id = one('Mammals', '["cow"]');
    expect(run(edit(id, '*Bos taurus*, turkey', ['cow', 'turkey']))[0]!.ok).toBe(true);
    expect(run(edit(id, 'turkey', ['turkey']))[0]!.detail).toContain(`${id}: lists turkey, none of them a species of Mammals, where it is`);
  });
  it('refuses a list on a group\'s page that does not open with the group', () => {
    const id = one('Fish', '["fish","atlantic salmon"]');
    for (const list of [['atlantic salmon'], ['atlantic salmon', 'fish']]) {
      expect(run(edit(id, null, list))[0]!.detail, list.join()).toContain(`${id}: its list opens with atlantic salmon, and a dataset on Fish opens with fish`);
    }
  });
  it('refuses a list that names only the group beside a cell that names the species', () => {
    const id = one('Fish', '["fish","atlantic salmon"]');
    const [r] = run(edit(id, null, ['fish']));
    expect(r!.detail).toContain(`${id}: its Species cell names atlantic salmon, which its list lacks`);
  });
  it('refuses a list with no species of its own page, on a row and on a curated entry', () => {
    const id = one('Mammals', '["cow"]');
    expect(run(edit(id, '*Gallus gallus*', ['chicken']))[0]!.detail).toContain(`${id}: lists chicken, none of them a species of Mammals, where it is`);
    const [r] = run((db) => db.exec(`UPDATE dataset_entries SET species='["cow"]' WHERE item_id='ds:chickengtex-portal'`));
    expect(r!.detail).toContain('ds:chickengtex-portal: lists cow, none of them a species of Birds, where it is');
  });
  it('reads an old and a current name, and a subgenus, as the one species they are', () => {
    const id = one('Crustaceans', '["crustacean","pacific white shrimp"]');
    for (const cell of ['*Litopenaeus vannamei*', '*Penaeus vannamei*', '*Penaeus (Litopenaeus) vannamei*']) {
      expect(run(edit(id, cell, null))[0]!.ok, cell).toBe(true);
    }
  });
  it('passes a name the vocabulary lacks, which checkSpecies warns about', () => {
    const id = one('Fish', '["fish"]');
    expect(run(edit(id, '*Nova species*', ['fish', 'new fish']))[0]!.ok).toBe(true);
  });
  it('leaves an unloadable vocabulary to checkSpecies, which fails on it', () => {
    expect(run(undefined, () => { throw new Error('species.json is broken'); })).toEqual([]);
  });
});

describe('speciesBars', () => {
  it('has one bar per land animal and one per group, each on its own page', () => {
    const vocabulary = loadSpeciesVocabulary();
    const bars = speciesBars(vocabulary);
    expect(bars.filter((b) => b.group).map((b) => [b.species, b.label])).toEqual(
      [['crustacean', 'Crustaceans'], ['fish', 'Fish'], ['insect', 'Insects'], ['mollusk', 'Molluscs']]);
    expect(bars.filter((b) => !b.group).map((b) => b.species)).toEqual(['chicken', 'duck', 'turkey', 'cow', 'goat', 'pig', 'sheep']);
    for (const b of bars) {
      expect(vocabulary[b.species]!.page, b.species).toBe(b.page);
      expect(isSpeciesGroup(b.species), b.species).toBe(b.group);
    }
  });
});

// Nothing above writes outside the scratch directory.
process.on('exit', () => rmSync(scratch, { recursive: true, force: true }));
