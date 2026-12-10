/**
 * frozen-api-tag.ts (api:check-frozen): compare the frozen v1 API with the tag it was copied from.
 *
 *   pnpm --dir site api:check-frozen
 *   pnpm --dir site api:check-frozen --print-tag
 *
 * `--print-tag` prints the manifest's tag and nothing else, after the manifest has been checked
 * (its tag against `FROZEN_TAG` among the rest), or prints nothing when there is no copy.
 * `lint-papers.yml` fetches the tag it prints, so the workflow restates no rule of its own.
 *
 * `pnpm parse` checks `site/public/api/v1/` against the hashes in its FROZEN.json, offline,
 * because the deploy runs it (frozen-api.ts). That shows the files are what the manifest
 * records, not that the manifest records what the tag holds: a hand edit with its new hash
 * pasted into FROZEN.json passes parse. This runs the same check, then compares every listed
 * file, byte for byte, with the same path under `site/public/api/` at the manifest's tag, read
 * with `git cat-file blob`. `openapi.json` is not compared: it is emitted once for `/api/v1/`
 * rather than copied, and parse checks what it may say. And the copy must be whole: every file
 * directly in `site/public/api/` at the tag must be in the manifest. Files in a subdirectory
 * there are not required.
 *
 * It fails closed. A tag this clone cannot resolve under `refs/tags/`, a branch of the same
 * name included, or a directory that is not a git repository, fails rather than passes, so
 * `lint-papers.yml` fetches the tag before running it. When there is no `site/public/api/v1/`
 * it compares nothing and passes, which needs no git.
 */

import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { FROZEN_API_DIR, FROZEN_MANIFEST, FROZEN_OPENAPI, readFrozenManifest, verifyFrozenApi } from './frozen-api.js';
import { REPO_ROOT, runsAsMain } from '../db/lib.js';

const LABEL = 'api:check-frozen';
/** The agent API's directory, relative to the repository root, as git names it at the tag. */
const API_REL = 'site/public/api';

/** What the comparison found: no frozen copy, or one whose every copied file is the tag's. */
export type FrozenTagResult =
  | { status: 'absent' }
  | { status: 'matches'; tag: string; compared: number; skipped: string[] };

/** The environment git runs in: no repository inherited from a hook. */
function gitEnv(): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...process.env };
  for (const v of ['GIT_DIR', 'GIT_WORK_TREE', 'GIT_INDEX_FILE', 'GIT_OBJECT_DIRECTORY', 'GIT_COMMON_DIR']) delete env[v];
  return env;
}

/**
 * Run git in `repo` and return its stdout as bytes. No cap on its size: a frozen file can be
 * larger than execFileSync's default 1 MiB, which would fail the read with ENOBUFS.
 */
const git = (repo: string, args: string[]): Buffer =>
  execFileSync('git', ['-C', repo, ...args], {
    stdio: ['ignore', 'pipe', 'pipe'],
    env: gitEnv(),
    maxBuffer: Number.POSITIVE_INFINITY,
  });

/** The names of the files directly in `site/public/api/` at `commit`, subdirectories aside. */
function topLevelFilesAt(repo: string, commit: string): string[] {
  const listing = git(repo, ['ls-tree', '-z', commit, '--', `${API_REL}/`]).toString('utf-8');
  return listing
    .split('\0')
    .filter(Boolean)
    .flatMap((entry) => {
      // `<mode> <type> <object>\t<path>`
      const [meta, path] = entry.split('\t') as [string, string];
      return meta.split(' ')[1] === 'blob' ? [path.slice(API_REL.length + 1)] : [];
    })
    .sort();
}

/** The commit `refs/tags/<tag>` names, or a thrown error naming the tag and what git said. */
function tagCommit(repo: string, tag: string): string {
  let said = '';
  let commit = '';
  try {
    commit = git(repo, ['rev-parse', '--verify', '--quiet', `refs/tags/${tag}^{commit}`]).toString('utf-8').trim();
  } catch (err) {
    said = String((err as { stderr?: unknown }).stderr ?? '').trim();
  }
  if (commit) return commit;
  throw new Error(
    `tag ${tag}, which ${FROZEN_MANIFEST} names, cannot be resolved in this clone, so the frozen copy ` +
      `cannot be compared with it. Fetch it with git fetch origin "refs/tags/${tag}:refs/tags/${tag}"` +
      (said ? ` (git said: ${said})` : '') + '.',
  );
}

/**
 * Compare the frozen copy under `<repoRoot>/site/public/api/v1/` with `site/public/api/` at the
 * tag its FROZEN.json names. Returns `absent` when there is no `v1/`, and `matches` when every
 * listed file but `openapi.json` is the tag's byte for byte; throws otherwise, naming each file.
 */
export function checkFrozenApiTag(repoRoot: string): FrozenTagResult {
  const apiDir = join(repoRoot, ...API_REL.split('/'));
  // Everything parse checks first, so a changed or unlisted file is named the same way here.
  if (verifyFrozenApi(apiDir).status === 'absent') return { status: 'absent' };
  const manifest = readFrozenManifest(apiDir)!;
  const tag = manifest.tag;
  const commit = tagCommit(repoRoot, tag);

  const problems: string[] = [];
  const skipped: string[] = [];
  let compared = 0;
  for (const rel of [...manifest.sha256.keys()].sort()) {
    if (rel === FROZEN_OPENAPI) {
      skipped.push(rel);
      continue;
    }
    compared += 1;
    const atTag = `${API_REL}/${rel}`;
    let type = '';
    try {
      type = git(repoRoot, ['cat-file', '-t', `${commit}:${atTag}`]).toString('utf-8').trim();
    } catch {
      // Not at the tag: git exits non-zero for a path the commit does not hold.
    }
    if (type !== 'blob') {
      problems.push(`api/${FROZEN_API_DIR}/${rel}: ${atTag} is not at tag ${tag}`);
      continue;
    }
    const tagged = git(repoRoot, ['cat-file', 'blob', `${commit}:${atTag}`]);
    if (!tagged.equals(readFileSync(join(apiDir, FROZEN_API_DIR, rel)))) {
      problems.push(`api/${FROZEN_API_DIR}/${rel}: differs from ${atTag} at tag ${tag}`);
    }
  }
  for (const name of topLevelFilesAt(repoRoot, commit)) {
    if (!manifest.sha256.has(name)) {
      problems.push(`api/${FROZEN_API_DIR}/${name}: missing from the copy, though ${API_REL}/${name} is at tag ${tag}`);
    }
  }
  if (problems.length > 0) {
    throw new Error(
      `the frozen v1 API is not what tag ${tag} holds: ${problems.join('; ')}. Every file but ` +
        `${FROZEN_OPENAPI} is a byte copy of ${API_REL}/<file> at the tag; restore one with ` +
        `git cat-file blob ${tag}:${API_REL}/<file> > ${API_REL}/${FROZEN_API_DIR}/<file>.`,
    );
  }
  return { status: 'matches', tag, compared, skipped };
}

/**
 * What the command prints and exits with, for `argv` (the arguments after the script) run
 * against `repoRoot`. Nothing reaches stdout unless it has been checked: on any failure stdout
 * is empty, so a caller capturing it gets nothing it could use.
 */
export function runCli(argv: string[], repoRoot: string): { code: number; stdout: string; stderr: string } {
  try {
    const unknown = argv.filter((a) => a !== '--print-tag');
    if (unknown.length > 0) throw new Error(`unknown argument ${JSON.stringify(unknown[0])}; the one option is --print-tag`);
    if (argv.includes('--print-tag')) {
      const manifest = readFrozenManifest(join(repoRoot, ...API_REL.split('/')));
      return { code: 0, stdout: manifest === null ? '' : `${manifest.tag}\n`, stderr: '' };
    }
    const result = checkFrozenApiTag(repoRoot);
    if (result.status === 'absent') {
      return {
        code: 0,
        stdout: `${LABEL}: there is no ${API_REL}/${FROZEN_API_DIR}/, so there is nothing to compare.\n`,
        stderr: '',
      };
    }
    const skipped =
      result.skipped.length > 0
        ? `; ${result.skipped.join(', ')} is emitted for /api/${FROZEN_API_DIR}/ rather than copied, so it was not compared`
        : '';
    return {
      code: 0,
      stdout:
        `${LABEL}: ${result.compared} files under ${API_REL}/${FROZEN_API_DIR}/ are byte for byte ` +
        `${API_REL}/ at tag ${result.tag}${skipped}.\n`,
      stderr: '',
    };
  } catch (err) {
    return { code: 1, stdout: '', stderr: `${LABEL}: ${err instanceof Error ? err.message : String(err)}\n` };
  }
}

function main(): void {
  const { code, stdout, stderr } = runCli(process.argv.slice(2), REPO_ROOT);
  process.stdout.write(stdout);
  process.stderr.write(stderr);
  process.exitCode = code;
}

if (runsAsMain(import.meta.url)) main();
