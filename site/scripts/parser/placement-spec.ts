/**
 * placement-spec.ts: the placement spec's sub-area and whitespace vocabulary, read from the
 * catalog's pinned copy, checked, and shaped as the two blocks `taxonomy.json` serves.
 *
 * The placement spec owns these words: CAAIL does not type them again. vendor-placement-spec.ts
 * copies the keys the catalog needs at a pinned commit into `placement-spec/vocabulary.json`,
 * beside a `PIN.json` that records the commit and the extract's sha256. This module refuses an
 * extract that no longer matches its pin, so the copy changes only by vendoring again.
 *
 * ## What is checked, in both directions
 *
 * Every sub-area and every whitespace record has a word list, and no word list names a key that is
 * neither; no key is both a sub-area and a whitespace record; every one names a parent, and every
 * parent is one of the spec's research areas; and every word is in the matching contract's form.
 * The spec's own build checks most of this too, but the copy is what the catalog serves, so it is
 * checked again here, where a consumer of `taxonomy.json` would otherwise meet the gap first.
 *
 * ## The served shape
 *
 * Two blocks side by side, each record keyed by the spec's bare key (the key is its label) as
 * `{ terms, parent }`, the parent one of the spec's areas. The two are always built together and
 * complete (tucca-cellag/caail-planning#397).
 */

import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { z } from 'zod';

import { SEARCH_TERM_FORM } from './types.js';

/** Where the pinned copy lives, stable regardless of cwd. */
export const PLACEMENT_SPEC_DIR: string = fileURLToPath(new URL('./placement-spec/', import.meta.url));

/**
 * The file in the spec's repository the extract is copied from. The repository itself is private
 * and deliberately not named in this public tree: it is recorded on tucca-cellag/caail-planning#397,
 * and spec:vendor is given it as an argument.
 */
export const SPEC_SOURCE = 'spec/placement/rules.json';

/** The extract's file name, the one file PIN.json hashes. */
export const VOCABULARY_FILE = 'vocabulary.json';

/** The keys of the spec's rules the extract holds, and nothing else. */
export const VOCABULARY_KEYS = [
  'areas',
  'sub_areas',
  'sub_area_parent',
  'whitespace_keys',
  'whitespace_parent',
  'search_terms',
] as const;

/**
 * The extract of the spec's rules, before any check. Of `search_terms` it takes the word lists
 * alone: the spec's prose beside them is served by nothing here, so it is not copied.
 */
export function extractVocabulary(rules: Record<string, unknown>): Record<string, unknown> {
  const missing = VOCABULARY_KEYS.filter((k) => !Object.hasOwn(rules, k));
  if (missing.length > 0) throw new Error(`placement-spec: the spec's rules have no ${missing.join(', ')}`);
  const { terms } = rules.search_terms as { terms?: unknown };
  return { ...Object.fromEntries(VOCABULARY_KEYS.map((k) => [k, rules[k]])), search_terms: { terms } };
}

const PinSchema = z
  .object({
    sha: z.string().regex(/^[0-9a-f]{40}$/),
    spec_version: z.string().min(1),
    vendored_at: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
    source: z.object({ path: z.literal(SPEC_SOURCE), sha256: z.string().regex(/^[0-9a-f]{64}$/) }).strict(),
    files: z.object({ [VOCABULARY_FILE]: z.string().regex(/^[0-9a-f]{64}$/) }).strict(),
  })
  .strict();
export type PlacementSpecPin = z.infer<typeof PinSchema>;

const VocabularySchema = z
  .object({
    areas: z.array(z.string().min(1)).min(1),
    sub_areas: z.array(z.string().min(1)),
    sub_area_parent: z.record(z.string(), z.string()),
    whitespace_keys: z.array(z.string().min(1)),
    whitespace_parent: z.record(z.string(), z.string()),
    search_terms: z.object({ terms: z.record(z.string(), z.array(z.string())) }).strict(),
  })
  .strict();

/** One served record: the spec's words for a sub-area or whitespace record, and its parent area. */
export interface SpecRecordWords {
  terms: string[];
  parent: string;
}

/** The two blocks `taxonomy.json` serves, each keyed by the spec's bare key, and the pin behind them. */
export interface PlacementSpecVocabulary {
  subAreas: Record<string, SpecRecordWords>;
  whitespace: Record<string, SpecRecordWords>;
  pin: PlacementSpecPin;
}

const sha256 = (text: string) => createHash('sha256').update(text).digest('hex');
const quoted = (keys: Iterable<string>) => [...keys].map((k) => `"${k}"`).join(', ');

/** Parse one file of the copy. The error names the file, which neither JSON.parse's nor zod's does. */
function parseFile<T>(path: string, text: string, schema: z.ZodType<T>): T {
  try {
    return schema.parse(JSON.parse(text));
  } catch (err) {
    throw new Error(`placement-spec: ${path} failed to load: ${err instanceof Error ? err.message : String(err)}`, { cause: err });
  }
}

/**
 * Load the pinned copy and build the two blocks.
 *
 * @throws If PIN.json or the extract fails its schema, if the extract's sha256 differs from its pin,
 *         or if any check in the header fails. Every failure names the directory and every problem.
 */
export function loadPlacementSpecVocabulary(dir: string = PLACEMENT_SPEC_DIR): PlacementSpecVocabulary {
  const pinPath = join(dir, 'PIN.json');
  const pin = parseFile(pinPath, readFileSync(pinPath, 'utf-8'), PinSchema);
  const text = readFileSync(join(dir, VOCABULARY_FILE), 'utf-8');
  const actual = sha256(text);
  if (actual !== pin.files[VOCABULARY_FILE]) {
    throw new Error(
      `placement-spec: ${join(dir, VOCABULARY_FILE)} no longer matches its pin (sha256 ${actual}, ` +
        `PIN.json records ${pin.files[VOCABULARY_FILE]}). The words belong to the spec: change them ` +
        `there and run \`pnpm --dir site spec:vendor <owner/repo> <sha>\` rather than editing the copy.`,
    );
  }
  const v = parseFile(join(dir, VOCABULARY_FILE), text, VocabularySchema);
  const problems: string[] = [];

  const subAreas = new Set(v.sub_areas);
  const whitespace = new Set(v.whitespace_keys);
  const areas = new Set(v.areas);
  const repeated = (list: string[]) => list.filter((k, i) => list.indexOf(k) !== i);
  if (repeated(v.sub_areas).length > 0) problems.push(`sub_areas lists ${quoted(repeated(v.sub_areas))} twice`);
  if (repeated(v.whitespace_keys).length > 0) problems.push(`whitespace_keys lists ${quoted(repeated(v.whitespace_keys))} twice`);
  const both = [...subAreas].filter((k) => whitespace.has(k));
  if (both.length > 0) problems.push(`${quoted(both)} is both a sub-area and a whitespace record`);

  const records = new Set([...subAreas, ...whitespace]);
  const worded = new Set(Object.keys(v.search_terms.terms));
  const unworded = [...records].filter((k) => !worded.has(k));
  const stray = [...worded].filter((k) => !records.has(k));
  if (unworded.length > 0) problems.push(`no word list for ${quoted(unworded)}`);
  if (stray.length > 0) problems.push(`word lists for ${quoted(stray)}, which name no sub-area or whitespace record`);

  for (const [what, keys, parents] of [
    ['sub-area', subAreas, v.sub_area_parent],
    ['whitespace record', whitespace, v.whitespace_parent],
  ] as const) {
    const orphans = [...keys].filter((k) => !Object.hasOwn(parents, k));
    const extra = Object.keys(parents).filter((k) => !keys.has(k));
    const badParent = Object.entries(parents).filter(([, p]) => !areas.has(p)).map(([k, p]) => `${k} → ${p}`);
    if (orphans.length > 0) problems.push(`no parent for the ${what} ${quoted(orphans)}`);
    if (extra.length > 0) problems.push(`a parent for ${quoted(extra)}, which is no ${what}`);
    if (badParent.length > 0) problems.push(`a ${what} parent that is not a research area: ${badParent.join(', ')}`);
  }

  for (const [key, terms] of Object.entries(v.search_terms.terms)) {
    if (terms.length === 0) problems.push(`an empty word list for "${key}"`);
    const bad = terms.filter((t) => !SEARCH_TERM_FORM.test(t));
    if (bad.length > 0) problems.push(`"${key}" has words not in the contract's form: ${bad.map((t) => JSON.stringify(t)).join(', ')}`);
  }

  if (problems.length > 0) {
    throw new Error(`placement-spec: ${dir} does not hold a servable vocabulary:\n  - ${problems.join('\n  - ')}`);
  }
  const block = (keys: Set<string>, parents: Record<string, string>) =>
    Object.fromEntries([...keys].sort().map((k) => [k, { terms: v.search_terms.terms[k], parent: parents[k] }]));
  return { subAreas: block(subAreas, v.sub_area_parent), whitespace: block(whitespace, v.whitespace_parent), pin };
}
