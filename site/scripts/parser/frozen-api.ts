/**
 * frozen-api.ts (parser): check the frozen copy of the v1 agent API, read-only.
 *
 * When v2 takes over `site/public/api/`, the last v1 files are copied once into
 * `site/public/api/v1/` and served from there unchanged until they are removed. Nothing
 * regenerates them, so the only way they can change is by hand, and a changed file would
 * be served as v1 with nothing to say it is not. `v1/FROZEN.json` records what the copy
 * was, and `pnpm parse` checks the directory against it before writing anything:
 *
 *   {
 *     "tag": "<the git tag the copy was taken from>",
 *     "removeOn": "YYYY-MM-DD",
 *     "mirrorBase": "https://raw.githubusercontent.com/<owner>/<repo>/<ref>/site/public/api/",
 *     "sourcePrefix": "<the path the tag's openapi.json puts its files under, ending in /api/>",
 *     "pathPrefix": "<the path the copy is served under, ending in /api/v1/>",
 *     "sha256": { "<path under v1/>": "<64 lowercase hex digits>", ... }
 *   }
 *
 * `mirrorBase`, `sourcePrefix` and `pathPrefix` are the values the copy was made with: the
 * raw-mirror URL the tag's `openapi.json` names, the prefix its paths sit under, and where the
 * copy is served. The two prefixes are recorded apart because they can part: the tag's are fixed
 * at the tag, and the serving one moves with the site base. The launch records today's values
 * when it freezes, and the checks here read them from FROZEN.json, never from today's code
 * (`RAW_MIRROR_BASE`, `PATH_PREFIX`), so no later change to that code fails parse, and with it
 * the deploy. That keeps the site up; it does not keep the copy right. A new site base moves
 * where the copy is served while its `openapi.json` still describes the old prefix, so the copy
 * needs `openapi.json` re-derived for the new `pathPrefix` from the same `sourcePrefix`, and the
 * new `pathPrefix` recorded. `api:check-frozen`, which runs in CI and never in parse, fails until
 * that is done, naming both prefixes and the call that re-derives it. The recorded `mirrorBase`
 * is not compared with today's: it is the URL the tag's document names, wherever the repository
 * has moved since.
 *
 * Every file under `v1/` except FROZEN.json itself must be listed, with the SHA-256 of
 * its bytes, and every listed file must be there. Any difference fails parse, naming each
 * file. A `v1/` that does not exist passes, and the check says nothing. No other directory,
 * and no symbolic link, may sit in the API directory: a `v0/` or a `V1/` would be served
 * unchecked, so it fails, named exactly as it is on disk.
 *
 * `v1/openapi.json` is the one file that is not a byte copy: it is `frozenOpenApi` of the
 * tag's, which moves every path under `pathPrefix` and points the raw mirror at the tag, and a
 * copy without it fails. Parse checks only its shape, which needs no URL parsing: every
 * `paths` key is exactly `<pathPrefix><file>` with `<file>` one the copy holds, and there is no
 * `servers` block (the generator writes none, so the paths resolve on the site's origin).
 *
 * The hashes show that the files are what FROZEN.json records, not that FROZEN.json records
 * what the tag holds: a hand edit with its new hash pasted in passes them. `api:check-frozen`
 * (frozen-api-tag.ts) compares every file with the tag, `openapi.json` with its derivation,
 * and runs in CI rather than here, since it needs git and the tag and the deploy runs parse.
 *
 * `removeOn` is recorded and never compared with today. The Pages deploy runs parse, so a
 * check that failed once that date had passed would take the site down on a calendar
 * day. Removing the copy is a deliberate commit, and a missing `v1/` passes.
 *
 * Nothing here writes. `writeAgentApi` (agent-api.ts) refuses any file name that is not a
 * bare top-level name, so parse cannot write into `v1/` either.
 */

import { createHash } from 'node:crypto';
import { lstatSync, readdirSync, readFileSync, type Dirent } from 'node:fs';
import { join } from 'node:path';
import { repoRawBase } from '../../src/content/site-config.ts';


/** The frozen copy's directory under the agent API's. */
export const FROZEN_API_DIR = 'v1';

/** The manifest inside it. */
export const FROZEN_MANIFEST = 'FROZEN.json';

/**
 * What FROZEN.json's `tag` may be: letters, digits, `.`, `_` and `-`, starting with a letter or
 * digit, with no `..` and not ending in `.` or `.lock`, which git refuses in a ref name. The one
 * statement of the rule. `lint-papers.yml` puts the tag into a fetch refspec, and takes it from
 * `api:check-frozen --print-tag`, which prints it only after this has passed it.
 * `api:check-frozen` also asks `git check-ref-format` before it uses the tag.
 */
export const FROZEN_TAG = /^(?!.*\.\.)(?!.*\.$)(?!.*\.lock$)[A-Za-z0-9][A-Za-z0-9._-]*$/;

/** What `verifyFrozenApi` found: no frozen copy, or one whose every file matched. */
export type FrozenApiResult =
  | { status: 'absent' }
  | { status: 'verified'; tag: string; removeOn: string; files: number };

export interface FrozenManifest {
  tag: string;
  removeOn: string;
  /** The raw-mirror URL the tag's openapi.json names, on the ref it was generated for. */
  mirrorBase: string;
  /** The prefix the tag's openapi.json puts its paths under, such as `/api/`. */
  sourcePrefix: string;
  /** Where the copy is served, ending in `/api/v1/`, such as `/api/v1/`. */
  pathPrefix: string;
  /**
   * Path under v1/ to its recorded hash. A Map, not the parsed object, so a file named like a key
   * every object inherits (`constructor`, `toString`, `__proto__`) is looked up as itself.
   */
  sha256: Map<string, string>;
}

const WHERE = `api/${FROZEN_API_DIR}`;
/** The frozen OpenAPI document, the one file under v1/ that is not a byte copy. */
export const FROZEN_OPENAPI = 'openapi.json';
const MANIFEST_FIELDS = ['tag', 'removeOn', 'mirrorBase', 'sourcePrefix', 'pathPrefix', 'sha256'] as const;
/**
 * Files an operating system leaves in a folder it shows: Finder's `.DS_Store` and `._` AppleDouble
 * files, Windows Explorer's `Thumbs.db`, `ehthumbs.db` and `desktop.ini`. Still refused, since the
 * build would publish one, but named as something to delete rather than something to record.
 */
function isOsMetadata(rel: string): boolean {
  const base = rel.split('/').pop()!;
  return ['.ds_store', 'thumbs.db', 'ehthumbs.db', 'desktop.ini'].includes(base.toLowerCase()) || base.startsWith('._');
}
/** A raw-mirror base, with its owner, repository and ref captured. */
const MIRROR_BASE = /^https:\/\/raw\.githubusercontent\.com\/([^/\s]+)\/([^/\s]+)\/([^/\s]+)\/site\/public\/api\/$/;
/** A path prefix the copy can be served under: plain segments, then `/api/v1/`. */
const PATH_PREFIX_RULE = new RegExp(String.raw`^(?:/[A-Za-z0-9_-][A-Za-z0-9._-]*)*/api/${FROZEN_API_DIR}/$`);
/** A path prefix the tag's paths can sit under: plain segments, then `/api/`. */
const SOURCE_PREFIX_RULE = /^(?:\/[A-Za-z0-9_-][A-Za-z0-9._-]*)*\/api\/$/;

/** What is wrong with a recorded mirror base or path prefix, if anything. */
function recordedValueProblems(mirrorBase: unknown, sourcePrefix: unknown, pathPrefix: unknown): string[] {
  const problems: string[] = [];
  if (typeof mirrorBase !== 'string' || !MIRROR_BASE.test(mirrorBase)) {
    problems.push(
      'mirrorBase: must be the raw-mirror URL the tag\'s openapi.json names, ' +
        'https://raw.githubusercontent.com/<owner>/<repo>/<ref>/site/public/api/',
    );
  }
  if (typeof sourcePrefix !== 'string' || !SOURCE_PREFIX_RULE.test(sourcePrefix)) {
    problems.push("sourcePrefix: must be the path the tag's openapi.json puts its files under, plain segments ending in /api/");
  }
  if (typeof pathPrefix !== 'string' || !PATH_PREFIX_RULE.test(pathPrefix) || pathPrefix.split('/').includes('..')) {
    problems.push(`pathPrefix: must be the path the copy is served under, plain segments ending in /api/${FROZEN_API_DIR}/`);
  }
  return problems;
}
const SHA256_HEX = /^[0-9a-f]{64}$/;
const ISO_DATE = /^(\d{4})-(\d{2})-(\d{2})$/;

/** Whether `s` is a real calendar date written YYYY-MM-DD. */
function isCalendarDate(s: unknown): s is string {
  const m = typeof s === 'string' ? ISO_DATE.exec(s) : null;
  if (!m) return false;
  const d = new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])));
  return d.toISOString().slice(0, 10) === s;
}

/** Whether `rel` is a relative path that stays inside the directory it is read against. */
function isInsidePath(rel: string): boolean {
  if (rel === '' || rel.startsWith('/') || rel.includes('\\')) return false;
  return rel.split('/').every((seg) => seg !== '' && seg !== '.' && seg !== '..');
}

/** The manifest's text, checked field by field; throws naming every problem. */
function parseManifest(text: string): FrozenManifest {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch (err) {
    throw new Error(`${WHERE}/${FROZEN_MANIFEST} is not valid JSON: ${(err as Error).message}`);
  }
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new Error(`${WHERE}/${FROZEN_MANIFEST} must be a JSON object with ${MANIFEST_FIELDS.join(', ')}`);
  }
  const m = raw as Record<string, unknown>;
  const problems: string[] = [];
  for (const key of Object.keys(m)) {
    if (!(MANIFEST_FIELDS as readonly string[]).includes(key)) {
      problems.push(`unknown field "${key}" (the fields are ${MANIFEST_FIELDS.join(', ')})`);
    }
  }
  if (typeof m.tag !== 'string' || !FROZEN_TAG.test(m.tag)) {
    problems.push(
      'tag: must be a tag name of letters, digits, ".", "_" and "-", starting with a letter or digit, ' +
        `with no ".." and not ending in "." or ".lock" (${FROZEN_TAG}), the git tag the copy was taken from`,
    );
  }
  if (!isCalendarDate(m.removeOn)) {
    problems.push('removeOn: must be a calendar date written YYYY-MM-DD, the day the copy is to be removed');
  }
  problems.push(...recordedValueProblems(m.mirrorBase, m.sourcePrefix, m.pathPrefix));
  const hashes = m.sha256;
  if (hashes === null || typeof hashes !== 'object' || Array.isArray(hashes)) {
    problems.push('sha256: must map each file under v1/ to its hash');
  } else {
    const entries = Object.entries(hashes as Record<string, unknown>);
    if (entries.length === 0) problems.push('sha256: lists no files');
    for (const [rel, hash] of entries) {
      const at = `sha256[${JSON.stringify(rel)}]`;
      if (!isInsidePath(rel)) problems.push(`${at}: must be a path inside v1/, written with forward slashes`);
      else if (rel === FROZEN_MANIFEST) problems.push(`${at}: the manifest cannot record its own hash`);
      if (typeof hash !== 'string' || !SHA256_HEX.test(hash)) problems.push(`${at}: must be 64 lowercase hex digits`);
    }
  }
  if (problems.length > 0) {
    throw new Error(`${WHERE}/${FROZEN_MANIFEST} is malformed: ${problems.join('; ')}`);
  }
  return {
    tag: m.tag as string,
    removeOn: m.removeOn as string,
    mirrorBase: m.mirrorBase as string,
    sourcePrefix: m.sourcePrefix as string,
    pathPrefix: m.pathPrefix as string,
    sha256: new Map(Object.entries(hashes as Record<string, string>)),
  };
}

/**
 * What is wrong with the shape of the frozen OpenAPI document `text`, for a copy served under
 * `pathPrefix` that holds the files `present` (paths under v1/). No URL is parsed: a path either
 * is `<pathPrefix><file>` for a held file, character for character, or it is refused.
 */
function openapiProblems(text: string, pathPrefix: string, present: ReadonlySet<string>): string[] {
  const at = `${WHERE}/${FROZEN_OPENAPI}`;
  let doc: unknown;
  try {
    doc = JSON.parse(text);
  } catch {
    return [`${at}: is not valid JSON`];
  }
  if (doc === null || typeof doc !== 'object' || Array.isArray(doc)) return [`${at}: is not a JSON object`];
  const problems: string[] = [];
  if (Object.hasOwn(doc, 'servers')) {
    problems.push(`${at}: has a servers block; the generator writes none, so its paths resolve on the site's origin`);
  }
  const paths = (doc as { paths?: unknown }).paths;
  const keys = paths !== null && typeof paths === 'object' && !Array.isArray(paths) ? Object.keys(paths) : [];
  if (keys.length === 0) problems.push(`${at}: has no paths`);
  for (const key of keys) {
    const name = key.startsWith(pathPrefix) ? key.slice(pathPrefix.length) : '';
    if (!/^[^/]+$/.test(name)) {
      problems.push(`${at}: path ${JSON.stringify(key)} is not ${pathPrefix}<file>`);
    } else if (!present.has(name)) {
      problems.push(`${at}: path ${JSON.stringify(key)} names a file the copy does not hold`);
    }
  }
  return problems;
}

/**
 * Every entry under `dir`, as paths relative to it with forward slashes, sorted: regular
 * files in `files`, anything else that is not a directory in `irregular`.
 */
function walk(dir: string, prefix = '', acc = { files: [] as string[], irregular: [] as string[] }) {
  for (const entry of readdirSync(dir, { withFileTypes: true }).sort((a, b) => (a.name < b.name ? -1 : 1))) {
    const rel = prefix + entry.name;
    if (entry.isDirectory()) walk(join(dir, entry.name), `${rel}/`, acc);
    else if (entry.isFile()) acc.files.push(rel);
    else acc.irregular.push(rel);
  }
  return acc;
}

/**
 * Each entry directly in `apiDir` that is a directory other than exactly `v1` (case counts) or a
 * symbolic link, described; none when `apiDir` does not exist.
 */
function strayEntries(apiDir: string): string[] {
  let entries: Dirent[];
  try {
    entries = readdirSync(apiDir, { withFileTypes: true });
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return [];
    throw err;
  }
  return entries
    .sort((a, b) => (a.name < b.name ? -1 : 1))
    .flatMap((e) => {
      if (e.isSymbolicLink()) return [`api/${e.name}: a symbolic link under api/`];
      if (e.isDirectory() && e.name !== FROZEN_API_DIR) {
        return [`api/${e.name}: a directory under api/; the only one allowed is ${WHERE}/`];
      }
      return [];
    });
}

/**
 * The FROZEN.json of `<apiDir>/v1/`, checked field by field, or null when there is no `v1/`.
 * Reads only. Throws when `v1` is not a directory or its manifest is missing or malformed.
 */
export function readFrozenManifest(apiDir: string): FrozenManifest | null {
  const dir = join(apiDir, FROZEN_API_DIR);
  let isDir: boolean;
  try {
    isDir = lstatSync(dir).isDirectory();
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return null;
    throw err;
  }
  if (!isDir) throw new Error(`${WHERE} is not a directory: a frozen copy of the v1 API is a directory of files`);

  let text: string;
  try {
    text = readFileSync(join(dir, FROZEN_MANIFEST), 'utf-8');
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== 'ENOENT') throw err;
    throw new Error(
      `${WHERE}/${FROZEN_MANIFEST} is missing: a frozen copy is served only with the manifest ` +
        'that records its tag, its removal date and the hash of each file',
    );
  }
  return parseManifest(text);
}

/**
 * Check `<apiDir>/v1/` against its FROZEN.json, reading only. Returns `absent` when there
 * is no `v1/`, and `verified` when every file matches; throws otherwise, naming each
 * file that is changed, missing or unlisted, or what is wrong with the manifest.
 */
export function verifyFrozenApi(apiDir: string): FrozenApiResult {
  const stray = strayEntries(apiDir);
  if (stray.length > 0) {
    throw new Error(
      `${stray.join('; ')}. The API directory holds the files parse writes and one directory, ` +
        `${WHERE}/, the frozen copy, which is checked against its ${FROZEN_MANIFEST}; nothing else there is checked`,
    );
  }
  const manifest = readFrozenManifest(apiDir);
  if (manifest === null) return { status: 'absent' };
  const dir = join(apiDir, FROZEN_API_DIR);

  const { files, irregular } = walk(dir);
  const present = files.filter((rel) => rel !== FROZEN_MANIFEST);
  const problems: string[] = irregular.map((rel) => `${WHERE}/${rel}: not a regular file`);
  for (const rel of [...manifest.sha256.keys()].sort()) {
    if (!present.includes(rel)) problems.push(`${WHERE}/${rel}: listed in ${FROZEN_MANIFEST} but missing`);
  }
  for (const rel of present) {
    const recorded = manifest.sha256.get(rel);
    if (recorded === undefined) {
      problems.push(
        `${WHERE}/${rel}: not listed in ${FROZEN_MANIFEST}` +
          (isOsMetadata(rel) ? '; it is operating-system metadata, not part of the copy, so delete it' : ''),
      );
      continue;
    }
    const actual = createHash('sha256').update(readFileSync(join(dir, rel))).digest('hex');
    // Neither hash is printed. The file's own hash is what a hand edit would paste into the
    // manifest to make this pass, and the recorded one is already in the manifest.
    if (actual !== recorded) {
      problems.push(`${WHERE}/${rel}: its bytes differ from the sha256 ${FROZEN_MANIFEST} records`);
    }
  }
  if (present.includes(FROZEN_OPENAPI)) {
    problems.push(...openapiProblems(readFileSync(join(dir, FROZEN_OPENAPI), 'utf-8'), manifest.pathPrefix, new Set(present)));
  } else if (!manifest.sha256.has(FROZEN_OPENAPI)) {
    // A listed one that is gone is already reported above as missing.
    problems.push(
      `${WHERE}/${FROZEN_OPENAPI} is missing: a frozen copy carries the OpenAPI document that describes ` +
        `it, emitted for ${manifest.pathPrefix}`,
    );
  }
  if (problems.length > 0) {
    throw new Error(
      `the frozen v1 API is not as ${WHERE}/${FROZEN_MANIFEST} records it: ${problems.join('; ')}. ` +
        `Nothing regenerates ${WHERE}/, so each file must be as it was copied from tag ${manifest.tag}, ` +
        `and ${FROZEN_OPENAPI} as frozenOpenApi derived it from the tag's.`,
    );
  }
  return { status: 'verified', tag: manifest.tag, removeOn: manifest.removeOn, files: present.length };
}

/** A parsed JSON value with every string `f` maps, keys left alone, key order kept. */
function mapStrings(value: unknown, f: (s: string) => string): unknown {
  if (typeof value === 'string') return f(value);
  if (Array.isArray(value)) return value.map((v) => mapStrings(v, f));
  if (value !== null && typeof value === 'object') {
    return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, mapStrings(v, f)]));
  }
  return value;
}

/** What a freeze is made with: the tag, and the values FROZEN.json records beside it. */
export interface FrozenAt {
  tag: string;
  /** The raw-mirror URL the tag's openapi.json names. */
  mirrorBase: string;
  /** The prefix the tag's openapi.json puts its paths under, ending in `/api/`. */
  sourcePrefix: string;
  /** Where the copy is served, ending in `/api/v1/`. */
  pathPrefix: string;
}

/**
 * The frozen copy's `openapi.json`, derived from `tagOpenApiText`, the tag's
 * `site/public/api/openapi.json`, with the values in `at`. Each `paths` key
 * `<sourcePrefix><name>` becomes `<pathPrefix><name>`, and every `mirrorBase` becomes the same
 * URL at the tag, where the files the copy was taken from are top-level. Nothing else changes,
 * and the result is written as the parser writes `openapi.json`: two-space JSON and a newline
 * (`serializeApiFile`).
 *
 * The launch emits the copy's `openapi.json` with this, passing today's values (`{ tag,
 * mirrorBase: RAW_MIRROR_BASE, sourcePrefix: PATH_PREFIX, pathPrefix: PATH_PREFIX + 'v1/' }`,
 * from openapi.ts) and recording the same three in FROZEN.json. After a site-base change it is
 * called again with the recorded `sourcePrefix` and the new `pathPrefix`. `api:check-frozen` (frozen-api-tag.ts) passes the
 * recorded ones and compares the committed file with the result byte for byte, which ties its
 * schemas, descriptions and every URL in it to the tag. Throws on a document it cannot derive,
 * naming the problem, including one that never names `mirrorBase`.
 */
export function frozenOpenApi(tagOpenApiText: string, at: FrozenAt): string {
  const what = 'frozenOpenApi: the tag\'s openapi.json';
  const { tag, mirrorBase, sourcePrefix, pathPrefix } = at;
  if (!FROZEN_TAG.test(tag)) throw new Error(`frozenOpenApi: ${JSON.stringify(tag)} is not a tag name (${FROZEN_TAG})`);
  const valueProblems = recordedValueProblems(mirrorBase, sourcePrefix, pathPrefix);
  if (valueProblems.length > 0) throw new Error(`frozenOpenApi: ${valueProblems.join('; ')}`);
  const [, owner, repo] = MIRROR_BASE.exec(mirrorBase)!;
  const onTag = `${repoRawBase(`${owner}/${repo}`, tag)}/site/public/api/`;
  let doc: unknown;
  try {
    doc = JSON.parse(tagOpenApiText);
  } catch (err) {
    throw new Error(`${what} is not valid JSON: ${(err as Error).message}`);
  }
  const paths = (doc as { paths?: unknown } | null)?.paths;
  if (paths === null || typeof paths !== 'object' || Array.isArray(paths) || Object.keys(paths).length === 0) {
    throw new Error(`${what} has no paths`);
  }
  if (!tagOpenApiText.includes(mirrorBase)) {
    throw new Error(`${what} never names the mirror base ${mirrorBase}, so the recorded mirrorBase is not the one it was generated with`);
  }
  const toTag = (str: string) => str.split(mirrorBase).join(onTag);
  // Each item is mapped like the rest of the document; only its key is renamed.
  const moved: Array<[string, unknown]> = [];
  for (const [key, item] of Object.entries(paths)) {
    const name = key.startsWith(sourcePrefix) ? key.slice(sourcePrefix.length) : '';
    if (!/^[^/]+$/.test(name) || name === FROZEN_API_DIR) {
      throw new Error(`${what} has the path ${JSON.stringify(key)}, which is not ${sourcePrefix}<file>`);
    }
    moved.push([`${pathPrefix}${name}`, mapStrings(item, toTag)]);
  }
  const rewritten = mapStrings(doc, toTag) as Record<string, unknown>;
  rewritten.paths = Object.fromEntries(moved);
  return JSON.stringify(rewritten, null, 2) + '\n';
}

/** The line parse prints about the frozen copy, or null when there is none to report. */
export function describeFrozenApi(result: FrozenApiResult): string | null {
  if (result.status === 'absent') return null;
  return (
    `parse: ${WHERE}/ matches ${FROZEN_MANIFEST} (${result.files} files, copied from tag ${result.tag}, ` +
    `to be removed on ${result.removeOn}); nothing under it was written`
  );
}
