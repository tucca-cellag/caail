/**
 * species.ts: the species vocabulary, one entry per species a dataset names, keyed by its common
 * name (tucca-cellag/caail-planning#907).
 *
 * `site/scripts/db/species.json` (committed beside the other curator inputs) holds it. Each entry
 * carries the dataset page it belongs to, its NCBI Taxonomy taxa, its scientific names and its
 * common names, the names in the matching contract's form (search-terms.ts). It is served in
 * `datasets.json` as the `species` block, so a tool that searches for a species' datasets reads
 * the words from CAAIL rather than guessing them from a page's name.
 *
 * ## What an entry may be
 *
 * A species, or a group a record may name in its place (`SPECIES_GROUPS`). A group's
 * taxa are the taxa that hold it, since a group need not be one taxon: fish is ray-finned and
 * cartilaginous fishes. The groups are `SPECIES_GROUPS`. A key is a value a dataset's `species` list carries; no query word is ever
 * derived from it, since keys such as `murine-model` are not words a deposit uses.
 *
 * ## What is checked here
 *
 * Every name is in the contract's form and listed once; no name and no Taxonomy ID appears in two
 * entries, since a name shared by two species would search for both; and an entry has a scientific
 * or a common name. Which values the datasets carry, and that they match this vocabulary, is
 * `checkSpecies` in db/check.ts. Taxonomy IDs were read from NCBI Taxonomy; `pnpm parse` and
 * `build` never ask it.
 */

import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import { z } from 'zod';

import { SPECIES_PAGES } from './datasets.js';
import { speciesLabel } from '../../src/lib/species-filter.js';
import { SEARCH_TERM_FORM, SpeciesVocabularySchema, type SpeciesVocabulary } from './types.js';

/**
 * Parse a dataset's `species` JSON-array column. NULL or an absent key is none recorded. Anything but an
 * array of strings throws: `checkSpecies` refuses it, so reaching here with one means the NDJSON was
 * edited around the guard.
 */
export function parseSpeciesColumn(id: string, raw: string | null | undefined): string[] {
  if (raw === null || raw === undefined) return [];
  let list: unknown;
  try { list = JSON.parse(raw); } catch { throw new Error(`${id}: species is not JSON: ${raw}`); }
  if (!Array.isArray(list) || !list.every((v) => typeof v === 'string')) {
    throw new Error(`${id}: species is not a JSON array of strings: ${raw}`);
  }
  return list as string[];
}

/**
 * The groups a record may name in place of a species, each with the class page it is the whole of. A group has taxa
 * and words and no scientific name; `loadSpeciesVocabulary` holds both directions, so an entry written without its
 * scientific names is refused rather than read as a group.
 */
export const SPECIES_GROUPS: Readonly<Record<string, string>> = {
  crustacean: 'Crustaceans', fish: 'Fish', insect: 'Insects', mollusk: 'Molluscs',
};
export const isSpeciesGroup = (key: string): boolean => Object.prototype.hasOwnProperty.call(SPECIES_GROUPS, key);

/** One bar of the dashboard's dataset chart. */
export interface SpeciesBar {
  /** the vocabulary key its datasets are counted by */
  species: string;
  label: string;
  page: string;
  /** whether the bar is a whole page's group, so its link needs no filter */
  group: boolean;
}

/**
 * The bars of the dashboard's dataset chart, in page order: a page whose vocabulary has a group (Fish)
 * gets one bar for it, named after the page, and any other page one bar per species (cow, pig, ...),
 * so a class page does not hide which of its species has few datasets.
 */
export function speciesBars(vocabulary: SpeciesVocabulary): SpeciesBar[] {
  return SPECIES_PAGES.flatMap((page) => {
    const on = Object.entries(vocabulary).filter(([, e]) => e.page === page);
    const group = on.filter(([key]) => isSpeciesGroup(key));
    return (group.length > 0 ? group : on).map(([species]) => ({
      species, page, label: group.length > 0 ? page : speciesLabel(species), group: group.length > 0,
    }));
  });
}

/** Absolute path to the committed vocabulary, stable regardless of cwd. */
export const SPECIES_PATH: string = fileURLToPath(new URL('../db/species.json', import.meta.url));

const FileSchema = z.object({ species: SpeciesVocabularySchema }).strict();

/**
 * Load the vocabulary and check it.
 *
 * @throws If the file does not parse, an entry fails its schema, a name or Taxonomy ID repeats, or a key is another
 *         entry's name.
 *         Every failure names the file and every problem.
 */
export function loadSpeciesVocabulary(path: string = SPECIES_PATH): SpeciesVocabulary {
  let species: SpeciesVocabulary;
  try {
    species = FileSchema.parse(JSON.parse(readFileSync(path, 'utf-8'))).species;
  } catch (err) {
    throw new Error(`species: ${path} failed to load: ${err instanceof Error ? err.message : String(err)}`, { cause: err });
  }
  const problems: string[] = [];
  const nameOf = new Map<string, string>();
  const idOf = new Map<number, string>();
  for (const [key, entry] of Object.entries(species)) {
    if (!SEARCH_TERM_FORM.test(key)) problems.push(`"${key}" is not in the contract's form: lowercase ASCII words, spaces or hyphens`);
    if (entry.scientific.length + entry.common.length === 0) problems.push(`"${key}" has no scientific or common name`);
    if (isSpeciesGroup(key) && entry.page !== SPECIES_GROUPS[key]) problems.push(`"${key}" is the group of ${SPECIES_GROUPS[key]}, and its page is ${entry.page}`);
    if (isSpeciesGroup(key) && entry.scientific.length > 0) problems.push(`"${key}" is a group, and lists a scientific name`);
    if (!isSpeciesGroup(key) && entry.scientific.length === 0) problems.push(`"${key}" has no scientific name, and is not a group (SPECIES_GROUPS)`);
    const own = new Set<string>();
    for (const name of [...entry.scientific, ...entry.common]) {
      if (own.has(name)) problems.push(`"${key}" lists "${name}" twice`);
      own.add(name);
      const other = nameOf.get(name);
      if (other && other !== key) problems.push(`"${name}" is a name of both "${other}" and "${key}"`);
      nameOf.set(name, key);
    }
    for (const { id } of entry.taxa) {
      const other = idOf.get(id);
      if (other && other !== key) problems.push(`Taxonomy ID ${id} is in both "${other}" and "${key}"`);
      idOf.set(id, key);
    }
  }
  // A key is read as a name too (checkSpeciesPlace's word list), so one that is another entry's name would credit
  // that word to whichever entry came last. Most keys are also their own names, and so meet the check above.
  for (const key of Object.keys(species)) {
    const holder = nameOf.get(key);
    if (holder && holder !== key) problems.push(`"${key}" is a key, and a name of "${holder}"`);
  }
  if (problems.length > 0) throw new Error(`species: ${path} is not a servable vocabulary:\n  - ${problems.join('\n  - ')}`);
  return species;
}
