/**
 * vendor-placement-spec.ts: copy the placement spec's sub-area and whitespace vocabulary, and its
 * v1 dry run, into the catalog at a pinned commit. Opt-in, like fetch:citations; parse and build
 * read the committed copy offline (placement-spec.ts).
 *
 *   pnpm --dir site spec:vendor <owner/repo> <full 40-character commit sha>
 *   pnpm --dir site spec:vendor --from-file <path> <sha256 of the file> <full 40-character commit sha>
 *
 * The first form reads the spec's rules through `gh api`. The second reads a copy of the same file
 * already on disk, for a machine that has the file but should not fetch it: it refuses, before
 * writing anything, a file whose sha256 is not the one given, and otherwise does exactly what the
 * first form does with the same bytes (`buildCopy`), so the two forms write the same files.
 *
 * The spec lives in a private repository, named on tucca-cellag/caail-planning#397 rather than
 * here, and this repo is public, so only what the catalog serves or checks is copied: the spec's
 * word lists and the sub-areas, whitespace records and research areas they hang from, and the v1
 * dry run's keys, targets and flags. The rest of the spec stays where it is. PIN.json records the
 * commit, the source file and its sha256, and each copied file's sha256; placement-spec.ts refuses a
 * copy that no longer matches it, so the copy changes only by running this again, never by hand.
 *
 * `vendored_at` is the day a commit was first vendored. Vendoring the same commit from the same
 * bytes again keeps it, so a second run, by either form, rewrites nothing.
 *
 * The new copy is built in a scratch directory first, so a commit whose copy the build would
 * refuse leaves the committed copy as it was (installCopy).
 */

import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import {
  PINNED_FILES,
  PLACEMENT_SPEC_DIR,
  SPEC_SOURCE,
  V1_DRY_RUN_FILE,
  VOCABULARY_FILE,
  extractV1DryRun,
  extractVocabulary,
  loadV1DryRun,
} from './placement-spec.js';
import { runsAsMain } from '../db/main-guard.js';
import { buildSearchTerms } from './search-terms.js';
import { buildTaxonomyModel } from './taxonomy.js';

const sha256 = (data: string | Buffer) => createHash('sha256').update(data).digest('hex');
const json = (value: unknown) => `${JSON.stringify(value, null, 2)}\n`;

/** One vendored copy: each pinned file's text, and the pin that records them. */
export interface VendoredCopy {
  files: Record<string, string>;
  pin: {
    sha: string;
    spec_version: string;
    vendored_at: string;
    source: { path: string; sha256: string };
    files: Record<string, string>;
  };
}

/**
 * The copy the spec's rules (`source`, as read from the spec at commit `sha`) give. `vendoredAt`
 * is the day to record, unless `target` already holds a pin for the same commit and the same bytes,
 * whose day is kept. Writes nothing.
 *
 * @throws If the rules name no spec_version, or either extract refuses them.
 */
export function buildCopy(source: Buffer, sha: string, vendoredAt: string, target: string = PLACEMENT_SPEC_DIR): VendoredCopy {
  const rules = JSON.parse(source.toString('utf-8')) as Record<string, unknown>;
  if (typeof rules.spec_version !== 'string' || rules.spec_version === '') {
    throw new Error(`spec:vendor: ${SPEC_SOURCE} at ${sha} names no spec_version`);
  }
  const files: Record<string, string> = {
    [VOCABULARY_FILE]: json(extractVocabulary(rules)),
    [V1_DRY_RUN_FILE]: json(extractV1DryRun(rules)),
  };
  const sourceSha256 = sha256(source);
  return {
    files,
    pin: {
      sha,
      spec_version: rules.spec_version,
      vendored_at: keptDay(target, sha, sourceSha256) ?? vendoredAt,
      source: { path: SPEC_SOURCE, sha256: sourceSha256 },
      files: Object.fromEntries(PINNED_FILES.map((f) => [f, sha256(files[f]!)])),
    },
  };
}

/** The day `target`'s pin records, when it pins the same commit from the same bytes. */
function keptDay(target: string, sha: string, sourceSha256: string): string | undefined {
  const path = join(target, 'PIN.json');
  if (!existsSync(path)) return undefined;
  try {
    const pin = JSON.parse(readFileSync(path, 'utf-8')) as { sha?: unknown; source?: { sha256?: unknown }; vendored_at?: unknown };
    const same = pin.sha === sha && pin.source?.sha256 === sourceSha256 && typeof pin.vendored_at === 'string';
    return same ? (pin.vendored_at as string) : undefined;
  } catch {
    // A pin that does not parse records no day to keep; installCopy writes a fresh one.
    return undefined;
  }
}

/**
 * Replace the copy in `target` with this one, once the build would accept it: a scratch copy goes
 * through the same vocabulary build `pnpm parse` runs, and through `loadV1DryRun`. Anything refused
 * leaves `target` as it was.
 */
export function installCopy(copy: VendoredCopy, target: string = PLACEMENT_SPEC_DIR): void {
  const scratch = mkdtempSync(join(tmpdir(), 'spec-vendor-'));
  try {
    for (const [name, text] of Object.entries(copy.files)) writeFileSync(join(scratch, name), text);
    writeFileSync(join(scratch, 'PIN.json'), json(copy.pin));
    buildSearchTerms(buildTaxonomyModel(), undefined, scratch);
    loadV1DryRun(scratch);
    mkdirSync(target, { recursive: true });
    for (const f of [...PINNED_FILES, 'PIN.json']) copyFileSync(join(scratch, f), join(target, f));
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
}

const COMMIT = /^[0-9a-f]{40}$/;
const USAGE =
  "spec:vendor: give the spec's <owner/repo> and the full 40-character commit sha to pin, or " +
  '--from-file <path> <the sha256 of that file> <the full 40-character commit sha it was read at>';

/**
 * The source bytes and commit the arguments name: fetched with `fetch` (through `gh api` unless a
 * test gives another), or read from a file whose sha256 must be the one given.
 *
 * @throws On arguments of neither form, or a file whose sha256 differs, before anything is written.
 */
export function readSource(argv: string[], fetch: (repo: string, sha: string) => Buffer = fetchFromGitHub): { source: Buffer; sha: string } {
  if (argv[0] === '--from-file') {
    const [, path = '', expected = '', sha = ''] = argv;
    if (argv.length !== 4 || path === '' || !/^[0-9a-f]{64}$/.test(expected) || !COMMIT.test(sha)) throw new Error(USAGE);
    const source = readFileSync(path);
    const actual = sha256(source);
    if (actual !== expected) {
      throw new Error(`spec:vendor: ${path} has sha256 ${actual}, not the ${expected} given; nothing was written`);
    }
    return { source, sha };
  }
  const [repo = '', sha = ''] = argv;
  if (argv.length !== 2 || !/^[\w.-]+\/[\w.-]+$/.test(repo) || !COMMIT.test(sha)) throw new Error(USAGE);
  return { source: fetch(repo, sha), sha };
}

function fetchFromGitHub(repo: string, sha: string): Buffer {
  return execFileSync(
    'gh',
    ['api', `repos/${repo}/contents/${SPEC_SOURCE}?ref=${sha}`, '-H', 'Accept: application/vnd.github.raw'],
    { maxBuffer: 16 * 1024 * 1024 },
  );
}

function main(argv: string[]): void {
  const { source, sha } = readSource(argv);
  const copy = buildCopy(source, sha, new Date().toISOString().slice(0, 10));
  installCopy(copy);
  console.log(`spec:vendor pinned ${sha} (spec ${copy.pin.spec_version}): ${PINNED_FILES.join(', ')}`);
}

if (runsAsMain(import.meta.url)) main(process.argv.slice(2));
