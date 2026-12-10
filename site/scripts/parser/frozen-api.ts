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
 *     "sha256": { "<path under v1/>": "<64 lowercase hex digits>", ... }
 *   }
 *
 * Every file under `v1/` except FROZEN.json itself must be listed, with the SHA-256 of
 * its bytes, and every listed file must be there. Any difference fails parse, naming each
 * file. A `v1/` that does not exist passes, and the check says nothing.
 *
 * `v1/openapi.json` is the one file that is not a byte copy: it is emitted once, describing
 * the v1 files where they are served, and a copy without it fails. So every one of its `paths`
 * must be a plain path (no `.` or `..` segment, encoded or not) under `/api/v1/` naming a file
 * the copy holds; no absolute URL on the site's origin
 * may name `/api/` outside `/api/v1/`; no string in it may name `/main/site/public/api/`
 * outside `v1/` (the v2 files on main); and a raw-mirror URL on any other ref must name the
 * manifest's tag, as `<tag>` or `refs/tags/<tag>`. A byte copy of the v2 document would send
 * a v1 client to v2 files.
 *
 * The hashes show that the files are what FROZEN.json records, not that FROZEN.json records
 * what the tag holds: a hand edit with its new hash pasted in passes them. `api:check-frozen`
 * (frozen-api-tag.ts) compares the files with the tag, and runs in CI rather than here,
 * since it needs git and the tag and the deploy runs parse.
 *
 * `removeOn` is recorded and never compared with today. The Pages deploy runs parse, so a
 * check that failed once that date had passed would take the site down on a calendar
 * day. Removing the copy is a deliberate commit, and a missing `v1/` passes.
 *
 * Nothing here writes. `writeAgentApi` (agent-api.ts) refuses any file name that is not a
 * bare top-level name, so parse cannot write into `v1/` either.
 */

import { createHash } from 'node:crypto';
import { lstatSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

import { SITE_ORIGIN } from '../../src/content/site-config.ts';
import { PATH_PREFIX, RAW_MIRROR_BASE } from './openapi.js';

/** The frozen copy's directory under the agent API's. */
export const FROZEN_API_DIR = 'v1';

/** The manifest inside it. */
export const FROZEN_MANIFEST = 'FROZEN.json';

/**
 * What FROZEN.json's `tag` may be: letters, digits, `.`, `_` and `-`, starting with a letter or
 * digit. The one statement of the rule. `lint-papers.yml` puts the tag into a fetch refspec, and
 * takes it from `api:check-frozen --print-tag`, which prints it only after this has passed it.
 */
export const FROZEN_TAG = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;

/** What `verifyFrozenApi` found: no frozen copy, or one whose every file matched. */
export type FrozenApiResult =
  | { status: 'absent' }
  | { status: 'verified'; tag: string; removeOn: string; files: number };

export interface FrozenManifest {
  tag: string;
  removeOn: string;
  /**
   * Path under v1/ to its recorded hash. A Map, not the parsed object, so a file named like a key
   * every object inherits (`constructor`, `toString`, `__proto__`) is looked up as itself.
   */
  sha256: Map<string, string>;
}

const WHERE = `api/${FROZEN_API_DIR}`;
/** The frozen OpenAPI document, the one file under v1/ that is not a byte copy. */
export const FROZEN_OPENAPI = 'openapi.json';
/** Where the frozen files are served, which every path in the frozen OpenAPI document must be under. */
const V1_PATH_PREFIX = `/api/${FROZEN_API_DIR}/`;
/**
 * The API files on main anywhere but the frozen copy, which are the v2 files. A frozen document
 * naming them sends a v1 client to v2 files; `main/site/public/api/v1/` is where the copy sits.
 */
const MAIN_V2_API = /\/main\/site\/public\/api\/(?!v1\/)/;
/** A raw-mirror URL of the API files, with the ref it names captured. */
const RAW_MIRROR = /https:\/\/raw\.githubusercontent\.com\/[^/\s]+\/[^/\s]+\/(\S+?)\/site\/public\/api\//g;
/** The branch the main-URL rule above covers, as a raw-mirror URL may name it. */
const MAIN_REFS = new Set(['main', 'refs/heads/main']);
/** The site's host, escaped for a regular expression. */
const SITE_HOST = new URL(SITE_ORIGIN).host.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
/** An absolute URL on the site's host, any scheme or case, with its path (if any) captured. */
const SITE_URL_ON_HOST = new RegExp(String.raw`(?:https?:)?//${SITE_HOST}(/[^\s"'<>]*)?`, 'gi');

/** `path` as a browser resolves it on the site: dot segments, encoded or not, resolved. */
function resolvedPath(path: string): string {
  return new URL(path, SITE_ORIGIN).pathname;
}
const MANIFEST_FIELDS = ['tag', 'removeOn', 'sha256'] as const;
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
      'tag: must be a tag name of letters, digits, ".", "_" and "-", starting with a letter or digit ' +
        `(${FROZEN_TAG}), the git tag the copy was taken from`,
    );
  }
  if (!isCalendarDate(m.removeOn)) {
    problems.push('removeOn: must be a calendar date written YYYY-MM-DD, the day the copy is to be removed');
  }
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
    sha256: new Map(Object.entries(hashes as Record<string, string>)),
  };
}

/** Every string in a parsed JSON value, object keys included. */
function strings(value: unknown, acc: string[] = []): string[] {
  if (typeof value === 'string') acc.push(value);
  else if (Array.isArray(value)) for (const v of value) strings(v, acc);
  else if (value !== null && typeof value === 'object') {
    for (const [k, v] of Object.entries(value)) {
      acc.push(k);
      strings(v, acc);
    }
  }
  return acc;
}

/**
 * What is wrong with the frozen OpenAPI document `text`, for a copy taken from `tag` that holds
 * the files `present` (paths under v1/).
 */
function openapiProblems(text: string, tag: string, present: ReadonlySet<string>): string[] {
  const at = `${WHERE}/${FROZEN_OPENAPI}`;
  let doc: unknown;
  try {
    doc = JSON.parse(text);
  } catch {
    return [`${at}: is not valid JSON`];
  }
  const problems: string[] = [];
  const paths = (doc as { paths?: unknown } | null)?.paths;
  const keys = paths !== null && typeof paths === 'object' && !Array.isArray(paths) ? Object.keys(paths) : [];
  if (keys.length === 0) problems.push(`${at}: has no paths`);
  for (const key of keys) {
    const resolved = resolvedPath(key);
    if (resolved !== key) {
      problems.push(`${at}: path ${JSON.stringify(key)} resolves to ${resolved}; write it as a plain path under ${V1_PATH_PREFIX}`);
    } else if (!key.startsWith(V1_PATH_PREFIX)) {
      problems.push(`${at}: path ${JSON.stringify(key)} is not under ${V1_PATH_PREFIX}, so it sends a v1 client to a v2 file`);
    } else if (!present.has(key.slice(V1_PATH_PREFIX.length))) {
      problems.push(`${at}: path ${JSON.stringify(key)} names a file the copy does not hold`);
    }
  }
  // Read from the parsed strings rather than the text, so an escaped slash cannot hide a URL.
  const all = strings(doc);
  const absolute = new Set(
    all.flatMap((str) =>
      [...str.matchAll(SITE_URL_ON_HOST)]
        .filter((m) => {
          const resolved = resolvedPath(m[1] ?? '/');
          return (resolved === '/api' || resolved.startsWith('/api/')) && !resolved.startsWith(V1_PATH_PREFIX);
        })
        .map((m) => m[0]),
    ),
  );
  for (const url of [...absolute].sort()) {
    problems.push(`${at}: names ${url}, which is not under ${SITE_ORIGIN}${V1_PATH_PREFIX}, so it sends a v1 client to a v2 file`);
  }
  if (all.some((str) => MAIN_V2_API.test(str))) {
    problems.push(
      `${at}: names /main/site/public/api/ outside v1/, the v2 files on main; name tag ${tag}, ` +
        'or the frozen copy under main/site/public/api/v1/',
    );
  }
  // A raw-mirror URL on main is the rule above's to judge. On any other ref it must name the tag.
  const refs = new Set(all.flatMap((str) => [...str.matchAll(RAW_MIRROR)].map((m) => m[1]!)));
  for (const ref of [...refs].sort()) {
    if (MAIN_REFS.has(ref)) continue;
    if (ref !== tag && ref !== `refs/tags/${tag}`) problems.push(`${at}: a raw-mirror URL names ${ref}, not tag ${tag}`);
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
      problems.push(`${WHERE}/${rel}: not listed in ${FROZEN_MANIFEST}`);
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
    problems.push(...openapiProblems(readFileSync(join(dir, FROZEN_OPENAPI), 'utf-8'), manifest.tag, new Set(present)));
  } else if (!manifest.sha256.has(FROZEN_OPENAPI)) {
    // A listed one that is gone is already reported above as missing.
    problems.push(
      `${WHERE}/${FROZEN_OPENAPI} is missing: a frozen copy carries the OpenAPI document that describes ` +
        `it, emitted for ${V1_PATH_PREFIX}`,
    );
  }
  if (problems.length > 0) {
    throw new Error(
      `the frozen v1 API is not as ${WHERE}/${FROZEN_MANIFEST} records it: ${problems.join('; ')}. ` +
        `Nothing regenerates ${WHERE}/, so each file must be as it was copied from tag ${manifest.tag}, ` +
        `and ${FROZEN_OPENAPI} as it was emitted for ${V1_PATH_PREFIX}.`,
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

/** The raw-mirror URL `RAW_MIRROR_BASE` names on main, moved to `tag`. */
function rawMirrorAt(tag: string): string {
  const onMain = '/main/site/public/api/';
  if (!RAW_MIRROR_BASE.endsWith(onMain)) {
    throw new Error(`frozenOpenApi: RAW_MIRROR_BASE (${RAW_MIRROR_BASE}) no longer ends in ${onMain}`);
  }
  return `${RAW_MIRROR_BASE.slice(0, -onMain.length)}/${tag}/site/public/api/`;
}

/**
 * The frozen copy's `openapi.json`, derived from `tagOpenApiText`, the tag's
 * `site/public/api/openapi.json`. Each `paths` key `/api/<name>` becomes `/api/v1/<name>`, and
 * the raw-mirror URL on main (`RAW_MIRROR_BASE`) becomes the same URL at `tag`, where the files
 * the copy was taken from are top-level. Nothing else changes, and the result is written as the
 * parser writes `openapi.json`: two-space JSON and a newline (`serializeApiFile`).
 *
 * The launch emits the copy's `openapi.json` with this, and `api:check-frozen` (frozen-api-tag.ts)
 * compares the committed one with it byte for byte, which ties its schemas, descriptions and
 * every URL in it to the tag. Throws on a document it cannot derive, naming the problem.
 */
export function frozenOpenApi(tagOpenApiText: string, tag: string): string {
  const what = 'frozenOpenApi: the tag\'s openapi.json';
  if (!FROZEN_TAG.test(tag)) throw new Error(`frozenOpenApi: ${JSON.stringify(tag)} is not a tag name (${FROZEN_TAG})`);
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
  const moved: Array<[string, unknown]> = [];
  for (const [key, item] of Object.entries(paths)) {
    const name = key.startsWith(PATH_PREFIX) ? key.slice(PATH_PREFIX.length) : '';
    if (!/^[^/]+$/.test(name) || name === FROZEN_API_DIR) {
      throw new Error(`${what} has the path ${JSON.stringify(key)}, which is not ${PATH_PREFIX}<file>`);
    }
    moved.push([`${V1_PATH_PREFIX}${name}`, item]);
  }
  const onTag = rawMirrorAt(tag);
  const rewritten = mapStrings(doc, (str) => str.split(RAW_MIRROR_BASE).join(onTag)) as Record<string, unknown>;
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
