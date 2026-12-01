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
 * A species, or a group a record may name in its place (fish, crustacean, mollusk). A group's
 * taxa are the taxa that hold it, since a group need not be one taxon: fish is ray-finned and
 * cartilaginous fishes. A key is a value a dataset's `species` list carries; no query word is ever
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

/** Absolute path to the committed vocabulary, stable regardless of cwd. */
export const SPECIES_PATH: string = fileURLToPath(new URL('../db/species.json', import.meta.url));

const FileSchema = z.object({ species: SpeciesVocabularySchema }).strict();

/**
 * Load the vocabulary and check it.
 *
 * @throws If the file does not parse, an entry fails its schema, or a name or Taxonomy ID repeats.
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
  if (problems.length > 0) throw new Error(`species: ${path} is not a servable vocabulary:\n  - ${problems.join('\n  - ')}`);
  return species;
}
