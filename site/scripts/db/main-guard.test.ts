/**
 * main-guard.test.ts: a CLI under site/scripts runs its `main()` when it is executed, however
 * the checkout is reached (tucca-cellag/caail-planning#869).
 *
 * A CLI module guards its `main()` so that a test can import it without running it. A guard
 * that compares `process.argv[1]` with the module's own URL by hand gets a symlinked checkout
 * wrong: the entry keeps the symlink while the module URL is the resolved real path, so the
 * guard answers "not main" and the command exits 0 having done nothing. For db:check that is a
 * guard passing without checking. `runsAsMain` in lib.ts compares real paths, and its own cases
 * are in add-item.test.ts.
 *
 * db:check is the one CLI run here for real, through a symlinked directory: it only reads.
 * The others write the live NDJSON or the canonical Markdown, so they are held to
 * `runsAsMain` by reading their source instead.
 */

import { afterAll, describe, expect, it } from 'vitest';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { SITE_ROOT } from './lib.js';

const HERE = fileURLToPath(new URL('.', import.meta.url)); // site/scripts/db/
const TSX = join(SITE_ROOT, 'node_modules', '.bin', 'tsx');

const scratch: string[] = [];
afterAll(() => { for (const d of scratch) rmSync(d, { recursive: true, force: true }); });

describe('db:check run through a symlinked checkout', () => {
  it('runs its checks and reports them, rather than exiting 0 having checked nothing', () => {
    const link = join(mkdtempSync(join(tmpdir(), 'caail-db-link-')), 'db');
    scratch.push(dirname(link));
    symlinkSync(HERE, link, 'dir');

    const run = spawnSync(TSX, [join(link, 'check.ts')], {
      encoding: 'utf-8',
      env: { ...process.env, NODE_OPTIONS: '--experimental-sqlite --no-warnings' },
    });

    expect(run.error, 'tsx could not be started').toBeUndefined();
    // Whether the live checks pass is db:check's business, not this test's: either summary
    // line shows it ran. A skipped main() prints nothing at all and exits 0.
    expect(run.stdout, `db:check through a symlink printed no report and exited ${run.status}`)
      .toMatch(/^CAAIL DB integrity \+ drift check\n/);
    expect(run.stdout.trimEnd()).toMatch(/\n(✓ all checks passed|✗ \d+ check\(s\) FAILED)$/);
  });
});

const SCRIPTS = join(SITE_ROOT, 'scripts');

/**
 * A main guard written by hand: `process.argv[1]` and the module's own URL compared in one
 * statement, in either order and however it wraps (`process.argv[1] ===
 * fileURLToPath(import.meta.url)`, or `import.meta.url === pathToFileURL(process.argv[1] ??
 * '').href`). Bounded by the statement's `;` so two unrelated lines cannot pair up.
 */
const HAND_WRITTEN_GUARD = /process\.argv\[1\][^;]{0,200}?import\.meta\.url|import\.meta\.url[^;]{0,200}?process\.argv\[1\]/g;

const GUARDED_BY_RUNS_AS_MAIN = /\brunsAsMain\(import\.meta\.url\)/;

/** Each hand-written guard in `text`, as `<line>: <the guard>`. */
function handWrittenGuards(text: string): string[] {
  return [...text.matchAll(HAND_WRITTEN_GUARD)].map((m) =>
    `${text.slice(0, m.index).split('\n').length}: ${m[0].replace(/\s+/g, ' ')}`);
}

/** Every script under site/scripts that is not a test, keyed by its path from there. */
function scriptSources(): Array<{ file: string; text: string }> {
  return readdirSync(SCRIPTS, { recursive: true, encoding: 'utf-8' })
    .filter((f) => /\.[cm]?[jt]s$/.test(f) && !/\.test\.[cm]?[jt]s$/.test(f))
    .sort()
    .map((file) => ({ file, text: readFileSync(join(SCRIPTS, file), 'utf-8') }));
}

describe('every CLI under site/scripts guards its main() with runsAsMain', () => {
  it.each([
    ['the db scripts\' form', 'if (process.argv[1] === fileURLToPath(import.meta.url)) main();'],
    ['the parser scripts\' form', "const isMain = import.meta.url === pathToFileURL(process.argv[1] ?? '').href;"],
    ['a form wrapped over lines', 'const isMain =\n  import.meta.url ===\n  pathToFileURL(process.argv[1] ?? \'\').href;'],
  ])('recognises %s as written by hand', (_form, source) => {
    expect(handWrittenGuards(source)).toHaveLength(1);
  });

  it.each([
    ['runsAsMain', 'if (runsAsMain(import.meta.url)) main();'],
    ['process.argv[1] used for something else', 'process.argv[1] = entry(dir);'],
    ['the two named in separate statements', "const HERE = fileURLToPath(import.meta.url);\nconst entry = process.argv[1];"],
  ])('does not take %s for a guard written by hand', (_form, source) => {
    expect(handWrittenGuards(source)).toEqual([]);
  });

  it('finds no guard written by hand', () => {
    const found = scriptSources().flatMap(({ file, text }) => handWrittenGuards(text).map((g) => `${file}:${g}`));
    expect(found, 'guard main() with runsAsMain(import.meta.url) from db/lib.ts, which compares real paths').toEqual([]);
  });

  it('reads the CLIs in both script directories, so the scan above is not passing on nothing', () => {
    const guarded = scriptSources().filter(({ text }) => GUARDED_BY_RUNS_AS_MAIN.test(text)).map(({ file }) => file);
    expect(guarded).toEqual(expect.arrayContaining(['db/check.ts', 'db/remove-item.ts', 'parser/generate-data.ts']));
  });
});
