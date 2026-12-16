/**
 * main-guard.test.ts: a CLI under site/scripts runs its `main()` when it is executed, however
 * the checkout is reached (tucca-cellag/caail-planning#869).
 *
 * A CLI module guards its `main()` so that a test can import it without running it. A guard
 * that compares `process.argv[1]` with the module's own URL by hand gets a symlinked checkout
 * wrong: the entry keeps the symlink while the module URL is the resolved real path, so the
 * guard answers "not main" and the command exits 0 having done nothing. For db:check that is a
 * guard passing without checking. `runsAsMain` in main-guard.ts compares real paths, and its
 * own cases are in add-item.test.ts.
 *
 * db:check is the one CLI run here for real, through a symlinked directory: it only reads.
 * The others write the live NDJSON or the canonical Markdown, or call outside services, so the
 * rest of site/scripts is held to `runsAsMain` by reading its source instead. And because the
 * CLIs outside db/ take `runsAsMain` from main-guard.ts so as not to load `node:sqlite`, the
 * last block checks which of the scripts package.json runs without that flag load it.
 */

import { afterAll, describe, expect, it } from 'vitest';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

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

/** Reading the entry this process was started on. Destructuring `process.argv` is not recognised. */
const READS_ENTRY = /process\.argv(?:\[1\]|\.at\(1\))/;

/** Naming the module's own location, which is what a hand-written guard compares the entry with. */
const NAMES_OWN_MODULE = /import\.meta\.(?:url|filename|dirname)\b/;

const GUARDED_BY_RUNS_AS_MAIN = /\brunsAsMain\(import\.meta\.url\)/;

/**
 * Each line of `text` that reads the entry, as `<line>: <code>`, when `text` also names its own
 * module: a script that holds both is deciding by hand whether it is the one being run, in
 * however many statements. Reading the entry for anything else (e2e-preflight's port probe
 * passes the port as it) names no module, so it is left alone.
 */
function handWrittenGuards(text: string): string[] {
  if (!NAMES_OWN_MODULE.test(text)) return [];
  return text.split('\n').flatMap((line, i) => (READS_ENTRY.test(line) ? [`${i + 1}: ${line.trim()}`] : []));
}

/** Every script under site/scripts that is not a test, keyed by its path from there. */
function scriptSources(): Array<{ file: string; text: string }> {
  return readdirSync(SCRIPTS, { recursive: true, encoding: 'utf-8' })
    .filter((f) => /\.[cm]?[jt]s$/.test(f) && !/\.test\.[cm]?[jt]s$/.test(f))
    .sort()
    .map((file) => ({ file, text: readFileSync(join(SCRIPTS, file), 'utf-8') }));
}

/**
 * Only the decision is held here. A CLI with no guard at all always runs, so it cannot exit 0
 * having done nothing; whether a script needs a guard is a question of whether a test imports
 * it, which is not this file's.
 */
describe('no script under site/scripts decides by hand whether it is the one being run', () => {
  it.each([
    ['the db scripts\' form', 'if (process.argv[1] === fileURLToPath(import.meta.url)) main();'],
    ['the parser scripts\' form', "const isMain = import.meta.url === pathToFileURL(process.argv[1] ?? '').href;"],
    ['a form wrapped over lines', 'const isMain =\n  import.meta.url ===\n  pathToFileURL(process.argv[1] ?? \'\').href;'],
    ['a form split over two statements', 'const entry = process.argv[1];\nconst isMain = entry === fileURLToPath(import.meta.url);'],
    ['a form reading the entry with at()', 'if (process.argv.at(1) === import.meta.filename) main();'],
  ])('recognises %s as decided by hand', (_form, source) => {
    expect(handWrittenGuards(source)).toHaveLength(1);
  });

  it.each([
    ['runsAsMain', 'if (runsAsMain(import.meta.url)) main();'],
    ['the entry read by a script that never names its own module', 'const port = Number(process.argv[1]);'],
    ['a script naming its own module that reads only its arguments', 'const HERE = fileURLToPath(import.meta.url);\nconst file = process.argv[2];'],
  ])('does not take %s for a decision made by hand', (_form, source) => {
    expect(handWrittenGuards(source)).toEqual([]);
  });

  it('finds no script that decides by hand', () => {
    const found = scriptSources().flatMap(({ file, text }) => handWrittenGuards(text).map((g) => `${file}:${g}`));
    expect(found, 'guard main() with runsAsMain(import.meta.url) from db/main-guard.ts, which compares real paths').toEqual([]);
  });

  it('reads the CLIs in both script directories, so the scan above is not passing on nothing', () => {
    const guarded = scriptSources().filter(({ text }) => GUARDED_BY_RUNS_AS_MAIN.test(text)).map(({ file }) => file);
    expect(guarded).toEqual(expect.arrayContaining(['db/check.ts', 'db/remove-item.ts', 'parser/generate-data.ts']));
  });
});

/** The scripts package.json runs as bare `tsx <script>`, so without `--experimental-sqlite`. */
function scriptsWithoutSqliteFlag(): Array<[string, string]> {
  const { scripts } = JSON.parse(readFileSync(join(SITE_ROOT, 'package.json'), 'utf-8')) as { scripts: Record<string, string> };
  return Object.entries(scripts).flatMap(([name, command]): Array<[string, string]> => {
    const script = /^tsx (scripts\/\S+\.ts)$/.exec(command)?.[1];
    return script ? [[name, script]] : [];
  });
}

/**
 * Imports `module` in a fresh process with no script entry, so its `main()` does not run, and
 * says whether `node:sqlite` loaded: Node warns on its first import where it is unflagged, and
 * refuses it where it is still behind the flag.
 */
function loadsSqlite(module: string): boolean {
  const run = spawnSync(TSX, ['-e', `import(${JSON.stringify(pathToFileURL(join(SITE_ROOT, module)).href)})`], {
    encoding: 'utf-8',
    env: { ...process.env, NODE_OPTIONS: '' },
  });
  expect(run.error, 'tsx could not be started').toBeUndefined();
  if (/SQLite is an experimental feature|No such built-in module: node:sqlite/.test(run.stderr)) return true;
  expect(run.status, `importing ${module} failed for another reason:\n${run.stderr}`).toBe(0);
  return false;
}

describe('the scripts package.json runs without --experimental-sqlite', () => {
  it('can be seen loading node:sqlite, by importing lib.ts, so a "no" below is an answer', () => {
    expect(loadsSqlite('scripts/db/lib.ts')).toBe(true);
  });

  it('include lint:papers and pnpm parse, so the list below is read from package.json', () => {
    expect(scriptsWithoutSqliteFlag().map(([name]) => name)).toEqual(expect.arrayContaining(['lint:papers', 'parse']));
  });

  it('can take runsAsMain from main-guard.ts without loading node:sqlite', () => {
    expect(loadsSqlite('scripts/db/main-guard.ts')).toBe(false);
  });

  // pnpm parse reads lib.ts through several of its modules (REPO_ROOT, the dataset readers), which
  // it did before any CLI outside db/ used runsAsMain. If it stops loading the driver, change
  // the expectation here rather than the code.
  it.each(scriptsWithoutSqliteFlag())('%s (%s) loads node:sqlite only if it is pnpm parse', (name, module) => {
    expect(loadsSqlite(module)).toBe(name === 'parse');
  });
});
