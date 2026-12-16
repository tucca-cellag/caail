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
 *
 * ## The v1 dry run
 *
 * The same pin also copies the spec's `v1_dry_run` into `placement-spec/v1-dry-run.json`: for each
 * v1 research-area key and topic slug, the spec's keys its items went to (`v2_keys`), the places
 * that are not one key (`other_targets`), and whether each item's own placement decides (`split`).
 * Keys, target names and the flag only, every string in key form, so no prose can ride along. It is
 * the input db:subject-map generates the subject half of the id map from (db/subject-id-map.ts);
 * `loadV1DryRun` reads it and checks it against the word-list copy beside it.
 */

import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { z } from 'zod';

import { KEY_FORM, OTHER_TARGET_TOKENS, type OtherTarget } from './subject-id-map-api.js';
import { SEARCH_TERM_FORM } from './types.js';

/** Where the pinned copy lives, stable regardless of cwd. */
export const PLACEMENT_SPEC_DIR: string = fileURLToPath(new URL('./placement-spec/', import.meta.url));

/**
 * The file in the spec's repository the extract is copied from. The repository itself is private
 * and deliberately not named in this public tree: it is recorded on tucca-cellag/caail-planning#397,
 * and spec:vendor is given it as an argument.
 */
export const SPEC_SOURCE = 'spec/placement/rules.json';

/** The word-list extract's file name. */
export const VOCABULARY_FILE = 'vocabulary.json';

/** The v1 dry run's file name (`loadV1DryRun`). */
export const V1_DRY_RUN_FILE = 'v1-dry-run.json';

/** The files one pin covers, both copied from the same commit, each hashed in PIN.json. */
export const PINNED_FILES = [VOCABULARY_FILE, V1_DRY_RUN_FILE] as const;
type PinnedFile = (typeof PINNED_FILES)[number];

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

/** The key in the spec's rules the dry-run copy is taken from. */
export const V1_DRY_RUN_KEY = 'v1_dry_run';

const Key = z.string().regex(KEY_FORM, 'not in key form');
const DryRunRowSchema = z.strictObject({ v2_keys: z.array(Key), other_targets: z.array(Key), split: z.boolean() });
const V1DryRunSchema = z.strictObject({
  areas: z.record(Key, DryRunRowSchema),
  topics: z.record(Key, DryRunRowSchema),
  other_targets: z.array(Key),
});
type DryRunRow = z.infer<typeof DryRunRowSchema>;

/** Code-unit order, the same on every machine, unlike `localeCompare`. */
const byCodeUnit = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

/**
 * The dry-run copy of the spec's rules: `v1_dry_run` as the schema above holds it, rows sorted by
 * key and each row's fields in one order, so the bytes do not depend on how the spec writes them.
 * Lists keep the spec's order. Anything else in the block (another key, another field of a row, a
 * string not in key form) is refused rather than dropped, so a change in the spec's shape stops the
 * copy instead of being trimmed away unseen.
 *
 * @throws If the rules have no `v1_dry_run`, or it does not fit the schema.
 */
export function extractV1DryRun(rules: Record<string, unknown>): Record<string, unknown> {
  if (!Object.hasOwn(rules, V1_DRY_RUN_KEY)) throw new Error(`placement-spec: the spec's rules have no ${V1_DRY_RUN_KEY}`);
  const parsed = V1DryRunSchema.safeParse(rules[V1_DRY_RUN_KEY]);
  if (!parsed.success) {
    throw new Error(`placement-spec: the spec's ${V1_DRY_RUN_KEY} is not keys, targets and flags alone: ${parsed.error.message}`);
  }
  const rows = (rec: Record<string, DryRunRow>) => Object.fromEntries(
    Object.keys(rec).sort(byCodeUnit).map((k) => {
      const { v2_keys, other_targets, split } = rec[k]!;
      return [k, { v2_keys, other_targets, split }];
    }),
  );
  const d = parsed.data;
  return { areas: rows(d.areas), topics: rows(d.topics), other_targets: d.other_targets };
}

const PinSchema = z
  .object({
    sha: z.string().regex(/^[0-9a-f]{40}$/),
    spec_version: z.string().min(1),
    vendored_at: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
    source: z.object({ path: z.literal(SPEC_SOURCE), sha256: z.string().regex(/^[0-9a-f]{64}$/) }).strict(),
    files: z.strictObject(
      Object.fromEntries(PINNED_FILES.map((f) => [f, z.string().regex(/^[0-9a-f]{64}$/)])) as Record<PinnedFile, z.ZodString>,
    ),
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
 * PIN.json and the text of every file it pins, each checked against its sha256, so either loader
 * refuses a copy any part of which was edited after it was pinned.
 *
 * @throws If PIN.json fails its schema, a pinned file cannot be read, or one no longer matches.
 */
function readPinned(dir: string): { pin: PlacementSpecPin; texts: Record<PinnedFile, string> } {
  const pinPath = join(dir, 'PIN.json');
  const pin = parseFile(pinPath, readFileSync(pinPath, 'utf-8'), PinSchema);
  const texts = {} as Record<PinnedFile, string>;
  for (const file of PINNED_FILES) {
    const path = join(dir, file);
    let text: string;
    try {
      text = readFileSync(path, 'utf-8');
    } catch (err) {
      throw new Error(`placement-spec: ${path} cannot be read: ${err instanceof Error ? err.message : String(err)}`, { cause: err });
    }
    const actual = sha256(text);
    if (actual !== pin.files[file]) {
      throw new Error(
        `placement-spec: ${path} no longer matches its pin (sha256 ${actual}, PIN.json records ` +
          `${pin.files[file]}). The copy belongs to the spec: change it there and run ` +
          `\`pnpm --dir site spec:vendor <owner/repo> <sha>\` rather than editing the copy.`,
      );
    }
    texts[file] = text;
  }
  return { pin, texts };
}

/**
 * Load the pinned copy and build the two blocks.
 *
 * @throws If PIN.json or the extract fails its schema, if a pinned file's sha256 differs from its
 *         pin, or if any check in the header fails. Every failure names the directory and every problem.
 */
export function loadPlacementSpecVocabulary(dir: string = PLACEMENT_SPEC_DIR): PlacementSpecVocabulary {
  const { pin, texts } = readPinned(dir);
  const v = parseFile(join(dir, VOCABULARY_FILE), texts[VOCABULARY_FILE], VocabularySchema);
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

/** One row of the dry run: where a v1 id's items went. */
export interface V1DryRunRow {
  v2_keys: string[];
  other_targets: OtherTarget[];
  split: boolean;
}

/** The dry run as `loadV1DryRun` returns it, checked, with the pin behind it. */
export interface V1DryRun {
  /** Each v1 research-area key, to its row. */
  areas: Record<string, V1DryRunRow>;
  /** Each v1 topic slug, to its row. */
  topics: Record<string, V1DryRunRow>;
  /** The other targets any row may name. */
  other_targets: OtherTarget[];
  pin: PlacementSpecPin;
}

/**
 * Load the pinned dry run and check it against itself and the word-list copy beside it, from the
 * same pin. Every problem is listed:
 *
 *   - the block's own list of other targets repeats one, or names one the catalog cannot explain
 *     (`OTHER_TARGETS` in subject-id-map-api.ts);
 *   - a row repeats a key or target, or names an other target its block does not list;
 *   - a row's v2 key is no research area or sub-area of the spec, or is a whitespace record, which
 *     no item is placed on;
 *   - a row that is not split names an other target, or no v2 key: such a row's v2 keys are the
 *     whole answer;
 *   - a row names no target at all. There is no retired form for a v1 subject id.
 *
 * Whether the rows cover the v1 ids the catalog served, both ways, is the generator's check
 * (db/subject-id-map.ts), since this module does not read the DB.
 *
 * @throws If any pinned file fails its pin or schema, or any check above fails.
 */
export function loadV1DryRun(dir: string = PLACEMENT_SPEC_DIR): V1DryRun {
  const { pin, texts } = readPinned(dir);
  const d = parseFile(join(dir, V1_DRY_RUN_FILE), texts[V1_DRY_RUN_FILE], V1DryRunSchema);
  const v = parseFile(join(dir, VOCABULARY_FILE), texts[VOCABULARY_FILE], VocabularySchema);
  const problems: string[] = [];
  const repeated = (list: string[]) => list.filter((k, i) => list.indexOf(k) !== i);

  const known = new Set<string>(OTHER_TARGET_TOKENS);
  const listed = new Set(d.other_targets);
  if (repeated(d.other_targets).length > 0) problems.push(`other_targets lists ${quoted(repeated(d.other_targets))} twice`);
  const unexplained = d.other_targets.filter((t) => !known.has(t));
  if (unexplained.length > 0) {
    problems.push(`other_targets names ${quoted(unexplained)}, which the catalog has no explanation for (OTHER_TARGETS)`);
  }

  const areas = new Set(v.areas);
  const subAreas = new Set(v.sub_areas);
  const whitespace = new Set(v.whitespace_keys);
  for (const [family, rows] of [['area', d.areas], ['topic', d.topics]] as const) {
    for (const [key, row] of Object.entries(rows)) {
      const at = `the v1 ${family} "${key}"`;
      for (const [field, list] of [['v2_keys', row.v2_keys], ['other_targets', row.other_targets]] as const) {
        if (repeated(list).length > 0) problems.push(`${at} lists ${quoted(repeated(list))} twice in ${field}`);
      }
      const offList = row.other_targets.filter((t) => !listed.has(t));
      if (offList.length > 0) problems.push(`${at} names ${quoted(offList)}, which other_targets does not list`);
      for (const k of row.v2_keys) {
        if (whitespace.has(k)) problems.push(`${at} names the whitespace record "${k}", which no item is placed on`);
        else if (!areas.has(k) && !subAreas.has(k)) problems.push(`${at} names "${k}", which is no research area or sub-area of the spec`);
      }
      // A row that is not split and names no other target names at least one v2 key once the
      // first test passes, so these two cover every shape a row may not take.
      if (row.v2_keys.length === 0 && row.other_targets.length === 0) {
        problems.push(`${at} names no target, and a v1 subject id has no retired form`);
      } else if (!row.split && row.other_targets.length > 0) {
        problems.push(`${at} is not split but names other targets: its v2 keys must be the whole answer`);
      }
    }
  }

  if (problems.length > 0) {
    throw new Error(`placement-spec: ${join(dir, V1_DRY_RUN_FILE)} does not hold a usable dry run:\n  - ${problems.join('\n  - ')}`);
  }
  const narrow = (rows: Record<string, DryRunRow>) => rows as Record<string, V1DryRunRow>;
  return { areas: narrow(d.areas), topics: narrow(d.topics), other_targets: d.other_targets as OtherTarget[], pin };
}
