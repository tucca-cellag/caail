/**
 * corpus-stamp.ts: the corpus date, stored as data beside the NDJSON and id map it dates
 * (tucca-cellag/caail-planning#655).
 *
 * Every file parse writes under `site/public/api/` carries a `corpusDate`, and `site/public/llms.txt` carries
 * the same date on its `Corpus date:` line. It used to be derived from git, as the committer date
 * of the last commit touching `site/db/ndjson`, which made every catalog edit its own input: the
 * API parsed before the commit carried the previous commit's date, so `lint-papers.yml`'s sync
 * guard failed a correct tree, and a rebase or amend across UTC midnight moved the date again. A
 * date stored in a file that the edit itself changes has neither problem.
 *
 * The stamp is `corpus-stamp.json`, beside the `ndjson/` directory it dates, holding the date and
 * a sha256 of that directory's table files and of the id map beside it, when there is one
 * (`hashNdjson`). `stampCorpus` rewrites it whenever the
 * stored hash no longer matches, dated the stamping machine's UTC day. Every db command that writes
 * the NDJSON runs it as its last step, and so does `db:emit`, which ends every edit flow, a hand
 * edit to the NDJSON included; `db:stamp` runs it alone. `readStampedDate`, behind the parser's
 * `readCorpusDate`, and `db:check` both refuse a stamp whose hash does not match, so nothing can be
 * written or merged with a date that does not belong to its corpus.
 *
 * What the date means follows from that: the day the newest version of the corpus was stamped. That
 * is usually the day a change was made, or the day of the merge when a merge forced a re-stamp,
 * rather than the day it reached main. A change that moves it back on main is refused, except in the
 * few cases `check-stamp-order.ts`'s header lists. Two branches that each
 * change the corpus each change the stamp's hash line, so git reports a conflict on the stamp
 * whichever NDJSON files they touched. Either side of that conflict usually leaves a hash matching
 * neither, which `db:check` refuses until a re-stamp; when one side's NDJSON already contains the
 * other's, that side's stamp can still match and keep its older date, which the order guard below
 * refuses as going back. So a stamp conflict is resolved with `db:stamp --redate`, which dates the
 * merge that day either way, unless the merged NDJSON and id map are identical to main's, when
 * main's stamp is restored instead (the same corpus keeps its stamp). A revert or a
 * cherry-pick of a corpus commit restores an earlier stamp with its NDJSON, so the hash matches;
 * `db:check-stamp-order` (check-stamp-order.ts, run by `lint-papers.yml` against the tree a change
 * lands on) refuses one dated earlier than the tree's, and one dated in the future, until it is
 * re-dated with `db:stamp --redate` (`stampCorpus`'s `redate`). Its header says what it lets
 * through.
 *
 * The id map (`id-map.json`, id-map.ts) sits beside the `ndjson/` directory rather than in it, since
 * it is no table, but the agent API serves it as id-map.json with the corpus date every API file
 * carries, and it can change while every table stays the same. So the hash covers it when it exists
 * (`STAMPED_BESIDE`): a change to the map alone makes the stamp stale like a change to a table, and
 * the re-stamp dates it. It is hashed by what it lists rather than by its bytes (`idMapHashBytes`),
 * since the served id-map.json is built from what it lists: re-indenting it or reordering entries
 * whose v1Ids differ leaves the served file, and so the date, as they were. An absent or empty
 * file, or a map listing no entry, adds nothing, so a corpus with no map hashes as it did before
 * the map was hashed, and no stamp made then is re-dated.
 *
 * It takes the table list and `RefusalError` from `lib.ts` and the id map's file name from
 * id-map-kinds.ts, which imports nothing, rather than from the id map's reader, and needs no git,
 * so `pnpm parse` dates its output the same way in a shallow clone or a tarball.
 */

import { createHash } from 'node:crypto';
import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';

import { CORPUS_DATE_FORMAT } from '../parser/corpus-date-format.js';
import { ID_MAP_FILE } from './id-map-kinds.js';
import { RefusalError, TABLES_PK } from './lib.js';

/** The stamp's file name. It lives beside the `ndjson/` directory it dates (`stampPathFor`). */
export const STAMP_FILE = 'corpus-stamp.json';

/** The command that stamps the NDJSON and any id map beside it as they stand, named by every refusal. */
export const STAMP_COMMAND = 'pnpm --dir site db:stamp';

/** What the stamp holds: the day it was stamped (UTC) and the hash of the NDJSON it dates, with the id map beside it when there is one. */
export interface CorpusStamp {
  date: string;
  sha256: string;
}

/** A repo's NDJSON directory, `site/db/ndjson`. */
export function ndjsonDirOf(repoRoot: string): string {
  return join(repoRoot, 'site', 'db', 'ndjson');
}

/** Where the stamp for `ndjsonDir` lives: beside it, so a fixture's stamp stays in the fixture. */
export function stampPathFor(ndjsonDir: string): string {
  return join(dirname(ndjsonDir), STAMP_FILE);
}

/**
 * The NDJSON files the stamp hashes: one per table `importNdjson` reads, in name order (the file
 * beside them it also hashes is `STAMPED_BESIDE`). Any other file in
 * the directory is ignored, as the importer ignores it, so a stray or untracked one (a scratch
 * export, a mergetool's `_BACKUP_` copy) cannot give a local checkout a hash CI never sees.
 */
export const STAMPED_FILES: readonly string[] = Object.keys(TABLES_PK).map((t) => `${t}.ndjson`).sort();

/**
 * The files beside the `ndjson/` directory the stamp also hashes, when each exists: the id map,
 * which the agent API serves with the corpus date (see the header).
 */
export const STAMPED_BESIDE: readonly string[] = [ID_MAP_FILE];

/** Each file of `STAMPED_BESIDE` that exists beside `ndjsonDir`. */
function besideThere(ndjsonDir: string): string[] {
  return STAMPED_BESIDE.filter((name) => existsSync(join(dirname(ndjsonDir), name)));
}

/** `bytes` with every CR that ends a CRLF pair removed, and nothing else touched. */
function foldCrlf(bytes: Buffer): Buffer {
  const out = Buffer.allocUnsafe(bytes.length);
  let n = 0;
  for (let i = 0; i < bytes.length; i++) {
    if (bytes[i] === 0x0d && bytes[i + 1] === 0x0a) continue;
    out[n++] = bytes[i]!;
  }
  return out.subarray(0, n);
}

/**
 * The sha256 over `files` in `ndjsonDir`, each contributing its name and the sha256 of its bytes.
 * A missing or empty file contributes nothing, since `importNdjson` reads both as an empty table,
 * so a table added to `TABLES_PK` with no rows yet leaves the hash, and the date, alone. It hashes
 * the raw bytes, never decoded text, so two different invalid UTF-8 sequences cannot hash alike;
 * and it hashes the files, not what the importer builds from them, so a file holding only
 * whitespace, which the importer reads as an empty table, still moves the hash and the stamp
 * answers for exactly what is committed. The name is in it so content moved between tables
 * changes the hash. CRLF pairs are folded to LF first, the one change made to the bytes, so the
 * hash is the same whatever line endings a checkout gives the NDJSON (CRLF under `core.autocrlf`
 * on Windows, for example). `importNdjson` already tolerates CRLF, and the fold is why `db:check`
 * passes on a tree identical to the commit however it was checked out. Throws
 * when `ndjsonDir` is not a readable directory, since every table would otherwise read as empty.
 *
 * After the tables, each file of `STAMPED_BESIDE` beside `ndjsonDir` is hashed under its own name,
 * which no table's can equal (a table's ends in `.ndjson`), by the bytes `idMapHashBytes` gives for
 * it rather than its own. One that is absent or empty, or a map listing no entry, contributes
 * nothing, so the hash of a corpus with no id map is what it was before the map was hashed. One
 * that exists but cannot be read throws, naming its path, rather than hashing as empty.
 */
export function hashNdjson(ndjsonDir: string, files: readonly string[] = STAMPED_FILES): string {
  readdirSync(ndjsonDir);
  const all = createHash('sha256');
  const add = (name: string, bytes: Buffer) => {
    if (bytes.length > 0) all.update(`${name}\n${createHash('sha256').update(foldCrlf(bytes)).digest('hex')}\n`);
  };
  for (const name of files) {
    const path = join(ndjsonDir, name);
    add(name, existsSync(path) ? readFileSync(path) : Buffer.alloc(0));
  }
  for (const name of besideThere(ndjsonDir)) {
    const path = join(dirname(ndjsonDir), name);
    let bytes: Buffer;
    try {
      bytes = readFileSync(path);
    } catch (err) {
      throw new Error(`${path}: ${err instanceof Error ? err.message : String(err)}`);
    }
    add(name, idMapHashBytes(bytes));
  }
  return all.digest('hex');
}

/** Code-unit order, the same on every machine, unlike `localeCompare`. */
const byCodeUnit = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

const isObject = (v: unknown): v is Record<string, unknown> => v !== null && typeof v === 'object' && !Array.isArray(v);

/**
 * `obj` as JSON text with its keys sorted by code unit and no space, leaving out each key `drop`
 * names and writing each value as `valueText` gives it (`canonicalJson` unless told otherwise).
 */
function objectText(
  obj: Record<string, unknown>,
  drop: (key: string, value: unknown) => boolean = () => false,
  valueText: (key: string, value: unknown) => string = (_key, value) => canonicalJson(value),
): string {
  const keys = Object.keys(obj).sort(byCodeUnit).filter((k) => !drop(k, obj[k]));
  return `{${keys.map((k) => `${JSON.stringify(k)}:${valueText(k, obj[k])}`).join(',')}}`;
}

/**
 * `value` as JSON text with every object's keys sorted by code unit at every level and no space,
 * so two texts that parse to the same value give the same string.
 */
function canonicalJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map((v) => canonicalJson(v)).join(',')}]`;
  if (isObject(value)) return objectText(value);
  return JSON.stringify(value);
}

/**
 * The parsed id map in the form the stamp hashes, which follows what parse serves from it
 * (`buildIdMapApi` in parser/id-map-api.ts): `canonicalJson`, except that each entry of
 * `entries` leaves out a `successor` whose value is null, which parse serves a retired entry
 * with whether it is written or not, and `entries` is in the order parse serves it. That is by
 * `v1Id`, compared by code unit, with ties in file order, since parse's sort is stable and so is
 * this one. An entry with no string `v1Id`, which parse refuses rather than serves, sorts by its
 * text after the others. Anything that is not an object with an `entries` list is `canonicalJson`.
 */
function canonicalIdMap(parsed: unknown): string {
  if (!isObject(parsed) || !Array.isArray(parsed.entries)) return canonicalJson(parsed);
  const listed = parsed.entries.map((e: unknown) => ({
    v1Id: isObject(e) && typeof e.v1Id === 'string' ? e.v1Id : null,
    text: isObject(e) ? objectText(e, (k, v) => k === 'successor' && v === null) : canonicalJson(e),
  }));
  const served = listed.filter((e) => e.v1Id !== null).sort((a, b) => byCodeUnit(a.v1Id!, b.v1Id!));
  const refused = listed.filter((e) => e.v1Id === null).sort((a, b) => byCodeUnit(a.text, b.text));
  const entries = `[${[...served, ...refused].map((e) => e.text).join(',')}]`;
  return objectText(parsed, undefined, (k, v) => (k === 'entries' ? entries : canonicalJson(v)));
}

/** The canonical text of a map that lists no entry, which is hashed as no map. */
const EMPTY_ID_MAP = '{"entries":[]}';

/**
 * The bytes the stamp hashes for the id map's `bytes`: what parse would serve from it, not how it
 * is written.
 *
 *   - When it parses as JSON, its canonical text (`canonicalIdMap`). That ignores whitespace, the
 *     order of keys, how a string or a number is spelled (`"a"` for `"a"`, `1.0` for `1`),
 *     the order of entries whose v1Ids differ, the order of entries with no string v1Id (which
 *     parse refuses), a `successor` written as null, which hashes as one left out, and the earlier
 *     copy of a key written twice, since `JSON.parse` keeps the last (the id map's reader refuses
 *     such a file, so parse never serves one). Any other change moves it: to a field, an entry,
 *     the order of two entries sharing a v1Id (parse serves them in file order), or a key beside
 *     the list.
 *   - A map whose canonical text is `{"entries":[]}` lists nothing, and hashes as no map (no
 *     bytes), so creating one does not re-date the corpus.
 *   - When it does not parse (not UTF-8, or not JSON, a byte-order mark included, as the reader
 *     reads it), its raw bytes, so the hash still moves with it and db:check's id map rules report
 *     the file.
 *
 * This reads the map itself and loads no reader, so the stamp keeps its import of id-map-kinds.ts
 * alone.
 */
function idMapHashBytes(bytes: Buffer): Buffer {
  let parsed: unknown;
  try {
    // Fatal, so two different invalid sequences are not both read as U+FFFD; the mark kept, so a
    // file the reader cannot parse is not read as one it can.
    parsed = JSON.parse(new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes));
  } catch {
    return bytes;
  }
  const text = canonicalIdMap(parsed);
  return text === EMPTY_ID_MAP ? Buffer.alloc(0) : Buffer.from(text, 'utf-8');
}

const SHA256 = /^[0-9a-f]{64}$/;

/** Whether `date` is a `YYYY-MM-DD` day the calendar has (the regex alone passes `2026-02-30`). */
function isCalendarDay(date: string): boolean {
  if (!CORPUS_DATE_FORMAT.test(date)) return false;
  const parsed = new Date(`${date}T00:00:00Z`);
  return !Number.isNaN(parsed.getTime()) && parsed.toISOString().slice(0, 10) === date;
}

/** The stamp in `text`, or why it is not one. Exactly the two keys, so the file holds only what it says. */
export function parseStamp(text: string): { stamp: CorpusStamp } | { problem: string } {
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    return { problem: 'is not valid JSON' };
  }
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    return { problem: 'is not a JSON object' };
  }
  const keys = Object.keys(value).sort();
  if (keys.join(',') !== 'date,sha256') {
    return { problem: `has the keys [${keys.join(', ')}], not exactly date and sha256` };
  }
  const { date, sha256 } = value as Record<string, unknown>;
  if (typeof date !== 'string' || !isCalendarDay(date)) {
    return { problem: `has the date ${JSON.stringify(date)}, which is not a YYYY-MM-DD calendar day` };
  }
  if (typeof sha256 !== 'string' || !SHA256.test(sha256)) {
    return { problem: `has the sha256 ${JSON.stringify(sha256)}, which is not 64 lowercase hex digits` };
  }
  return { stamp: { date, sha256 } };
}

/** What `inspectStamp` found: the stamp if it parsed, the hash of the NDJSON and id map, and the problem, if any. */
export interface StampInspection {
  path: string;
  stamp: CorpusStamp | null;
  /** The hash of the NDJSON and id map, or null when either could not be read, which no stamp can fix. */
  actual: string | null;
  /** Null when the stamp parses and its hash matches the NDJSON and id map. */
  problem: string | null;
}

/** Read the stamp beside `ndjsonDir` and compare it with the NDJSON and id map as they stand. Writes nothing. */
export function inspectStamp(ndjsonDir: string): StampInspection {
  const path = stampPathFor(ndjsonDir);
  let actual: string;
  try {
    actual = hashNdjson(ndjsonDir);
  } catch (err) {
    const reason = err instanceof Error ? err.message : String(err);
    // The map named only when it is there, as below; the reason gives the path that failed.
    const map = besideThere(ndjsonDir).length > 0 ? ' or the id map beside it' : '';
    return { path, stamp: null, actual: null, problem: `the NDJSON in ${ndjsonDir}${map} could not be read (${reason})` };
  }
  if (!existsSync(path)) return { path, stamp: null, actual, problem: `${path} does not exist` };
  let text: string;
  try {
    text = readFileSync(path, 'utf-8');
  } catch (err) {
    const reason = err instanceof Error ? err.message : String(err);
    return { path, stamp: null, actual, problem: `${path} could not be read (${reason})` };
  }
  const parsed = parseStamp(text);
  if ('problem' in parsed) return { path, stamp: null, actual, problem: `${path} ${parsed.problem}` };
  const { stamp } = parsed;
  if (stamp.sha256 !== actual) {
    // Named only when it is there, so a corpus with no id map reads exactly as it always did.
    const map = besideThere(ndjsonDir).length > 0;
    return {
      path,
      stamp,
      actual,
      problem:
        `${path} records the hash ${stamp.sha256.slice(0, 12)}…, but ${ndjsonDir}` +
        `${map ? ' and the id map beside it now hash' : ' now hashes'} to ${actual.slice(0, 12)}…: ` +
        `the NDJSON${map ? ' or the id map beside it' : ''} changed after it was stamped`,
    };
  }
  return { path, stamp, actual, problem: null };
}

/**
 * `found.problem` with what to do about it: re-stamp, unless the NDJSON or the id map could not be
 * read, which a stamp cannot fix. The instruction names both, so it is true whichever changed.
 */
export function stampProblemMessage(found: StampInspection): string {
  return found.actual === null
    ? `${found.problem}`
    : `${found.problem}. Run ${STAMP_COMMAND} to stamp the NDJSON and any id map beside it as they stand`;
}

/**
 * The stamped corpus date, refusing a stamp that is missing, malformed or no longer matches the
 * NDJSON and id map, so a parse can never write a date that belongs to another corpus.
 */
export function readStampedDate(ndjsonDir: string): string {
  const found = inspectStamp(ndjsonDir);
  if (found.problem !== null || found.stamp === null) {
    throw new Error(`corpus stamp: ${stampProblemMessage(found)}.`);
  }
  return found.stamp.date;
}

/** What `stampCorpus` did: whether it wrote, the stamp now on disk, and why it wrote. */
export interface StampResult {
  path: string;
  changed: boolean;
  stamp: CorpusStamp;
  /** The problem the old stamp had, or that it was re-dated on request, when `changed`. */
  reason: string | null;
}

/**
 * Stamp the NDJSON in `ndjsonDir`, and the id map beside it, as they stand. A stamp whose hash
 * already matches is left alone, date and all, so re-running this, re-emitting, or rebasing never
 * moves the date. Otherwise the stamp is rewritten with the hash and `now`'s UTC day. A stamp that
 * cannot be parsed (conflict markers after a merge, say) is rewritten the same way: that is the
 * re-stamp a conflicting merge forces.
 *
 * `redate` writes `now`'s day over a stamp that already matches. It exists for a revert, which
 * restores an earlier stamp with the earlier NDJSON and so would otherwise date today's change by
 * the day the reverted-to state was first stamped.
 */
export function stampCorpus(ndjsonDir: string, now: Date = new Date(), { redate = false } = {}): StampResult {
  const found = inspectStamp(ndjsonDir);
  if (found.actual === null) throw new RefusalError(`corpus stamp: ${found.problem}; nothing stamped.`);
  const today = now.toISOString().slice(0, 10);
  // A re-date onto the date the stamp already carries changes nothing, and says so.
  if (found.problem === null && found.stamp !== null && (!redate || found.stamp.date === today)) {
    return { path: found.path, changed: false, stamp: found.stamp, reason: null };
  }
  const stamp: CorpusStamp = { date: today, sha256: found.actual };
  try {
    writeFileSync(found.path, `${JSON.stringify(stamp, null, 2)}\n`, 'utf-8');
  } catch (err) {
    const reason = err instanceof Error ? err.message : String(err);
    throw new RefusalError(`corpus stamp: ${found.path} could not be written (${reason}); nothing stamped.`);
  }
  return { path: found.path, changed: true, stamp, reason: found.problem ?? 're-dated on request' };
}

/**
 * `stampCorpus` for a command that has already written files: if the stamp cannot be written, the
 * refusal opens with `written` (what the command wrote, as a clause, "db:export wrote the NDJSON")
 * and names `db:stamp`, so nobody reads "nothing stamped" as "nothing changed". Every db command
 * that writes the NDJSON, and `db:emit`, stamps through this.
 */
export function stampAfterWriting(ndjsonDir: string, written: string): StampResult {
  try {
    return stampCorpus(ndjsonDir);
  } catch (err) {
    if (!(err instanceof RefusalError)) throw err;
    throw new RefusalError(`${written}, but the corpus stamp was not: ${err.message} Fix that, then run ${STAMP_COMMAND}.`);
  }
}

/** One line for a CLI to print after `stampCorpus`, true whether the NDJSON or the id map changed. */
export function describeStamp(result: StampResult): string {
  return result.changed
    ? `stamped the NDJSON and any id map beside it: ${result.path} now dates them ${result.stamp.date} (${result.reason})`
    : `the corpus stamp already matches the NDJSON and any id map beside it (dated ${result.stamp.date}); left unchanged`;
}
