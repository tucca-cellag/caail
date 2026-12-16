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
 * last block checks which of the scripts package.json runs without `--experimental-sqlite`
 * reach it.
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

/** The entry this process was started on, read directly. */
const ENTRY = String.raw`process\.argv(?:\[1\]|\.at\(1\))`;

/** The module's own location, which is what a hand-written guard compares the entry with. */
const OWN_MODULE = String.raw`import\.meta\.(?:url|filename|dirname)\b`;

/**
 * A name bound to the entry, so a guard split over statements is still seen: `const entry =
 * process.argv[1]` (a type annotation allowed), or `const [, entry] = process.argv`. Only a
 * direct binding counts: `Number(process.argv[1])` makes a number, not another name for it.
 */
const ENTRY_BINDING = new RegExp(
  String.raw`\b(?:const|let|var)\s+(?:([A-Za-z_$][\w$]*)\s*(?::[^=;]+)?=\s*${ENTRY}|\[\s*,\s*([A-Za-z_$][\w$]*)[^\]]*\]\s*=\s*process\.argv\b)`,
  'g',
);

const GUARDED_BY_RUNS_AS_MAIN = /\brunsAsMain\(import\.meta\.url\)/;

/**
 * `text` with its comments blanked, line breaks kept so line numbers hold: a doc comment may
 * name the entry and `import.meta.url` together (main-guard.ts's naturally would) without
 * comparing anything. A line comment counts only at a line's start or after whitespace, so a
 * URL in a string keeps its `//`.
 */
function withoutComments(text: string): string {
  return text
    .replace(/\/\*[\s\S]*?\*\//g, (c) => c.replace(/[^\n]/g, ' '))
    .replace(/(^|\s)\/\/.*$/gm, '$1');
}

/**
 * Each place `text` decides by hand whether it is the one being run, as `<line>: <code>`: the
 * entry, or a name bound to it, compared (`===`, `!==`, `==` or `!=`) with the module's own
 * location within one statement, in either order and however it wraps. A script that reads the
 * entry for something else, as e2e-preflight's port probe does, compares it with no module
 * location, so it is left alone whatever else the file names.
 */
function handWrittenGuards(text: string): string[] {
  const code = withoutComments(text);
  const names = [...code.matchAll(ENTRY_BINDING)].map((m) => (m[1] ?? m[2]).replace(/\$/g, '\\$'));
  const entry = [ENTRY, ...names.map((n) => String.raw`(?<![\w$.])${n}(?![\w$])`)].join('|');
  const near = String.raw`[^;]{0,200}?`;
  const guard = new RegExp(
    String.raw`(?:${entry})${near}[!=]==?${near}${OWN_MODULE}|${OWN_MODULE}${near}[!=]==?${near}(?:${entry})`,
    'g',
  );
  return [...code.matchAll(guard)].map((m) => `${code.slice(0, m.index).split('\n').length}: ${m[0].replace(/\s+/g, ' ')}`);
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
    ['a form with a typed binding', 'const entry: string | undefined = process.argv[1];\nif (entry !== fileURLToPath(import.meta.url)) process.exit(0);'],
    ['a form destructuring process.argv', 'const [, script] = process.argv;\nif (script === fileURLToPath(import.meta.url)) main();'],
    ['a form reading the entry with at()', 'if (process.argv.at(1) === import.meta.filename) main();'],
  ])('recognises %s as decided by hand', (_form, source) => {
    expect(handWrittenGuards(source)).toHaveLength(1);
  });

  it.each([
    ['runsAsMain', 'if (runsAsMain(import.meta.url)) main();'],
    [
      'the entry read for something else in a file that names its own module',
      'const HERE = fileURLToPath(import.meta.url);\nconst probe = `const port = Number(process.argv[1]); connect(port);`;',
    ],
    ['a script naming its own module that reads only its arguments', 'const HERE = fileURLToPath(import.meta.url);\nconst file = process.argv[2];'],
    [
      'main-guard.ts\'s shape, with comments naming both',
      '/** Call it as runsAsMain(import.meta.url), never as process.argv[1] === import.meta.url. */\n'
        + 'export function runsAsMain(moduleUrl: string): boolean {\n'
        + '  const entry = process.argv[1];\n'
        + '  return realpathSync(entry) === realpathSync(fileURLToPath(moduleUrl)); // not import.meta.url\n'
        + '}',
    ],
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

/** A file under scripts/ that a package.json command runs, with or without a leading `./`. */
const RUNS_FILE = /(?:^|\s)(?:\.\/)?(scripts\/\S+?\.[cm]?[jt]s)(?=\s|$)/g;

const packageJsonScripts = (): Record<string, string> =>
  (JSON.parse(readFileSync(join(SITE_ROOT, 'package.json'), 'utf-8')) as { scripts: Record<string, string> }).scripts;

interface PackageScript { name: string; file: string; sqliteFlag: boolean }

/**
 * Each file under scripts/ a package.json script runs, whatever runs it and whatever flags or
 * arguments it takes, and whether the command passes `--experimental-sqlite`. A command that runs
 * another script by name (`pnpm parse && astro build`) names no file: it is covered as that one.
 */
function packageScripts(): PackageScript[] {
  return Object.entries(packageJsonScripts()).flatMap(([name, command]) =>
    [...command.matchAll(RUNS_FILE)].map((m) => ({ name, file: m[1], sqliteFlag: command.includes('--experimental-sqlite') })));
}

const withoutSqliteFlag = (): PackageScript[] => packageScripts().filter((s) => !s.sqliteFlag);

/**
 * Imports `file` in a fresh process with no script entry, so its `main()` does not run, and with
 * `node:sqlite` switched off (`--no-experimental-sqlite`), and says whether the import reaches
 * it: Node then refuses `node:sqlite` with ERR_UNKNOWN_BUILTIN_MODULE. Reading that refusal,
 * rather than the experimental-feature warning, keeps the answer when a Node makes the module
 * stable and drops the warning; a Node that drops the switch fails here as "another reason".
 */
function loadsSqlite(file: string): boolean {
  const run = spawnSync(TSX, ['-e', `import(${JSON.stringify(pathToFileURL(join(SITE_ROOT, file)).href)})`], {
    encoding: 'utf-8',
    env: { ...process.env, NODE_OPTIONS: '--no-experimental-sqlite' },
  });
  expect(run.error, 'tsx could not be started').toBeUndefined();
  if (run.status !== 0 && run.stderr.includes('No such built-in module: node:sqlite')) return true;
  expect(run.status, `importing ${file} failed for another reason:\n${run.stderr}`).toBe(0);
  return false;
}

describe('the scripts package.json runs without --experimental-sqlite', () => {
  // This control is what shows loadsSqlite still answers. If it fails, fix loadsSqlite, never
  // the expectations below: a check that has stopped seeing the driver would turn every one of
  // them into "does not reach it", and flipping parse's to match would leave the block asserting
  // nothing.
  it('can be seen reaching node:sqlite, by importing lib.ts, so a "no" below is an answer', () => {
    expect(loadsSqlite('scripts/db/lib.ts')).toBe(true);
  });

  it('are every script whose command names a file under scripts/ without the flag', () => {
    const read = new Set(packageScripts().map((s) => s.name));
    const unread = Object.entries(packageJsonScripts())
      .filter(([name, command]) => command.includes('scripts/') && !read.has(name))
      .map(([name]) => name);
    expect(unread, 'a command names a file under scripts/ in a form RUNS_FILE does not read').toEqual([]);
    expect(withoutSqliteFlag().map((s) => s.name)).toEqual(expect.arrayContaining(['lint:papers', 'parse']));
  });

  it('can be imported without running: each guards its main() with runsAsMain', () => {
    const unguarded = withoutSqliteFlag()
      .filter((s) => !GUARDED_BY_RUNS_AS_MAIN.test(readFileSync(join(SITE_ROOT, s.file), 'utf-8')))
      .map((s) => `${s.name} (${s.file})`);
    expect(unguarded, 'importing these to check them would run them: guard their main() with runsAsMain, or pass --experimental-sqlite if they need the driver').toEqual([]);
  });

  it('can take runsAsMain from main-guard.ts without reaching node:sqlite', () => {
    expect(loadsSqlite('scripts/db/main-guard.ts')).toBe(false);
  });

  // pnpm parse reaches lib.ts through several of its modules (REPO_ROOT, the dataset readers),
  // which it did before any CLI outside db/ used runsAsMain. If it stops reaching the driver
  // while the control above still passes, change its expectation here.
  it.each(withoutSqliteFlag())('$name ($file) reaches node:sqlite only if it is pnpm parse', ({ name, file }) => {
    expect(loadsSqlite(file)).toBe(name === 'parse');
  });
});
