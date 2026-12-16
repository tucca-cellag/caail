/**
 * frozen-v1-ids.ts: the item ids the frozen copy of the v1 agent API serves, read by v1's own
 * shape, for db:check's rule that each one still resolves (`checkFrozenV1Ids` in check.ts).
 *
 * At v2's launch the last v1 API files are copied into `site/public/api/v1/` (frozen-api.ts) and
 * served from there unchanged, so every id in them is one a consumer may have recorded. db:check
 * refuses any of them that resolves neither as a live item (the registry, `items.ndjson`) nor as a
 * v1Id of the id map (id-map.ts), whatever its kind. db:remove runs db:check's rules before it
 * writes, so from the freeze on, an item the frozen copy serves cannot leave without an entry
 * saying what became of its id.
 *
 * That is all the rule covers. Until the copy exists it has nothing to read and passes, so an
 * item the live v1 API serves can be removed with no entry. An id that left before the freeze is
 * in the map only if whatever writes the map recorded it, and nothing here checks that it was.
 *
 * ## Which ids
 *
 * Item ids, in every field of the v1 files that carries one (`V1_ID_FIELDS`), whatever form the
 * field writes it in: a bare paper number, a whole id, a slug under a list named for its type, or
 * a slug beside a `kind`. Each is turned into its item id with `itemIdOf`, so the prefixes come
 * from `ITEM_PREFIX` and none is spelled here. The families read are `V1_CHECKED_FAMILIES`.
 *
 * v1's id-map.json is read too, when the copy holds it: each entry's `v1Id`, and its `successor`
 * where it has one, are ids v1 served, so a consumer may have recorded either. A copy from a tag
 * cut before v1 served the map holds no id-map.json (`V1_OPTIONAL_FILES`), and a map can list no
 * entry when the tag is cut, so neither field is `required`.
 *
 * v1 also serves subject ids, `V1_UNCHECKED_FAMILIES`, which this does not read: they are mapped
 * by a later change. To read one, add its fields to `V1_ID_FIELDS` (with a form that turns a
 * value into the id the registry or the map holds) and move it from one list to the other;
 * frozen-v1-ids.test.ts holds both lists.
 *
 * ## Read by v1's shape, which is fixed
 *
 * The copy never changes, so its shape is written out here rather than read from today's schemas
 * or `TOPIC_CONTENT_TYPES`, which move with v2. Reading fails closed. Each of these is a problem
 * naming where it is, and any problem fails the rule, so a shape the reader does not know never
 * reads as a pass:
 *
 *   - `v1/` itself, when it cannot be looked at or listed (no permission, say), as one problem;
 *   - a file the reader expects that is missing (other than one of `V1_OPTIONAL_FILES`), cannot
 *     be read, or is not JSON;
 *   - a key it expects that is missing, or a list or an object where it expects the other;
 *   - a value that is not of the form its field writes (a string where v1 wrote a paper number,
 *     a `sw:` id in a list of datasets, a `kind` v1 never wrote);
 *   - a field that yields no id, where v1 always served some (`required`);
 *   - a key v1 never wrote in an object whose keys it fixed (`CLOSED_OBJECTS`): a topic index
 *     entry, whose five lists are each a family of ids, and id-map.json and its entries, whose
 *     purpose is to carry ids, since an unknown key in any of them could carry ids no field reads;
 *   - a file or directory in the copy that the reader does not know, since it could carry ids,
 *     and a name it knows that is not a regular file, said once as that rather than as missing.
 *
 * No `v1/` at all (ENOENT) is no copy, and so nothing to check, as `verifyFrozenApi` treats it;
 * any other error looking at it is the first problem above, so the rule fails rather than passing
 * or throwing. Whether the copy is byte for byte what its FROZEN.json records is `pnpm parse`'s
 * check (verifyFrozenApi), and whether that is what the tag holds is `api:check-frozen`'s; this
 * reads what is on disk.
 *
 * Reads only.
 */

import { type Dirent, lstatSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

import { FROZEN_API_DIR, FROZEN_MANIFEST } from '../parser/frozen-api.js';
import { isItemId, ITEM_PREFIX, itemIdOf, itemTypeOf, type ItemType } from './item-ids.js';

/**
 * The id families the rule reads: the item types whose ids v1 serves. frozen-v1-ids.test.ts holds
 * this equal to the families `V1_ID_FIELDS` reads.
 */
export const V1_CHECKED_FAMILIES: readonly ItemType[] = ['paper', 'software', 'database', 'dataset', 'report'];

/**
 * The id families v1 also serves that the rule does not read yet: subject ids, mapped by a later
 * change. A topic is an item type too, but its id is a subject id, so it is here and not above.
 */
export const V1_UNCHECKED_FAMILIES = ['topic slug', 'area key', 'alias', 'method label'] as const;

/** The v1 files that carry no item id: the manifest, the definitions and the OpenAPI document. */
export const V1_FILES_WITHOUT_ITEM_IDS: readonly string[] = ['index.json', 'taxonomy.json', 'openapi.json'];

/** v1's id map, read when the copy holds it. */
const ID_MAP = 'id-map.json';

/**
 * The v1 files a copy may lack, and is read from only when it holds them: the id map, which v1
 * began to serve partway through, so a copy from a tag cut before then has none. Whether a copy
 * holds every file its FROZEN.json lists is `verifyFrozenApi`'s check.
 */
export const V1_OPTIONAL_FILES: readonly string[] = [ID_MAP];

/** v1's catalog-index `kind` values and the item type each names. */
const CATALOG_INDEX_KINDS: Readonly<Record<string, ItemType>> = { software: 'software', database: 'database' };

/** How a field writes an id. */
type Form =
  /** A bare positive whole number: a paper's reference id. */
  | { as: 'number' }
  /** A slug; the id is its type's prefix, a colon and the slug. */
  | { as: 'slug'; type: ItemType }
  /** A whole id of the type. */
  | { as: 'id'; type: ItemType }
  /** An object holding a `slug` and a `kind`, the kind naming the type (`CATALOG_INDEX_KINDS`). */
  | { as: 'slugByKind' }
  /** A whole id of any family the rule reads (`V1_CHECKED_FAMILIES`): an id map entry's `v1Id` or `successor`. */
  | { as: 'anyId' };

/** One field of a v1 file that carries item ids. */
export interface V1IdField {
  file: string;
  /**
   * Where the ids sit: keys joined by `.`, with `[]` for each item of a list and `{}` for each
   * value of an object keyed by name. Every key on the way must be present.
   */
  path: string;
  form: Form;
  /** The families its ids belong to. */
  families: readonly ItemType[];
  /** Whether null is a value v1 writes here, naming no item. */
  nullable: boolean;
  /** Whether v1 always served at least one id here, so none means a shape the reader does not know. */
  required: boolean;
}

/** A field, with its families read off its form. */
function field(file: string, path: string, form: Form, opts: { nullable?: boolean; required?: boolean } = {}): V1IdField {
  const families: readonly ItemType[] = form.as === 'number' ? ['paper']
    : form.as === 'slugByKind' ? Object.values(CATALOG_INDEX_KINDS)
      : form.as === 'anyId' ? V1_CHECKED_FAMILIES
        : [form.type];
  return { file, path, form, families, nullable: opts.nullable ?? false, required: opts.required ?? true };
}

const PAPER: Form = { as: 'number' };
const slug = (type: ItemType): Form => ({ as: 'slug', type });
const whole = (type: ItemType): Form => ({ as: 'id', type });
const ANY_ID: Form = { as: 'anyId' };

/**
 * Every field of the v1 files that carries an item id, as v1 serves it. Fields that may be empty
 * in a correct copy are not `required`: a SuperSeries member's own row (most rows have none, and a
 * member may have no row), the edition that supersedes a report (null on a current one), the
 * field reports a topic tag lists (one report carries a tag today, and a retag before the freeze
 * could leave none), and the id map's entries (a map can list none when the tag is cut, and a
 * retired entry's successor is null).
 */
export const V1_ID_FIELDS: readonly V1IdField[] = [
  field('papers.json', 'references[].id', PAPER),
  field('papers.json', 'cells[].refIds[]', PAPER),
  field('papers-index.json', 'references[].id', PAPER),
  field('matrix.json', 'cells[].refIds[]', PAPER),
  field('network.json', 'sharedAuthorEdges[].source', PAPER),
  field('network.json', 'sharedAuthorEdges[].target', PAPER),
  field('network.json', 'citationEdges[].source', PAPER),
  field('network.json', 'citationEdges[].target', PAPER),
  field('catalog.json', 'software[].itemId', whole('software')),
  field('catalog.json', 'software[].slug', slug('software')),
  field('catalog.json', 'databases[].itemId', whole('database')),
  field('catalog.json', 'databases[].slug', slug('database')),
  field('catalog-index.json', 'entries[]', { as: 'slugByKind' }),
  field('datasets.json', 'entries[].id', whole('dataset')),
  field('datasets.json', 'inventory[].id', whole('dataset')),
  field('datasets.json', 'inventory[].subseries[].id', whole('dataset'), { nullable: true, required: false }),
  field('reports.json', 'reports[].id', whole('report')),
  field('reports.json', 'reports[].supersededBy', whole('report'), { nullable: true, required: false }),
  field('reports.json', 'reports[].seriesEditions[]', whole('report')),
  field('topics.json', 'index{}.papers[]', PAPER),
  field('topics.json', 'index{}.software[]', slug('software')),
  field('topics.json', 'index{}.databases[]', slug('database')),
  field('topics.json', 'index{}.datasets[]', whole('dataset')),
  field('topics.json', 'index{}.reports[]', whole('report'), { required: false }),
  field(ID_MAP, 'items[].v1Id', ANY_ID, { required: false }),
  field(ID_MAP, 'items[].successor', ANY_ID, { nullable: true, required: false }),
];

/**
 * Objects whose keys v1 fixed, where a key outside them could carry ids no field reads: a topic
 * index entry holds one list per content type, each a family of ids, and id-map.json, file and
 * entry, exists to carry ids. A path of `''` is the file itself.
 */
const CLOSED_OBJECTS: ReadonlyArray<{ file: string; path: string; keys: readonly string[] }> = [
  { file: 'topics.json', path: 'index{}', keys: ['papers', 'software', 'databases', 'datasets', 'reports'] },
  { file: ID_MAP, path: '', keys: ['corpusDate', 'itemsNote', 'items'] },
  { file: ID_MAP, path: 'items[]', keys: ['kind', 'v1Id', 'doi', 'url', 'title', 'reason', 'date', 'successor', 'crossType'] },
];

/** Every file the reader knows a frozen copy holds, the manifest included. */
const KNOWN_FILES: ReadonlySet<string> = new Set([
  ...V1_ID_FIELDS.map((f) => f.file), ...V1_FILES_WITHOUT_ITEM_IDS, ...V1_OPTIONAL_FILES, FROZEN_MANIFEST,
]);

/** How a field is named in a problem: its file, then its path. */
export const fieldName = (f: Pick<V1IdField, 'file' | 'path'>): string => `${f.file} ${f.path}`;

/** The rule's label, as db:check prints it, naming each family read by its prefix. */
export const FROZEN_V1_IDS_LABEL =
  `api/${FROZEN_API_DIR}/: every item id the frozen v1 API serves ` +
  `(${V1_CHECKED_FAMILIES.map((t) => `${ITEM_PREFIX[t]}:`).join(', ')}) is a live item or a v1Id in id-map.json`;

/** Where the frozen copy of the checkout at `repoRoot` lives. */
export function frozenV1DirOf(repoRoot: string): string {
  return join(repoRoot, 'site', 'public', 'api', FROZEN_API_DIR);
}

/** What the reader found. */
export interface FrozenV1Ids {
  /** `absent` when there is no `v1/`; `read` otherwise, whatever the problems. */
  status: 'absent' | 'read';
  /** Each item id read, to the fields that served it (`fieldName`), in the order first seen. */
  ids: Map<string, string[]>;
  /** Each way the copy does not read as v1's shape, naming where. Any one fails the rule. */
  problems: string[];
}

/** The most problems one field reports by itself, so a wholly unknown file names its fault without a flood. */
const PER_FIELD = 5;

const isObject = (v: unknown): v is Record<string, unknown> => v !== null && typeof v === 'object' && !Array.isArray(v);

/** A path's steps: each key (a letter, then letters or digits, as `v1Id`), `[]` and `{}`. */
const stepsOf = (path: string): string[] => [...path.matchAll(/[A-Za-z][A-Za-z0-9]*|\[\]|\{\}/g)].map((m) => m[0]);

/**
 * Call `visit` with each value at `steps` below `value`, and the concrete path to it
 * (`references[3].id`), or `problem` where the shape breaks.
 */
function walk(
  value: unknown,
  steps: readonly string[],
  at: string,
  visit: (v: unknown, at: string) => void,
  problem: (message: string) => void,
): void {
  if (steps.length === 0) return visit(value, at);
  const [step, ...rest] = steps as [string, ...string[]];
  const here = at === '' ? 'the file' : at;
  if (step === '[]') {
    if (!Array.isArray(value)) return problem(`${here} is not a list`);
    value.forEach((v, i) => walk(v, rest, `${at}[${i}]`, visit, problem));
  } else if (step === '{}') {
    if (!isObject(value)) return problem(`${here} is not an object`);
    for (const [k, v] of Object.entries(value)) walk(v, rest, `${at}[${JSON.stringify(k)}]`, visit, problem);
  } else {
    if (!isObject(value)) return problem(`${here} is not an object`);
    const next = at === '' ? step : `${at}.${step}`;
    if (!Object.hasOwn(value, step)) return problem(`${next} is missing`);
    walk(value[step], rest, next, visit, problem);
  }
}

/** The item id `value` names in a field of form `form`, or why it is not one. */
function idOf(value: unknown, form: Form, at: string): { id: string } | { problem: string } {
  const shown = JSON.stringify(value);
  switch (form.as) {
    case 'number':
      return Number.isSafeInteger(value) && (value as number) > 0
        ? { id: itemIdOf('paper', String(value))! }
        : { problem: `${at} is ${shown}, not a paper number` };
    case 'slug':
      return typeof value === 'string' && /^[^:\s]+$/.test(value)
        ? { id: itemIdOf(form.type, value)! }
        : { problem: `${at} is ${shown}, not a slug` };
    case 'id':
      return typeof value === 'string' && itemTypeOf(value) === form.type && itemIdOf(form.type, value.slice(value.indexOf(':') + 1)) === value
        ? { id: value }
        : { problem: `${at} is ${shown}, not a ${ITEM_PREFIX[form.type]}: id` };
    case 'slugByKind': {
      if (!isObject(value)) return { problem: `${at} is not an object` };
      for (const key of ['slug', 'kind']) if (!Object.hasOwn(value, key)) return { problem: `${at}.${key} is missing` };
      const kinds = Object.keys(CATALOG_INDEX_KINDS);
      const type = typeof value.kind === 'string' && Object.hasOwn(CATALOG_INDEX_KINDS, value.kind) ? CATALOG_INDEX_KINDS[value.kind]! : undefined;
      if (type === undefined) {
        return { problem: `${at}.kind is ${JSON.stringify(value.kind)}, not one of ${kinds.map((k) => JSON.stringify(k)).join(', ')}` };
      }
      return idOf(value.slug, slug(type), `${at}.slug`);
    }
    case 'anyId': {
      const type = typeof value === 'string' ? itemTypeOf(value) : undefined;
      return type !== undefined && V1_CHECKED_FAMILIES.includes(type) && isItemId(value as string)
        ? { id: value as string }
        : { problem: `${at} is ${shown}, not an item id (${V1_CHECKED_FAMILIES.map((t) => `${ITEM_PREFIX[t]}:`).join(', ')})` };
    }
  }
}

/** How the copy is named in a problem when it cannot be looked at or listed. */
const cannotRead = (err: unknown): string => `api/${FROZEN_API_DIR}: cannot read (${(err as Error).message})`;

/**
 * The entries directly in `dir`, sorted: the regular files the reader knows, every name listed, and
 * each other entry described. When `dir` cannot be listed, why, as the one problem.
 */
function entriesOf(dir: string): { files: string[]; names: string[]; others: string[] } | { problem: string } {
  const files: string[] = [];
  const others: string[] = [];
  let listed: Dirent[];
  try {
    listed = readdirSync(dir, { withFileTypes: true });
  } catch (err) {
    return { problem: cannotRead(err) };
  }
  listed.sort((a, b) => (a.name < b.name ? -1 : 1));
  for (const e of listed) {
    const where = `api/${FROZEN_API_DIR}/${e.name}`;
    const known = KNOWN_FILES.has(e.name);
    if (e.isFile() && known) files.push(e.name);
    else if (e.isFile()) others.push(`${where}: a file the v1 reader does not know`);
    else if (e.isDirectory()) others.push(known ? `${where}: a directory, where the v1 reader reads a file` : `${where}: a directory the v1 reader does not know`);
    else others.push(`${where}: not a regular file`);
  }
  return { files, names: listed.map((e) => e.name), others };
}

/**
 * Read every item id the frozen copy in `v1Dir` serves, by v1's shape. Returns `absent` when
 * `v1Dir` does not exist; otherwise the ids read and every problem met (the module header lists
 * them). Reads only.
 */
export function readFrozenV1ItemIds(v1Dir: string): FrozenV1Ids {
  const ids = new Map<string, string[]>();
  const problems: string[] = [];
  let isDir: boolean;
  try {
    isDir = lstatSync(v1Dir).isDirectory();
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return { status: 'absent', ids, problems };
    // Any other error (no permission, a file on the path) rules the copy neither out nor in, so
    // it is a problem: never a pass, and never a crash.
    return { status: 'read', ids, problems: [cannotRead(err)] };
  }
  if (!isDir) return { status: 'read', ids, problems: [`api/${FROZEN_API_DIR} is not a directory`] };

  const listed = entriesOf(v1Dir);
  // A copy that cannot be listed has no file to read, and naming each as missing would mislead.
  if ('problem' in listed) return { status: 'read', ids, problems: [listed.problem] };
  const { files, names, others } = listed;
  problems.push(...others);

  // Each file the fields and closed objects read, parsed once; a missing, unreadable or
  // unparsable one is one problem. A missing optional one is read as not served, so nothing below
  // reads it. A name that is there but not a regular file was described above, so it is not also
  // missing. Read and parse apart, as the id map's reader does, so a file that is there but
  // cannot be read says so rather than reading as bad JSON.
  const parsed = new Map<string, unknown>();
  for (const file of [...new Set([...V1_ID_FIELDS, ...CLOSED_OBJECTS].map((f) => f.file))]) {
    if (!files.includes(file)) {
      if (!names.includes(file) && !V1_OPTIONAL_FILES.includes(file)) {
        problems.push(`${file}: missing from api/${FROZEN_API_DIR}/, where v1 served it`);
      }
      continue;
    }
    let text: string;
    try {
      text = readFileSync(join(v1Dir, file), 'utf-8');
    } catch (err) {
      problems.push(`${file}: cannot read (${(err as Error).message})`);
      continue;
    }
    try {
      parsed.set(file, JSON.parse(text));
    } catch (err) {
      problems.push(`${file}: not JSON (${(err as Error).message})`);
    }
  }

  for (const f of V1_ID_FIELDS) {
    if (!parsed.has(f.file)) continue;
    const name = fieldName(f);
    const own: string[] = [];
    let found = 0;
    walk(parsed.get(f.file), stepsOf(f.path), '', (v, at) => {
      if (v === null && f.nullable) return;
      const read = idOf(v, f.form, at);
      if ('problem' in read) return void own.push(read.problem);
      found += 1;
      const where = ids.get(read.id) ?? ids.set(read.id, []).get(read.id)!;
      if (!where.includes(name)) where.push(name);
    }, (message) => own.push(message));
    // Several fields share a path prefix, so a broken prefix is reported once, not once per field.
    for (const p of own.slice(0, PER_FIELD)) {
      const line = `${f.file}: ${p}`;
      if (!problems.includes(line)) problems.push(line);
    }
    if (own.length > PER_FIELD) problems.push(`${name}: and ${own.length - PER_FIELD} more like these`);
    if (own.length === 0 && found === 0 && f.required) problems.push(`${name}: holds no ids, where v1 always served some`);
  }

  for (const c of CLOSED_OBJECTS) {
    if (!parsed.has(c.file)) continue;
    walk(parsed.get(c.file), stepsOf(c.path), '', (v, at) => {
      if (!isObject(v)) return;
      for (const key of Object.keys(v)) {
        if (!c.keys.includes(key)) {
          problems.push(`${c.file}: ${at === '' ? 'the file' : at} holds the key ${JSON.stringify(key)}, which v1 never wrote there`);
        }
      }
    }, () => {});
  }

  return { status: 'read', ids, problems };
}

/**
 * The ids `read` holds that are neither in `liveIds` (the item registry) nor in `listed` (the id
 * map's v1Ids), each with the fields that served it, sorted by id in character-code order.
 */
export function unresolvedV1Ids(
  read: FrozenV1Ids,
  liveIds: ReadonlySet<string>,
  listed: ReadonlySet<string>,
): Array<{ id: string; where: string[] }> {
  return [...read.ids]
    .filter(([id]) => !liveIds.has(id) && !listed.has(id))
    .map(([id, where]) => ({ id, where }))
    .sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
}
