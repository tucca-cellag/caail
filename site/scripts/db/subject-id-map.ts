/**
 * subject-id-map.ts: the subject half of the id map, `site/db/subject-id-map.json`.
 *
 *   NODE_OPTIONS='--experimental-sqlite --no-warnings' pnpm --dir site db:subject-map
 *
 * Version 1 served three kinds of subject id: research-area keys, topic slugs, and catalog group
 * strings, each of which followed one topic (the DB's aliases). Version 2 places items by the
 * placement spec's areas and sub-areas, so each of those ids maps to the spec's keys. The spec
 * says how, in its v1 dry run, which the catalog vendors under its pin (placement-spec.ts). This
 * joins that dry run to the v1 ids the DB holds and writes one entry per id (the entry's shape is
 * subject-id-map-api.ts's). Nothing here is typed by hand.
 *
 * The file is separate from `site/db/id-map.json`, which records items rather than subjects and
 * has a writer of its own. This is the only writer of this one.
 *
 * ## Generated once, then the record
 *
 * It is a one-time map: the v1 subject ids leave the DB when version 2 takes over. So parse never
 * regenerates it, and each entry carries everything needed to read the v1 ids back out of the file
 * (`populationOf`), an alias the topic it followed included. The generator refuses, listing every
 * problem and writing nothing, when the dry run and the v1 ids differ in either direction: a v1 id
 * with no row, a row for an id that is no v1 id, an alias following a topic that is no v1 topic.
 *
 * ## What db:check holds it to
 *
 * Two rules, so that the one needing the v1 ids can change source without touching the other
 * (`checkSubjectIdMap`):
 *
 *   1. Derivation, which reads no DB: the map is exactly what the pinned dry run gives for the v1
 *      ids the map itself lists, byte for byte, and the dry run maps no id the map lacks.
 *   2. Coverage: the map lists every v1 area key, topic slug and alias a source holds, and no other,
 *      each alias following the same topic. Today the source is the DB. Once the frozen copy of the
 *      v1 API exists, its subject ids are a source too; when the v1 subject ids leave the DB, the DB
 *      stops being one, in the same change. The rule takes its source as an argument for that.
 *
 * A third rule covers the v1 ids the dry run does not: the matrix method rows v1 served. Each must
 * still be a method row in Taxonomy.md (`checkV1MethodLabels`), so a row renamed or retired comes
 * with a decision about what its v1 label maps to, rather than leaving the label to resolve to
 * nothing. The map holds no method entries: none is needed while every label is still a row.
 */

import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { z } from 'zod';

import type { CheckResult } from './check.js';
import { importNdjson, REPO_ROOT, runsAsMain, type Db } from './lib.js';
import { loadV1DryRun, type V1DryRun, type V1DryRunRow } from '../parser/placement-spec.js';
import {
  compareSubjectEntries,
  SUBJECT_FAMILIES,
  SUBJECT_KINDS,
  SubjectEntrySchema,
  type SubjectEntry,
  type SubjectMapping,
} from '../parser/subject-id-map-api.js';
import { buildTaxonomyModel } from '../parser/taxonomy.js';

/** The file's name, beside the NDJSON directory. */
export const SUBJECT_ID_MAP_FILE = 'subject-id-map.json';

/** The command that writes it. */
export const SUBJECT_ID_MAP_COMMAND = 'pnpm --dir site db:subject-map';

/** Where the checkout at `repoRoot` keeps the map. */
export const subjectIdMapPathOf = (repoRoot: string): string => join(repoRoot, 'site', 'db', SUBJECT_ID_MAP_FILE);

/** Where the checkout at `repoRoot` keeps the pinned spec copy. */
export const placementSpecDirOf = (repoRoot: string): string => join(repoRoot, 'site', 'scripts', 'parser', 'placement-spec');

/** The v1 subject ids, by family: what the map must cover. */
export interface V1SubjectPopulation {
  areas: string[];
  topics: string[];
  aliases: Array<{ alias: string; topic: string }>;
}

/** The v1 subject ids the DB holds: area keys, topic slugs, and each alias with the slug it follows. */
export function readDbSubjectPopulation(db: Db): V1SubjectPopulation {
  const column = <T>(sql: string) => db.prepare(sql).all() as T[];
  return {
    areas: column<{ key: string }>('SELECT key FROM areas ORDER BY key').map((r) => r.key),
    topics: column<{ slug: string }>('SELECT slug FROM topics ORDER BY slug').map((r) => r.slug),
    aliases: column<{ alias: string; topic_id: string }>('SELECT alias, topic_id FROM aliases ORDER BY alias')
      .map((r) => ({ alias: r.alias, topic: r.topic_id.startsWith('topic:') ? r.topic_id.slice('topic:'.length) : r.topic_id })),
  };
}

/** The v1 subject ids a map's entries cover, read back out of them. */
export function populationOf(entries: readonly SubjectEntry[]): V1SubjectPopulation {
  return {
    areas: entries.filter((e) => e.family === 'area').map((e) => e.v1Id),
    topics: entries.filter((e) => e.family === 'topic').map((e) => e.v1Id),
    aliases: entries.flatMap((e) => (e.family === 'alias' ? [{ alias: e.v1Id, topic: e.topic }] : [])),
  };
}

/**
 * What a row says: one key is an `id`, several keys a `list`, and a split row its keys and other
 * targets. loadV1DryRun has already refused a row that names nothing, or a row that is not split and
 * names an other target, so every row it returns is one of these.
 */
function mappingOf(row: V1DryRunRow): SubjectMapping {
  if (row.split) return { kind: 'split', v2Keys: [...row.v2_keys], otherTargets: [...row.other_targets] };
  return row.v2_keys.length === 1 ? { kind: 'id', v2Key: row.v2_keys[0]! } : { kind: 'list', v2Keys: [...row.v2_keys] };
}

const quoted = (s: string) => JSON.stringify(s);

/**
 * One entry per id in `population`, from the dry run's row for it (an alias from its topic's row),
 * sorted as the file keeps them, and every way the two differ. `listedBy` says where `population`
 * came from, for the message about an id the dry run maps and it lacks: the v1 ids themselves, or
 * the map's own entries. Writes nothing.
 */
export function generateSubjectIdMap(
  dryRun: Pick<V1DryRun, 'areas' | 'topics'>,
  population: V1SubjectPopulation,
  listedBy: 'v1' | 'map' = 'v1',
): { entries: SubjectEntry[]; problems: string[] } {
  const lacks = (family: string) => (listedBy === 'v1' ? `which is no v1 ${family}` : 'which the map has no entry for');
  const problems: string[] = [];
  const entries: SubjectEntry[] = [];
  const rowsFor = { area: dryRun.areas, topic: dryRun.topics } as const;
  const idsFor = { area: population.areas, topic: population.topics } as const;

  for (const family of ['area', 'topic'] as const) {
    const rows = rowsFor[family];
    const ids = idsFor[family];
    const repeated = ids.filter((id, i) => ids.indexOf(id) !== i);
    for (const id of new Set(repeated)) problems.push(`the v1 ${family} ${quoted(id)} is listed twice`);
    for (const id of new Set(ids)) {
      if (!Object.hasOwn(rows, id)) problems.push(`the v1 ${family} ${quoted(id)} has no row in the dry run`);
      else entries.push({ family, v1Id: id, ...mappingOf(rows[id]!) } as SubjectEntry);
    }
    const held = new Set(ids);
    for (const id of Object.keys(rows)) {
      if (!held.has(id)) problems.push(`the dry run maps the ${family} ${quoted(id)}, ${lacks(family)}`);
    }
  }

  const topics = new Set(population.topics);
  const aliasNames = population.aliases.map((a) => a.alias);
  for (const name of new Set(aliasNames.filter((n, i) => aliasNames.indexOf(n) !== i))) problems.push(`the alias ${quoted(name)} is listed twice`);
  for (const { alias, topic } of population.aliases.filter((a, i) => aliasNames.indexOf(a.alias) === i)) {
    if (!topics.has(topic)) problems.push(`the alias ${quoted(alias)} follows ${quoted(topic)}, ${lacks('topic')}`);
    else if (Object.hasOwn(dryRun.topics, topic)) entries.push({ family: 'alias', v1Id: alias, topic, ...mappingOf(dryRun.topics[topic]!) } as SubjectEntry);
  }

  for (const e of entries) {
    const parsed = SubjectEntrySchema.safeParse(e);
    if (!parsed.success) problems.push(`the v1 ${e.family} ${quoted(e.v1Id)} makes no valid entry: ${parsed.error.issues.map((i) => i.message).join('; ')}`);
  }
  return { entries: entries.sort(compareSubjectEntries), problems };
}

/** The file's text for `entries`: the one form the generator writes and db:check compares with. */
export function serializeSubjectIdMap(entries: readonly SubjectEntry[]): string {
  return `${JSON.stringify({ entries: [...entries].sort(compareSubjectEntries) }, null, 2)}\n`;
}

const SubjectIdMapFileSchema = z.strictObject({ entries: z.array(SubjectEntrySchema) });

/** The map's text and entries, or why it cannot be read as one. */
export function readSubjectIdMap(path: string): { text: string; entries: SubjectEntry[] } | { problem: string } {
  let text: string;
  try {
    text = readFileSync(path, 'utf-8');
  } catch (err) {
    return { problem: `${path} cannot be read (${(err as Error).message})` };
  }
  let data: unknown;
  try {
    data = JSON.parse(text);
  } catch (err) {
    return { problem: `${path} is not JSON (${(err as Error).message})` };
  }
  const parsed = SubjectIdMapFileSchema.safeParse(data);
  if (!parsed.success) {
    const issues = parsed.error.issues.slice(0, SHOWN).map((i) => `${i.path.join('.') || 'the file'}: ${i.message}`);
    const more = parsed.error.issues.length - issues.length;
    return { problem: `${path} does not hold { entries: [...] } of valid entries: ${issues.join('; ')}${more > 0 ? `, and ${more} more` : ''}` };
  }
  return { text, entries: parsed.data.entries };
}

/** The most ids one problem names, before saying how many more there are. */
const SHOWN = 10;
const named = (ids: readonly string[]): string =>
  ids.length <= SHOWN ? ids.join(', ') : `${ids.slice(0, SHOWN).join(', ')}, and ${ids.length - SHOWN} more`;
const keyOf = (e: Pick<SubjectEntry, 'family' | 'v1Id'>) => `${e.family} ${quoted(e.v1Id)}`;
/** An entry as text with its keys sorted, so two entries compare by content alone. */
const canonical = (e: SubjectEntry) => JSON.stringify(e, Object.keys(e).sort());

/**
 * Rule 1: how the map differs from what the pinned dry run gives for the v1 ids it lists. Reads no
 * DB: the ids come from the map's own entries.
 */
export function subjectMapDerivationProblems(map: { text: string; entries: SubjectEntry[] }, dryRun: Pick<V1DryRun, 'areas' | 'topics'>): string[] {
  const keys = map.entries.map(keyOf);
  const twice = [...new Set(keys.filter((k, i) => keys.indexOf(k) !== i))];
  const problems = twice.map((k) => `the ${k} has more than one entry`);
  const generated = generateSubjectIdMap(dryRun, populationOf(map.entries), 'map');
  problems.push(...generated.problems);
  if (map.text !== serializeSubjectIdMap(generated.entries)) {
    const want = new Map(generated.entries.map((e) => [keyOf(e), canonical(e)]));
    const differ = map.entries.filter((e) => want.has(keyOf(e)) && want.get(keyOf(e)) !== canonical(e)).map(keyOf);
    if (differ.length > 0) problems.push(`the dry run maps these otherwise: ${named(differ)}`);
    else if (problems.length === 0) problems.push('every entry is what the dry run gives, but not in the order or form the generator writes');
  }
  return problems;
}

/** Rule 2: how the ids the map lists differ, either way, from the ids `source` holds. */
export function subjectMapCoverageProblems(entries: readonly SubjectEntry[], population: V1SubjectPopulation, source: string): string[] {
  const listed = populationOf(entries);
  const problems: string[] = [];
  const families = [['area', listed.areas, population.areas], ['topic', listed.topics, population.topics],
    ['alias', listed.aliases.map((a) => a.alias), population.aliases.map((a) => a.alias)]] as const;
  for (const [family, inMap, inSource] of families) {
    const mapSet = new Set(inMap);
    const sourceSet = new Set(inSource);
    const missing = [...sourceSet].filter((id) => !mapSet.has(id)).sort().map(quoted);
    const extra = [...mapSet].filter((id) => !sourceSet.has(id)).sort().map(quoted);
    if (missing.length > 0) problems.push(`no entry for the v1 ${family} ${named(missing)}, which ${source} holds`);
    if (extra.length > 0) problems.push(`an entry for the ${family} ${named(extra)}, which ${source} does not hold`);
  }
  const followed = new Map(population.aliases.map((a) => [a.alias, a.topic]));
  const moved = listed.aliases
    .filter((a) => followed.has(a.alias) && followed.get(a.alias) !== a.topic)
    .map((a) => `${quoted(a.alias)} (the map: ${quoted(a.topic)}, ${source}: ${quoted(followed.get(a.alias)!)})`);
  if (moved.length > 0) problems.push(`aliases following another topic than in ${source}: ${named(moved)}`);
  return problems;
}

/** Rule 1's label, as db:check prints it. */
export const SUBJECT_MAP_DERIVED_LABEL =
  `subject id map: ${SUBJECT_ID_MAP_FILE} is what the pinned v1 dry run gives for the v1 ids it lists`;

/** Rule 2's label for one source of v1 ids. */
export const subjectMapCoverageLabel = (source: string): string =>
  `subject id map: ${SUBJECT_ID_MAP_FILE} lists every v1 area key, topic and alias ${source} holds, and no other`;

/** The source the v1 subject ids and method labels are read from today. */
export const DB_SOURCE = 'the DB';

const REGENERATE =
  `Run ${SUBJECT_ID_MAP_COMMAND} to regenerate it; it refuses, naming why, when the dry run itself ` +
  'does not cover the v1 ids, which only a change to the spec mends.';

/**
 * Rules 1 and 2 for the checkout at `repoRoot`, rule 2 with the DB as its source. Every problem is
 * reported, never thrown: an unreadable map or dry run fails the rule that needs it.
 */
export function checkSubjectIdMap(db: Db, repoRoot: string = REPO_ROOT): CheckResult[] {
  const map = readSubjectIdMap(subjectIdMapPathOf(repoRoot));
  let dryRun: V1DryRun | undefined;
  let dryProblem = '';
  try {
    dryRun = loadV1DryRun(placementSpecDirOf(repoRoot));
  } catch (err) {
    // `|| ` covers a throw that is not an Error and an Error with an empty message: with the
    // remedy now suppressible, an empty problem would fail the check and say nothing at all.
    dryProblem = (err as Error).message || 'the pinned dry run could not be loaded';
  }
  const result = (label: string, problems: string[], remedy = REGENERATE): CheckResult =>
    ({ label, ok: problems.length === 0, detail: problems.length === 0 ? '' : [problems.join('; '), remedy].filter(Boolean).join('. ') });
  // A dry run that will not load carries its own remedy and REGENERATE is the wrong one: main()
  // calls the same loader and throws the same error, so regenerating cannot mend a pin mismatch.
  // Gated on the dry run alone: a map that will not read AND a dry run that will not load is the
  // case where regenerating is most obviously useless, and an earlier form of this condition
  // excluded exactly that one by also requiring the map to be readable.
  // The ternary below tests `dryRun === undefined` directly rather than through this alias:
  // TypeScript narrows through an aliased condition only when it guards a const, a readonly
  // property or an un-modified parameter, and `dryRun` is a let assigned inside the try, so the
  // alias would leave `V1DryRun | undefined` reaching a parameter that wants a V1DryRun. Nothing
  // here would catch that: `typescript` is not a dependency of this project.
  const dryRunUnreadable = dryRun === undefined;
  const derivation = 'problem' in map ? [map.problem, ...(dryRunUnreadable ? [dryProblem] : [])]
    : dryRun === undefined ? [dryProblem]
      : subjectMapDerivationProblems(map, dryRun);
  const coverage = 'problem' in map ? [map.problem]
    : subjectMapCoverageProblems(map.entries, readDbSubjectPopulation(db), DB_SOURCE);
  // Both rules take the suppression: a map that will not read fails the coverage rule too, and
  // telling that reader to regenerate is as useless there as in the derivation rule.
  const remedy = dryRunUnreadable ? '' : REGENERATE;
  return [
    result(SUBJECT_MAP_DERIVED_LABEL, derivation, remedy),
    result(subjectMapCoverageLabel(DB_SOURCE), coverage, remedy),
  ];
}

/** The matrix method rows v1 served, as the DB holds them today. */
export function readDbV1MethodLabels(db: Db): string[] {
  return (db.prepare('SELECT label FROM methods ORDER BY ordinal').all() as { label: string }[]).map((r) => r.label);
}

/** Rule 3: each v1 method label that is not one of `methodRows`. */
export function v1MethodLabelProblems(labels: readonly string[], methodRows: ReadonlySet<string>): string[] {
  const gone = labels.filter((l) => !methodRows.has(l)).map(quoted);
  return gone.length === 0 ? [] : [`no longer a method row in Taxonomy.md: ${named(gone)}`];
}

/** Rule 3's label for one source of v1 method labels. */
export const v1MethodLabelsLabel = (source: string): string =>
  `v1 method labels: every matrix method row ${source} holds is still a method row in Taxonomy.md`;

/** Rule 3 for the checkout at `repoRoot`, with the DB as the source of the v1 labels. */
export function checkV1MethodLabels(db: Db, repoRoot: string = REPO_ROOT): CheckResult[] {
  const label = v1MethodLabelsLabel(DB_SOURCE);
  let rows: Set<string>;
  try {
    rows = new Set(Object.keys(buildTaxonomyModel(join(repoRoot, 'Taxonomy.md')).axes.method));
  } catch (err) {
    return [{ label, ok: false, detail: `Taxonomy.md cannot be read as a taxonomy: ${(err as Error).message}` }];
  }
  const problems = v1MethodLabelProblems(readDbV1MethodLabels(db), rows);
  return [{
    label,
    ok: problems.length === 0,
    detail: problems.length === 0 ? '' : `${problems.join('; ')}. Version 1 served each of these as a row, so ` +
      'renaming or retiring one needs a decision on what its v1 label maps to before the row changes.',
  }];
}

/** How many entries of each family and kind, as the generator reports them. */
function tally(entries: readonly SubjectEntry[]): string {
  return SUBJECT_FAMILIES.map((f) => {
    const of = entries.filter((e) => e.family === f);
    const kinds = SUBJECT_KINDS.map((k) => `${of.filter((e) => e.kind === k).length} ${k}`).join(', ');
    return `${of.length} ${f} (${kinds})`;
  }).join('; ');
}

function main(): void {
  const population = readDbSubjectPopulation(importNdjson());
  const { entries, problems } = generateSubjectIdMap(loadV1DryRun(), population);
  if (problems.length > 0) {
    throw new Error(`db:subject-map: the dry run and the v1 ids the DB holds differ, so nothing was written:\n  - ${problems.join('\n  - ')}`);
  }
  const path = subjectIdMapPathOf(REPO_ROOT);
  writeFileSync(path, serializeSubjectIdMap(entries));
  console.log(`db:subject-map wrote ${path}: ${tally(entries)}`);
}

if (runsAsMain(import.meta.url)) main();
