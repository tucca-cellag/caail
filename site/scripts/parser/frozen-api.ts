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

/** The frozen copy's directory under the agent API's. */
export const FROZEN_API_DIR = 'v1';

/** The manifest inside it. */
export const FROZEN_MANIFEST = 'FROZEN.json';

/** What `verifyFrozenApi` found: no frozen copy, or one whose every file matched. */
export type FrozenApiResult =
  | { status: 'absent' }
  | { status: 'verified'; tag: string; removeOn: string; files: number };

interface FrozenManifest {
  tag: string;
  removeOn: string;
  /**
   * Path under v1/ to its recorded hash. A Map, not the parsed object, so a file named like a key
   * every object inherits (`constructor`, `toString`, `__proto__`) is looked up as itself.
   */
  sha256: Map<string, string>;
}

const WHERE = `api/${FROZEN_API_DIR}`;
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
  if (typeof m.tag !== 'string' || !/^\S+$/.test(m.tag)) {
    problems.push('tag: must be a non-empty tag name with no whitespace, the git tag the copy was taken from');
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
 * Check `<apiDir>/v1/` against its FROZEN.json, reading only. Returns `absent` when there
 * is no `v1/`, and `verified` when every file matches; throws otherwise, naming each
 * file that is changed, missing or unlisted, or what is wrong with the manifest.
 */
export function verifyFrozenApi(apiDir: string): FrozenApiResult {
  const dir = join(apiDir, FROZEN_API_DIR);
  let isDir: boolean;
  try {
    isDir = lstatSync(dir).isDirectory();
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return { status: 'absent' };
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
  const manifest = parseManifest(text);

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
  if (problems.length > 0) {
    throw new Error(
      `the frozen v1 API no longer matches ${WHERE}/${FROZEN_MANIFEST}: ${problems.join('; ')}. ` +
        `Nothing regenerates ${WHERE}/, so each file must be as it was copied from tag ${manifest.tag}.`,
    );
  }
  return { status: 'verified', tag: manifest.tag, removeOn: manifest.removeOn, files: present.length };
}

/** The line parse prints about the frozen copy, or null when there is none to report. */
export function describeFrozenApi(result: FrozenApiResult): string | null {
  if (result.status === 'absent') return null;
  return (
    `parse: ${WHERE}/ matches ${FROZEN_MANIFEST} (${result.files} files, copied from tag ${result.tag}, ` +
    `to be removed on ${result.removeOn}); nothing under it was written`
  );
}
