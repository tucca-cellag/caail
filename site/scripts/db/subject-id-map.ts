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
 */

import { writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { importNdjson, REPO_ROOT, runsAsMain, type Db } from './lib.js';
import { loadV1DryRun, type V1DryRun, type V1DryRunRow } from '../parser/placement-spec.js';
import {
  compareSubjectEntries,
  SUBJECT_FAMILIES,
  SubjectEntrySchema,
  type SubjectEntry,
  type SubjectMapping,
} from '../parser/subject-id-map-api.js';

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
 * sorted as the file keeps them, and every way the two differ. Writes nothing.
 */
export function generateSubjectIdMap(dryRun: Pick<V1DryRun, 'areas' | 'topics'>, population: V1SubjectPopulation): { entries: SubjectEntry[]; problems: string[] } {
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
      if (!held.has(id)) problems.push(`the dry run maps the ${family} ${quoted(id)}, which is no v1 ${family}`);
    }
  }

  const topics = new Set(population.topics);
  const aliasNames = population.aliases.map((a) => a.alias);
  for (const name of new Set(aliasNames.filter((n, i) => aliasNames.indexOf(n) !== i))) problems.push(`the alias ${quoted(name)} is listed twice`);
  for (const { alias, topic } of population.aliases.filter((a, i) => aliasNames.indexOf(a.alias) === i)) {
    if (!topics.has(topic)) problems.push(`the alias ${quoted(alias)} follows ${quoted(topic)}, which is no v1 topic`);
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

/** How many entries of each family and kind, as the generator reports them. */
function tally(entries: readonly SubjectEntry[]): string {
  return SUBJECT_FAMILIES.map((f) => {
    const of = entries.filter((e) => e.family === f);
    const kinds = ['id', 'list', 'split'].map((k) => `${of.filter((e) => e.kind === k).length} ${k}`).join(', ');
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
