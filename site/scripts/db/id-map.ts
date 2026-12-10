/**
 * id-map.ts: the schema and reader for `site/db/id-map.json`, the committed list of v1 ids that
 * stop resolving at v2, each recorded as one of three kinds:
 *
 *   - `retired`: the item leaves CAAIL and nothing replaces it;
 *   - `renamed`: the same item, now held under a new id (`successor`);
 *   - `duplicate`: a second id for an item CAAIL holds under another id (`successor`).
 *
 * Each entry also carries the item's own `doi`, `url` and `title`, so a reader can recognise the
 * item if it turns up again, a short `reason`, and the `date` it changed. A renamed or duplicate
 * entry whose successor is of another type (a `ds:` entry that moves to `sw:`) says so with
 * `"crossType": true`; without it, a change of type is refused as a likely mistyped prefix.
 *
 * ## Why the file sits outside `site/db/ndjson/`
 *
 * The NDJSON directory is one file per DB table, and each of those files is imported by
 * `importNdjson`, exported by `db:export` and hashed into the corpus stamp. This file is neither
 * imported nor exported: it describes ids the DB no longer holds, so it has no table, and a JSON
 * file in that directory would be read by no import and rewritten by no export. It sits beside the
 * directory, where `schema.sql` and `corpus-stamp.json` already describe the corpus without being
 * part of it. The corpus stamp hashes it too when it exists (`STAMPED_BESIDE` in corpus-stamp.ts),
 * since the agent API serves it as id-map.json with the corpus date (parser/id-map-api.ts), so a
 * change to it alone needs a re-stamp (`db:stamp`) before `pnpm parse` will run.
 *
 * ## What is checked where
 *
 * `IdMapEntrySchema` checks each entry on its own. `idMapProblems` checks the entries against each
 * other and against what the DB holds; `db:check` runs both through `checkIdMap` in check.ts, one
 * result per rule in `ID_MAP_CHECKS`. `db:check` also refuses an item id the frozen v1 API serves
 * that is neither live nor a v1Id here (`checkFrozenV1Ids`, frozen-v1-ids.ts).
 *
 * ## Why a list
 *
 * The file is a list rather than an object keyed by v1 id because `JSON.parse` keeps the last of
 * two equal keys without a word, which would hide a v1 id listed twice. A list keeps both, so the
 * repeat can be refused.
 *
 * No disk writes. An absent file is an empty list: it does not exist until the v2 launch.
 */

import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { z, type ZodError } from 'zod';

import { DOI_SHAPE } from '../parser/doi-relation.js';
import { ID_MAP_KINDS, MOVED_KINDS } from './id-map-kinds.js';
import { ITEM_PREFIX, isItemId, itemTypeOf } from './item-ids.js';
import { RefusalError } from './lib.js';

export { ID_MAP_KINDS };

/** The id map's file name. It sits in `site/db/`, beside the `ndjson/` directory. */
export const ID_MAP_FILE = 'id-map.json';

/** Where the id map of the checkout at `repoRoot` lives, so a fixture root's map stays in the fixture. */
export function idMapPathOf(repoRoot: string): string {
  return join(repoRoot, 'site', 'db', ID_MAP_FILE);
}

/** Absolute path to this checkout's id map, stable regardless of cwd. */
export const ID_MAP_PATH: string = idMapPathOf(fileURLToPath(new URL('../../../', import.meta.url)));

/** The prefixes of items with a slug a consumer may bookmark: every one but papers (numbered) and topics. */
const SLUGGED_PREFIXES: readonly string[] = Object.entries(ITEM_PREFIX)
  .filter(([type]) => type !== 'paper' && type !== 'topic')
  .map(([, prefix]) => prefix);

/**
 * An id as v1 served it: the paper prefix and a ref id with no leading zero, or one of
 * `SLUGGED_PREFIXES` and a slug of lowercase letters and digits joined by single hyphens, which
 * is every form `slugify` mints. Topics are not items a consumer bookmarks, so a topic id is not
 * one. Built from `ITEM_PREFIX`, whose prefixes are lowercase letters, so none needs escaping.
 */
export const V1_ID = new RegExp(
  `^(?:${ITEM_PREFIX.paper}:[1-9]\\d*|(?:${SLUGGED_PREFIXES.join('|')}):[a-z0-9]+(?:-[a-z0-9]+)*)$`,
);

const slugged = SLUGGED_PREFIXES.map((p) => `${p}:`);
const V1_ID_FORMS = `${ITEM_PREFIX.paper}:N, or ${slugged.slice(0, -1).join(', ')} or ${slugged.at(-1)} and a lowercase slug`;

/** Non-empty, one line, no space at either end. */
const ONE_LINE = /^\S(?:.*\S)?$/;

const v1Id = z.string({ error: `needs an id (${V1_ID_FORMS})` })
  .regex(V1_ID, { error: `is not an id v1 served (${V1_ID_FORMS})` });

const common = {
  v1Id,
  // The shape check aborts the rest, so a DOI written as a link gets one message, not a second
  // about its case: making it bare is the fix, and its case is judged after.
  doi: z.string({ error: 'needs a bare DOI or null' })
    .regex(DOI_SHAPE, { error: 'is not a bare DOI (10.…/…, with no https://doi.org/)', abort: true })
    .refine((d) => d === d.toLowerCase(), { error: 'must be written in lowercase' })
    .nullable(),
  url: z.httpUrl({ error: 'needs an http(s) URL or null' }).nullable(),
  title: z.string({ error: 'needs the item\'s own title' }).regex(ONE_LINE, { error: 'must be one non-empty line' }),
  reason: z.string({ error: 'needs a short reason' }).regex(ONE_LINE, { error: 'must be one non-empty line' }),
  date: z.iso.date({ error: 'needs a real date written YYYY-MM-DD' }),
};

const RetiredEntry = z.strictObject({
  kind: z.literal('retired'),
  ...common,
  successor: z.null({ error: 'a retired entry has none; an item that lives on under another id is renamed or a duplicate' })
    .optional(),
});

/** The prefixes a successor may carry: every item type's but a topic's, since a topic holds no item. */
const SUCCESSOR_PREFIXES: readonly string[] = Object.entries(ITEM_PREFIX)
  .filter(([type]) => type !== 'topic')
  .map(([, prefix]) => `${prefix}:`);
const SUCCESSOR_FORMS = `one of ${SUCCESSOR_PREFIXES.join(', ')} and a slug`;

const MovedEntry = z.strictObject({
  kind: z.enum(MOVED_KINDS),
  ...common,
  // A current id, so it is held to the rule db:check holds every live id to (isItemId), not to
  // V1_ID: an id minted after v1 need not have the shape every v1 id happens to have. The
  // successor rule then requires it to be live. A topic id passes that rule but is refused
  // outright, whatever `crossType` says: a topic is a subject tag, so no item moves to one.
  successor: z.string({ error: `needs the id that holds the item now (${SUCCESSOR_FORMS})` })
    .refine(isItemId, { error: `is not an item id (${SUCCESSOR_FORMS})`, abort: true })
    .refine((id) => itemTypeOf(id) !== 'topic', { error: 'is a topic, which tags items and holds none, so no item moves to it' }),
  /** Set, to `true` and nothing else, only when the successor is of another type: a deliberate move. */
  crossType: z.literal(true, { error: 'is true when the successor is of another type, and absent otherwise' }).optional(),
});

/** One entry of the id map. */
export const IdMapEntrySchema = z.discriminatedUnion('kind', [RetiredEntry, MovedEntry], {
  error: `must be one of ${ID_MAP_KINDS.map((k) => `"${k}"`).join(', ')}`,
});
export type IdMapEntry = z.infer<typeof IdMapEntrySchema>;

/** The file: an object holding the list and nothing else. Entries are checked one by one. */
const IdMapFileSchema = z.strictObject({ entries: z.array(z.unknown()) });

/** A key an object writes more than once: where the object is, the key, and how many times. */
export interface RepeatedKey {
  path: Array<string | number>;
  key: string;
  times: number;
}

/**
 * Every key that an object in `text` writes more than once. Meant for JSON that `JSON.parse` has
 * already accepted, which keeps only the last of equal keys without a word, so an entry written
 * with two `kind`s would otherwise be read as its second. Keys are compared after unescaping, as
 * `JSON.parse` compares them, so `"kind"` and `"\u006bind"` are one key. Every scan stops at the
 * end of `text`: text that ends before a string, an object or a list is closed throws an Error
 * saying so, rather than being read past its end.
 */
export function repeatedKeys(text: string): RepeatedKey[] {
  const out: RepeatedKey[] = [];
  let i = 0;
  /** Throws when the text has run out before `what`, which is open, is closed. */
  const notEnded = (what: string): void => {
    if (i >= text.length) throw new Error(`repeatedKeys: the text ends before ${what} is closed, so it is not JSON`);
  };
  const skipSpace = () => { while (i < text.length && ' \t\n\r'.includes(text[i])) i += 1; };
  const readString = (): string => {
    const start = i;
    i += 1;
    for (;;) {
      notEnded('a string');
      if (text[i] === '"') break;
      i += text[i] === '\\' ? 2 : 1;
    }
    i += 1;
    return text.slice(start, i);
  };
  const readValue = (path: Array<string | number>): void => {
    skipSpace();
    if (text[i] === '{') {
      i += 1;
      skipSpace();
      notEnded('an object');
      const counts = new Map<string, number>();
      if (text[i] === '}') { i += 1; return; }
      for (;;) {
        skipSpace();
        notEnded('an object');
        const key = JSON.parse(readString()) as string;
        skipSpace();
        notEnded('an object');
        i += 1; // the colon
        readValue([...path, key]);
        counts.set(key, (counts.get(key) ?? 0) + 1);
        skipSpace();
        notEnded('an object');
        const closing = text[i] === '}';
        i += 1; // a comma, or the closing brace
        if (closing) break;
      }
      for (const [key, times] of counts) if (times > 1) out.push({ path, key, times });
    } else if (text[i] === '[') {
      i += 1;
      skipSpace();
      notEnded('a list');
      if (text[i] === ']') { i += 1; return; }
      for (let n = 0; ; n += 1) {
        readValue([...path, n]);
        skipSpace();
        notEnded('a list');
        const closing = text[i] === ']';
        i += 1;
        if (closing) break;
      }
    } else if (text[i] === '"') {
      readString();
    } else {
      while (i < text.length && !',]} \t\n\r'.includes(text[i])) i += 1;
    }
  };
  readValue([]);
  return out;
}

/** A repeated key as a problem: the key (its path below the entry, if nested) and the count. */
function repeatLine(r: RepeatedKey, below: Array<string | number>): string {
  const key = [...below, r.key].map(String).join('.');
  return `key "${key}" is written ${r.times} times; JSON keeps only the last, so write it once`;
}

/** How a problem names an entry: its position, and its v1 id when it has a readable one. */
export function entryName(index: number, raw: unknown): string {
  const id = (raw as { v1Id?: unknown } | null)?.v1Id;
  return typeof id === 'string' && id !== '' ? `entries[${index}] (${id})` : `entries[${index}]`;
}

/** A zod issue as one line: the field it is about, then what is wrong. */
function issueLine(issue: ZodError['issues'][number]): string {
  if (issue.code === 'unrecognized_keys') return `unknown key ${issue.keys.map((k) => `"${k}"`).join(', ')}`;
  const field = issue.path.length ? issue.path.map(String).join('.') : 'entry';
  return `${field} ${issue.message}`;
}

/**
 * What the rules read from an entry, whether or not it fits the schema: its `v1Id`, its `kind`
 * and `successor` where they are non-empty strings, and whether it sets `crossType` to `true`.
 * Only an object entry with a non-empty string `v1Id` has one.
 */
export interface IdMapRef {
  v1Id: string;
  kind?: string;
  successor?: string;
  crossType: boolean;
}

/** The ref an entry carries, or undefined when its v1Id cannot be read. */
function refOf(raw: Record<string, unknown>): IdMapRef | undefined {
  const text = (v: unknown): string | undefined => (typeof v === 'string' && v !== '' ? v : undefined);
  const v1Id = text(raw.v1Id);
  return v1Id === undefined
    ? undefined
    : { v1Id, kind: text(raw.kind), successor: text(raw.successor), crossType: raw.crossType === true };
}

/**
 * What `loadIdMap` read: the entries that fit the schema, one problem per failing entry (or one
 * for the file), the refs of every entry whose ids can be read, and `fileProblem`, set when the
 * file is there but cannot be read as a list of entries at all.
 */
export interface LoadedIdMap {
  entries: IdMapEntry[];
  problems: string[];
  refs: IdMapRef[];
  /** Why the file yields no entries at all: unreadable, not JSON, a top-level key written twice, or no `entries` list. Null otherwise. */
  fileProblem: string | null;
}

/** A file that yields no entries, for `problem`. */
const unusable = (problem: string): LoadedIdMap => ({ entries: [], problems: [problem], refs: [], fileProblem: problem });

/**
 * Read the id map, checking each entry against the schema. Returns the entries that pass, one
 * problem per failing entry, naming it, and the refs of every entry whose ids can be read, valid
 * or not, in file order. An absent file is all empty; a file that cannot be read, is not JSON,
 * writes a top-level key twice, or is not `{ "entries": [...] }` is one problem, also given as
 * `fileProblem`, and nothing else.
 */
export function loadIdMap(path: string = ID_MAP_PATH): LoadedIdMap {
  if (!existsSync(path)) return { entries: [], problems: [], refs: [], fileProblem: null };
  // Read and parse apart, so a file that is there but unreadable (a directory, no permission)
  // says so rather than reading as bad JSON, which would send a curator to fix its contents.
  let text: string;
  try {
    text = readFileSync(path, 'utf-8');
  } catch (err) {
    return unusable(`cannot read (${(err as Error).message})`);
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch (err) {
    return unusable(`not JSON (${(err as Error).message})`);
  }
  // A key written twice reached JSON.parse as its last value alone. At the top level that is a
  // second list of entries, a problem with the file; inside an entry, a problem with that entry.
  const repeats = repeatedKeys(text);
  const fileRepeats = repeats.filter((r) => r.path.length === 0);
  if (fileRepeats.length) return unusable(fileRepeats.map((r) => repeatLine(r, [])).join('; '));
  const file = IdMapFileSchema.safeParse(parsed);
  if (!file.success) return unusable('must be an object holding one key, "entries", whose value is a list');
  const repeatsIn = new Map<number, string[]>();
  for (const r of repeats) {
    const [, index, ...below] = r.path;
    if (typeof index !== 'number') continue;
    (repeatsIn.get(index) ?? repeatsIn.set(index, []).get(index)!).push(repeatLine(r, below));
  }
  const entries: IdMapEntry[] = [];
  const problems: string[] = [];
  const refs: IdMapRef[] = [];
  file.data.entries.forEach((raw, i) => {
    // An entry that is not an object has no kind to be wrong; the union would say it has.
    if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
      problems.push(`${entryName(i, raw)}: must be an object, not ${raw === null ? 'null' : Array.isArray(raw) ? 'a list' : `a ${typeof raw}`}`);
      return;
    }
    const ref = refOf(raw as Record<string, unknown>);
    if (ref) refs.push(ref);
    const entry = IdMapEntrySchema.safeParse(raw);
    const lines = [...(repeatsIn.get(i) ?? []), ...(entry.success ? [] : entry.error.issues.map(issueLine))];
    if (lines.length) problems.push(`${entryName(i, raw)}: ${lines.join('; ')}`);
    else if (entry.success) entries.push(entry.data);
  });
  return { entries, problems, refs, fileProblem: null };
}

/**
 * The refs of the id map under `repoRoot`: every entry whose v1Id can be read, read through
 * `idMapPathOf` as the checks read it, whether or not the entry fits the schema (an entry's own
 * problems are db:check's to report). Refuses when the file is there but yields no entries at all
 * (`fileProblem`), since a minter that went on would mint with no reservation.
 */
export function reservedRefs(repoRoot: string): IdMapRef[] {
  const path = idMapPathOf(repoRoot);
  const { refs, fileProblem } = loadIdMap(path);
  if (fileProblem !== null) {
    throw new RefusalError(`No id was minted: the id map ${path} cannot be read as a list of entries (${fileProblem}). ` +
      'The ids it lists must stay out of use, so fix the file first.');
  }
  return refs;
}

/** The ids a minter must treat as taken: the v1Id of every ref `reservedRefs` reads, refusing as it does. */
export function reservedV1Ids(repoRoot: string): Set<string> {
  return new Set(reservedRefs(repoRoot).map((r) => r.v1Id));
}

/** Every key an entry may carry, in the schema's own order, read from the schema so the label cannot drift from it. */
const ENTRY_KEYS: readonly string[] = [...new Set(IdMapEntrySchema.options.flatMap((o) => Object.keys(o.shape)))];

/** The rules db:check holds the id map to, keyed by name, each as the label db:check prints. */
export const ID_MAP_CHECKS = {
  schema: `id-map.json: every entry fits the schema for its kind, using only the keys ${ENTRY_KEYS.slice(0, -1).join(', ')} and ${ENTRY_KEYS.at(-1)}`,
  unique: 'id-map.json: no v1Id is listed twice',
  notLive: 'id-map.json: no v1Id is still a live item',
  successor: 'id-map.json: every successor is a live item and is not itself a v1Id (no chains or cycles)',
  type: 'id-map.json: a successor has its v1Id\'s type, unless the entry sets "crossType": true, which it sets only when the type changes',
  papers: 'id-map.json: a retired paper id has its tombstone in retired_paper_ids, and no paper id is renamed or a duplicate',
} as const;

/** How a problem names an entry by its ref: its v1 id, and its kind when it has one. */
function refName(r: Pick<IdMapRef, 'v1Id' | 'kind'>): string {
  return r.kind === undefined ? r.v1Id : `${r.v1Id} (${r.kind})`;
}

/**
 * What is wrong with the v1Id of `ref` when it is still a live item, and how to fix it, worded by
 * the entry's kind. One wording for db:check's `notLive` rule and for db:bootstrap, which refuses
 * such an id before it seeds (`refuseStillLiveV1Ids`). Neither advises dropping the entry: an id
 * listed here stays out of use for good. Either kind of line also allows for a mistyped v1Id that
 * happens to name a different live item.
 *
 *   - `retired`, or a kind that cannot be read as one of the moved kinds: the item is leaving and
 *     the entry was written before it was removed, so db:remove it.
 *   - `renamed` or `duplicate`: the item is not leaving, it lives on under its successor, so the
 *     fix is to move it there with every reference to the old id, as CLAUDE.md's id repair moves
 *     them. db:remove would delete it instead, so the line never suggests it. It names the
 *     successor when the entry has one.
 */
export function stillLiveProblem(ref: Pick<IdMapRef, 'v1Id' | 'kind' | 'successor'>): string {
  const head = `${refName(ref)} is still a live item, but an id listed here stays out of use`;
  const mistyped = 'if the v1Id is mistyped, correct it';
  if (ref.kind === undefined || !(MOVED_KINDS as readonly string[]).includes(ref.kind)) {
    return `${head}: if the item is leaving, db:remove it first; ${mistyped}`;
  }
  const to = ref.successor === undefined ? 'its successor, which the entry must name,' : ref.successor;
  return `${head}: move the item to ${to} with every reference to ${ref.v1Id} (CLAUDE.md's id repair lists them); ${mistyped}`;
}

/** The rules that compare entries with each other and with the DB, rather than one entry with the schema. */
export type IdMapRule = Exclude<keyof typeof ID_MAP_CHECKS, 'schema'>;

/** What the DB holds that the rules compare the entries with. */
export interface IdMapFacts {
  /** Every id in the item registry. */
  liveIds: ReadonlySet<string>;
  /** Every ref id in `retired_paper_ids`: a removed paper's number, never to be reused. */
  tombstones: ReadonlySet<number>;
}

/**
 * Where the entries disagree with each other or with the DB, one list of problems per rule, each
 * problem naming the entry by its v1 id. Every rule reads `refs`, which `loadIdMap` returns: the ids
 * of every entry that has readable ones, whether or not it fits the schema, so a schema problem in
 * an entry hides none of its other problems until it is fixed. A rule passes over an entry only
 * when the entry lacks the ids that rule needs, and the schema rule then names what is wrong:
 *
 *   - `papers` needs a v1 id written as a paper id (`paper:N`, as `V1_ID` takes it);
 *   - the successor and type rules need a renamed or duplicate entry whose successor is an item
 *     id other than a topic's (a topic is refused outright by the schema, so no rule here ever
 *     suggests `crossType` for one), and the type rule also needs a v1Id that `V1_ID` takes.
 *
 *   - `unique`: a v1 id is listed once, whatever its kind; two records for one id would tell a
 *     reader two different things about it.
 *   - `notLive`: a v1 id is not in the registry, since v2 must not serve an id this file says
 *     has left or moved.
 *   - `successor`: a successor is in the registry, and is no v1 id of this file. A successor that
 *     is itself listed would send a reader to an id that also stopped resolving: a chain, which
 *     the reader has to follow, or a cycle, which never ends. Each entry points straight at the
 *     id that holds the item now.
 *   - `type`: a successor has the v1 id's type unless the entry sets `crossType`, and an entry
 *     sets it only when the type changes. Liveness cannot catch a successor written with the
 *     wrong prefix, since one slug can be live under two (a resource listed as a database and as
 *     a dataset); the declaration makes a move between types something the file says on purpose.
 *   - `papers`: a paper id is only ever retired, since paper ids are never renamed or reused, and
 *     a retired `paper:N` has its tombstone (`retired_paper_ids`), which is what stops its number
 *     being handed to another paper. The converse is not required: `db:remove` tombstones a paper
 *     removed at any time, before or after the v2 launch, while this file lists only the ids v1
 *     served that change at v2, so a tombstone need not appear here.
 */
export function idMapProblems(refs: readonly IdMapRef[], facts: IdMapFacts): Record<IdMapRule, string[]> {
  const out: Record<IdMapRule, string[]> = { unique: [], notLive: [], successor: [], type: [], papers: [] };
  const times = new Map<string, number>();
  for (const r of refs) times.set(r.v1Id, (times.get(r.v1Id) ?? 0) + 1);
  for (const [id, n] of times) if (n > 1) out.unique.push(`${id} is listed ${n} times`);

  for (const r of refs) {
    const name = refName(r);
    if (facts.liveIds.has(r.v1Id)) out.notLive.push(stillLiveProblem(r));
    if (V1_ID.test(r.v1Id) && itemTypeOf(r.v1Id) === 'paper') {
      if (r.kind !== undefined && (MOVED_KINDS as readonly string[]).includes(r.kind)) {
        out.papers.push(`${name}: a paper id is never renamed or a duplicate; a paper that leaves is retired, with its tombstone`);
      } else if (r.kind === 'retired' && !facts.tombstones.has(Number(r.v1Id.slice(ITEM_PREFIX.paper.length + 1)))) {
        out.papers.push(`${name} has no tombstone in retired_paper_ids; db:remove records one`);
      }
    }

    const s = r.successor;
    const moved = r.kind !== undefined && (MOVED_KINDS as readonly string[]).includes(r.kind);
    if (!moved || s === undefined || !isItemId(s) || itemTypeOf(s) === 'topic') continue;
    if (!facts.liveIds.has(s)) {
      out.successor.push(`${name}: successor ${s} is not a live item`);
    }
    if (times.has(s)) {
      out.successor.push(`${name}: successor ${s} is itself listed as a v1Id; point it at the id that holds the item now`);
    }
    // Only a v1 id has a type worth comparing; any other (a topic id, a mis-written slug) is
    // refused by the schema, and advising crossType for it would send a curator the wrong way.
    if (!V1_ID.test(r.v1Id)) continue;
    const from = itemTypeOf(r.v1Id);
    const to = itemTypeOf(s);
    if (from !== to && !r.crossType) {
      out.type.push(`${name}: successor ${s} is a ${to}, not a ${from}; check the prefix, or set "crossType": true if the move between types is deliberate`);
    }
    if (from === to && r.crossType) {
      out.type.push(`${name}: crossType is set, but successor ${s} is a ${to} too; drop it`);
    }
  }
  return out;
}

/**
 * The id map's entries, or an empty list when the file does not exist. Throws, naming the file
 * and every problem, when the file cannot be read or parsed or any entry breaks the schema, so a
 * caller never works from part of the list.
 */
export function readIdMap(path: string = ID_MAP_PATH): IdMapEntry[] {
  const { entries, problems } = loadIdMap(path);
  if (problems.length) throw new Error(`id map ${path} cannot be used:\n  - ${problems.join('\n  - ')}`);
  return entries;
}
