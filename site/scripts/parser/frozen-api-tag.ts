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
 * with `git cat-file blob`. `openapi.json` is not a byte copy: it is compared, byte for byte,
 * with `frozenOpenApi` of the tag's `site/public/api/openapi.json`, which ties its schemas,
 * descriptions and every URL in it to the tag. And the copy must be whole: every file
 * directly in `site/public/api/` at the tag must be in the manifest. Files in a subdirectory
 * there are not required. The manifest's recorded `pathPrefix` must be where the site serves the
 * copy today, `PATH_PREFIX` + `v1/`: parse checks the copy against the recorded one so a new site
 * base cannot take the deploy down, and this is where the move is caught instead.
 * Every entry under `site/public/api/` at the tag, at any depth, must be
 * a regular file (mode 100644 or 100755): a symbolic link's blob is its target's name, so a
 * copy of what it points at could never match it, and a submodule has no bytes at all.
 *
 * It fails closed. A tag this clone cannot resolve under `refs/tags/`, a branch of the same
 * name included, or a directory that is not a git repository, fails rather than passes, so
 * `lint-papers.yml` fetches the tag before running it. A git that cannot be run or does not
 * finish fails too, naming git rather than the tag or the copy. When there is no `site/public/api/v1/`
 * it compares nothing and passes, which needs no git.
 */

import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import {
  FROZEN_API_DIR,
  FROZEN_MANIFEST,
  FROZEN_OPENAPI,
  frozenOpenApi,
  readFrozenManifest,
  verifyFrozenApi,
} from './frozen-api.js';
import { PATH_PREFIX } from './openapi.js';
import { REPO_ROOT, runsAsMain } from '../db/lib.js';

const LABEL = 'api:check-frozen';
/** The agent API's directory, relative to the repository root, as git names it at the tag. */
const API_REL = 'site/public/api';

/** What the comparison found: no frozen copy, or one whose every copied file is the tag's. */
export type FrozenTagResult =
  | { status: 'absent' }
  | { status: 'matches'; tag: string; compared: number };

/** The environment git runs in: no repository inherited from a hook. */
function gitEnv(): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...process.env };
  for (const v of ['GIT_DIR', 'GIT_WORK_TREE', 'GIT_INDEX_FILE', 'GIT_OBJECT_DIRECTORY', 'GIT_COMMON_DIR']) delete env[v];
  return env;
}

/**
 * git failing to run or to finish: not found, not executable, or killed by a signal. Unlike git
 * exiting non-zero, which is git's answer, it says nothing about the tag or the copy, so no
 * caller may report it as a problem with either.
 */
class GitFailed extends Error {}

/**
 * Run git with `args` and return its stdout as bytes. No cap on its size: a frozen file can be
 * larger than execFileSync's default 1 MiB, which would fail the read with ENOBUFS. When git runs
 * and exits non-zero, execFileSync's own error is thrown, with its numeric `status`. Anything
 * else throws a GitFailed naming the command, how it failed and what git wrote to stderr.
 */
function runGit(args: string[]): Buffer {
  try {
    return execFileSync('git', args, {
      stdio: ['ignore', 'pipe', 'pipe'],
      env: gitEnv(),
      maxBuffer: Number.POSITIVE_INFINITY,
    });
  } catch (err) {
    const e = err as { status?: unknown; signal?: unknown; code?: unknown; stderr?: unknown; message?: unknown };
    if (typeof e.status === 'number' && e.signal == null && e.code === undefined) throw err;
    const how =
      typeof e.code === 'string'
        ? `could not be run (${e.code})`
        : typeof e.signal === 'string'
          ? `was killed by ${e.signal}`
          : `did not finish (${String(e.message)})`;
    const said = String(e.stderr ?? '').trim();
    throw new GitFailed(
      `git itself failed: git ${args.join(' ')} ${how}${said ? `, and said: ${said}` : ''}. ` +
        'That says nothing about the tag or the frozen copy: check that git is installed and on PATH, then run this again.',
    );
  }
}

/** Run git in `repo`, as runGit does. */
const git = (repo: string, args: string[]): Buffer => runGit(['-C', repo, ...args]);

/** The modes git gives a regular file. */
const REGULAR_FILE_MODES = new Set(['100644', '100755']);

/**
 * Every entry under `site/public/api/` at `commit`, at any depth, with its mode and its path
 * relative to that directory, sorted by path. Directories are walked, not listed.
 */
function entriesAt(repo: string, commit: string): Array<{ mode: string; rel: string }> {
  const listing = git(repo, ['ls-tree', '-r', '-z', commit, '--', `${API_REL}/`]).toString('utf-8');
  return listing
    .split('\0')
    .filter(Boolean)
    .map((entry) => {
      // `<mode> <type> <object>\t<path>`. Split at the first tab only: with -z the path is written
      // as it is, and a path may hold a tab of its own.
      const tab = entry.indexOf('\t');
      const meta = entry.slice(0, tab);
      const path = entry.slice(tab + 1);
      return { mode: meta.split(' ')[0]!, rel: path.slice(API_REL.length + 1) };
    })
    .sort((a, b) => (a.rel < b.rel ? -1 : 1));
}

/**
 * Why git would refuse `refs/tags/<tag>` as a ref name, or null when it accepts it. Asked of
 * `git check-ref-format`, so a name `FROZEN_TAG` lets through is still checked by git itself.
 * Throws when git itself fails, which is no answer about the name.
 */
export function tagRefProblem(tag: string): string | null {
  try {
    runGit(['check-ref-format', `refs/tags/${tag}`]);
    return null;
  } catch (err) {
    if (err instanceof GitFailed) throw err;
    return `git check-ref-format refuses refs/tags/${tag}, so ${JSON.stringify(tag)} is not a name git gives a tag`;
  }
}

/** The commit `refs/tags/<tag>` names, or a thrown error naming the tag and what git said. */
function tagCommit(repo: string, tag: string): string {
  let said = '';
  let commit = '';
  try {
    commit = git(repo, ['rev-parse', '--verify', '--quiet', `refs/tags/${tag}^{commit}`]).toString('utf-8').trim();
  } catch (err) {
    if (err instanceof GitFailed) throw err;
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
export function checkFrozenApiTag(
  repoRoot: string,
  /** Where the site serves the copy today; a test passes another to stand for a moved site base. */
  servedAt = `${PATH_PREFIX}${FROZEN_API_DIR}/`,
): FrozenTagResult {
  const apiDir = join(repoRoot, ...API_REL.split('/'));
  // Everything parse checks first, so a changed or unlisted file is named the same way here.
  if (verifyFrozenApi(apiDir).status === 'absent') return { status: 'absent' };
  const manifest = readFrozenManifest(apiDir)!;
  const tag = manifest.tag;
  const refProblem = tagRefProblem(tag);
  if (refProblem) throw new Error(`the tag ${FROZEN_MANIFEST} names: ${refProblem}`);
  const commit = tagCommit(repoRoot, tag);

  const problems: string[] = [];
  if (manifest.pathPrefix !== servedAt) {
    problems.push(
      `${FROZEN_MANIFEST} records pathPrefix ${manifest.pathPrefix}, but the site now serves the copy under ` +
        `${servedAt} (PATH_PREFIX + "${FROZEN_API_DIR}/"), and the copy's ${FROZEN_OPENAPI} describes the old ` +
        `prefix. Re-derive it with frozenOpenApi(<${API_REL}/${FROZEN_OPENAPI} at tag ${tag}>, { tag: "${tag}", ` +
        `mirrorBase: "${manifest.mirrorBase}", sourcePrefix: "${manifest.sourcePrefix}", pathPrefix: "${servedAt}" }), ` +
        `write it to ${API_REL}/${FROZEN_API_DIR}/${FROZEN_OPENAPI}, and record pathPrefix "${servedAt}" and ` +
        `the file's new sha256 in ${FROZEN_MANIFEST}`,
    );
  }
  let compared = 0;
  for (const rel of [...manifest.sha256.keys()].sort()) {
    compared += 1;
    const atTag = `${API_REL}/${rel}`;
    let type: string;
    try {
      type = git(repoRoot, ['cat-file', '-t', `${commit}:${atTag}`]).toString('utf-8').trim();
    } catch (err) {
      if (err instanceof GitFailed) throw err;
      // git exits non-zero for a path the commit does not hold.
      problems.push(`api/${FROZEN_API_DIR}/${rel}: ${atTag} is not at tag ${tag}`);
      continue;
    }
    if (type !== 'blob') {
      problems.push(`api/${FROZEN_API_DIR}/${rel}: ${atTag} at tag ${tag} is a ${type}, not a file`);
      continue;
    }
    const tagged = git(repoRoot, ['cat-file', 'blob', `${commit}:${atTag}`]);
    let expected: Buffer = tagged;
    if (rel === FROZEN_OPENAPI) {
      try {
        const at = {
          tag,
          mirrorBase: manifest.mirrorBase,
          sourcePrefix: manifest.sourcePrefix,
          pathPrefix: manifest.pathPrefix,
        };
        expected = Buffer.from(frozenOpenApi(tagged.toString('utf-8'), at), 'utf-8');
      } catch (err) {
        problems.push(`api/${FROZEN_API_DIR}/${rel}: ${(err as Error).message}`);
        continue;
      }
    }
    if (!expected.equals(readFileSync(join(apiDir, FROZEN_API_DIR, rel)))) {
      problems.push(
        `api/${FROZEN_API_DIR}/${rel}: differs from ${atTag} at tag ${tag}` +
          (rel === FROZEN_OPENAPI ? `, rewritten for /api/${FROZEN_API_DIR}/ (frozenOpenApi)` : ''),
      );
    }
  }
  for (const { mode, rel } of entriesAt(repoRoot, commit)) {
    if (!REGULAR_FILE_MODES.has(mode)) {
      problems.push(`${API_REL}/${rel} at tag ${tag}: mode ${mode}, not a regular file`);
    } else if (!rel.includes('/') && !manifest.sha256.has(rel)) {
      problems.push(`api/${FROZEN_API_DIR}/${rel}: missing from the copy, though ${API_REL}/${rel} is at tag ${tag}`);
    }
  }
  if (problems.length > 0) {
    throw new Error(
      `the frozen v1 API is not what tag ${tag} holds: ${problems.join('; ')}. Every file but ` +
        `${FROZEN_OPENAPI} is a byte copy of ${API_REL}/<file> at the tag; restore one with ` +
        `git cat-file blob ${tag}:${API_REL}/<file> > ${API_REL}/${FROZEN_API_DIR}/<file>. ` +
        `${FROZEN_OPENAPI} is frozenOpenApi (frozen-api.ts) of the tag's.`,
    );
  }
  return { status: 'matches', tag, compared };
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
    return {
      code: 0,
      stdout:
        `${LABEL}: ${result.compared} files under ${API_REL}/${FROZEN_API_DIR}/ are byte for byte ` +
        `${API_REL}/ at tag ${result.tag}, ${FROZEN_OPENAPI} as rewritten for /api/${FROZEN_API_DIR}/.\n`,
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
