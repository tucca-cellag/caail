/**
 * add-item.test.ts: db:add while new items are paused until CAAIL v2, and the paths that
 * stay open around it.
 *
 * Every case that writes runs against fixture copies of the committed NDJSON and of the
 * repo files the checks and the emit read, so nothing here can write to the repo. Covered
 * in both directions: db:add refuses a new item of every type and writes nothing, while the
 * edit flow and db:remove still regenerate a held item; the shared check-emit-export tail
 * the pause will be lifted onto is exercised directly; and the hand-written statements of
 * the pause are held to the constant that enforces it.
 */

import { afterAll, afterEach, beforeAll, describe, it, expect, vi } from 'vitest';
import { spawnSync } from 'node:child_process';
import { cpSync, existsSync, mkdtempSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

import { parseCatalogFile } from '../parser/catalog.js';
import { importNdjson, exportNdjson, exitOnRefusal, runsAsMain, RefusalError, NDJSON_DIR, REPO_ROOT, SITE_ROOT, type Db } from './lib.js';
import { extractInventory } from './extract.js';
import { runChecks } from './check.js';
import { emitAll } from './emit-files.js';
import { addItem, removeItem, type ItemAdd } from './mutate.js';
import { checkAndRegenerate } from './regenerate.js';
import { DATASET_SPECIES_PATH } from './seed.js';
import { inspectStamp, stampPathFor } from './corpus-stamp.js';
import { dbAdd, NEW_ITEMS_PAUSED, NEW_ITEMS_PAUSED_MESSAGE } from './add-item.js';
import { dbRemove } from './remove-item.js';

/**
 * A fresh copy of what db:add and db:remove read and write: the NDJSON, every root-level
 * Markdown file (the DB-owned pages, and CLAUDE.md, CONTRIBUTING.md and Taxonomy.md, which
 * the checks read), and the two directories the checks and the emit walk.
 */
const scratch: string[] = [];
afterAll(() => { for (const d of scratch) rmSync(d, { recursive: true, force: true }); });

function fixture(): { ndjsonDir: string; root: string; speciesFile: string } {
  const base = mkdtempSync(join(tmpdir(), 'caail-add-item-'));
  scratch.push(base);
  const ndjsonDir = join(base, 'ndjson');
  const root = join(base, 'root');
  cpSync(NDJSON_DIR, ndjsonDir, { recursive: true });
  mkdirSync(root);
  for (const f of readdirSync(REPO_ROOT)) {
    if (f.endsWith('.md')) cpSync(join(REPO_ROOT, f), join(root, f));
  }
  for (const d of ['Datasets', 'ResearchAreas']) cpSync(join(REPO_ROOT, d), join(root, d), { recursive: true });
  const speciesFile = join(base, 'dataset-species.json');
  cpSync(DATASET_SPECIES_PATH, speciesFile);
  return { ndjsonDir, root, speciesFile };
}

/** Every file under `dirs`, keyed by path, so a before/after diff names what changed. */
function snapshot(...dirs: string[]): Map<string, string> {
  const out = new Map<string, string>();
  const walk = (dir: string, top: string) => {
    for (const name of readdirSync(dir)) {
      const p = join(dir, name);
      if (statSync(p).isDirectory()) walk(p, top);
      else out.set(`${relative(tmpdir(), top)}/${relative(top, p)}`, readFileSync(p, 'utf-8'));
    }
  };
  for (const d of dirs) walk(d, d);
  return out;
}

function changed(before: Map<string, string>, after: Map<string, string>): string[] {
  const keys = new Set([...before.keys(), ...after.keys()]);
  return [...keys].filter((k) => before.get(k) !== after.get(k)).sort();
}

/** The live NDJSON, imported once and only read: descriptors are built from it. */
let liveDb: Db | undefined;
const live = (): Db => (liveDb ??= importNdjson());

const anyGroup = (db: Db, type: 'software' | 'database') =>
  (db.prepare('SELECT grp FROM catalog WHERE item_id IN (SELECT id FROM items WHERE type=?) LIMIT 1').get(type) as { grp: string }).grp;
const anyMethod = (db: Db) => (db.prepare('SELECT label FROM methods ORDER BY ordinal LIMIT 1').get() as { label: string }).label;
const anyArea = (db: Db) => (db.prepare('SELECT label FROM areas ORDER BY ordinal LIMIT 1').get() as { label: string }).label;

/**
 * A held software entry that no curated input names (no DOI, no sibling DOIs, no manual
 * licence), so removing it leaves no dangling key in `dois-manual.json`, `dois-related.json`
 * or `licenses-manual.json` for db:check to report.
 */
const heldTool = (db: Db) => db.prepare(
  "SELECT c.item_id AS id, c.url AS url FROM catalog c JOIN items i ON i.id = c.item_id"
  + " WHERE i.type = 'software' AND c.doi IS NULL AND c.related_dois IS NULL"
  + " AND (c.license_source IS NULL OR c.license_source = 'auto') ORDER BY c.item_id LIMIT 1",
).get() as { id: string; url: string };

/**
 * One well-formed new item per catalog type, built from the live DB. "Add the same
 * descriptors through the shared tail" below shows each is valid, so their refusal is the
 * pause and not a validation error.
 */
function validDescriptors(): Array<[string, ItemAdd]> {
  const db = live();
  return [
    ['software', { type: 'software', name: 'ZzPausedTool', url: 'https://example.org/zz-paused-tool', group: anyGroup(db, 'software'), body: 'Summary: a new tool the pause refuses.' }],
    ['database', { type: 'database', name: 'ZzPausedDb', url: 'https://example.org/zz-paused-db', group: anyGroup(db, 'database'), body: 'Summary: a new database the pause refuses.' }],
    ['paper', { type: 'paper', raw: 'Paused, P. (2099). A new paper the pause refuses. *Journal of Tests, 1*(1), 1-2. https://doi.org/10.9999/paused', label: 'Paused 2099', cells: [{ method: anyMethod(db), area: anyArea(db) }] }],
  ];
}

/**
 * A dataset row whose synthetic Data cells fail db:check's vocabulary. Refused with the
 * pause message rather than the check's, it shows the pause comes before validation.
 */
function invalidDatasetRow(): ItemAdd {
  const db = live();
  const page = (db.prepare('SELECT page FROM dataset_rows LIMIT 1').get() as { page: string }).page;
  const header = extractInventory(join(REPO_ROOT, 'Datasets', `${page}.md`))!.header;
  return { type: 'dataset', page, cells: header.map((_, i) => (i === 0 ? 'Paused test study GSE999998' : `c${i}`)), species: ['cow'] };
}

describe.runIf(NEW_ITEMS_PAUSED)('db:add refuses a new item while new items are paused', () => {
  // One fixture for every refusal: a refusal writes nothing, so the cases cannot disturb
  // each other, and the first one that did write would fail on the shared snapshot.
  let paths: { ndjsonDir: string; root: string };
  let before: Map<string, string>;
  beforeAll(() => {
    paths = fixture();
    before = snapshot(paths.ndjsonDir, paths.root);
  });

  it.each([...validDescriptors(), ['dataset row with invalid cells', invalidDatasetRow()] as [string, ItemAdd]])(
    'refuses a new %s and writes nothing',
    (_type, spec) => {
      let err: unknown;
      try { dbAdd(spec, paths); } catch (e) { err = e; }

      expect(err, 'db:add added a new item while new items are paused').toBeInstanceOf(Error);
      const message = (err as Error).message;
      expect(message).toMatch(/new items are paused until CAAIL v2/);
      expect(message).toMatch(/edits to existing items still work/i);
      expect(changed(before, snapshot(paths.ndjsonDir, paths.root)), 'db:add wrote files while refusing').toEqual([]);
    },
  );

  it('names no system outside this repository in its message', () => {
    expect(NEW_ITEMS_PAUSED_MESSAGE).not.toMatch(/radar|pipeline|board|intake|planning|zotero/i);
  });

  it('refuses from the command line before it reads the descriptor file', () => {
    const cli = fileURLToPath(new URL('./add-item.ts', import.meta.url));
    const run = spawnSync(join(SITE_ROOT, 'node_modules', '.bin', 'tsx'), [cli, join(tmpdir(), 'caail-no-such-descriptor.json')], {
      encoding: 'utf-8',
      env: { ...process.env, NODE_OPTIONS: '--experimental-sqlite --no-warnings' },
    });
    expect(run.status).toBe(1);
    expect(run.stderr.trim(), 'db:add read the descriptor before refusing').toBe(NEW_ITEMS_PAUSED_MESSAGE);
  });
});

describe.runIf(!NEW_ITEMS_PAUSED)('db:add adds a new item once the pause is lifted', () => {
  it.each(validDescriptors())('adds a new %s and regenerates', (_type, spec) => {
    const paths = fixture();
    const { id, written } = dbAdd(spec, paths);

    expect(written.length).toBeGreaterThan(0);
    expect(importNdjson(paths.ndjsonDir).prepare('SELECT 1 FROM items WHERE id = ?').get(id)).toBeDefined();
  });
});

describe('the db CLIs run when executed, however they are named', () => {
  /** runsAsMain for a module at `<dir>/cli.ts`, with `entry` as process.argv[1]. */
  function asMain(entry: (dir: string) => string, siblings: string[] = []): boolean {
    const dir = mkdtempSync(join(tmpdir(), 'caail-db-link-'));
    scratch.push(dir);
    for (const f of ['cli.ts', ...siblings]) writeFileSync(join(dir, f), '');
    const saved = process.argv[1];
    process.argv[1] = entry(dir);
    try {
      return runsAsMain(pathToFileURL(join(dir, 'cli.ts')).href);
    } finally {
      process.argv[1] = saved;
    }
  }

  it('says main for the module itself, and for it named without its extension', () => {
    expect(asMain((d) => join(d, 'cli.ts'))).toBe(true);
    expect(asMain((d) => join(d, 'cli'))).toBe(true);
  });

  it('says not main, rather than throwing, for an entry that is no path at all', () => {
    expect(asMain(() => join(tmpdir(), 'caail-no-such-dir', 'x'))).toBe(false);
  });

  it('says not main for a sibling sharing the module name with another extension', () => {
    expect(asMain((d) => join(d, 'cli.js'), ['cli.js'])).toBe(false);
  });

  it('says main for the module named with the .js extension it does not have', () => {
    // tsx resolves `cli.js` to `cli.ts` (the ESM convention), so an entry naming a .js
    // file that is not there is this module.
    expect(asMain((d) => join(d, 'cli.js'))).toBe(true);
  });

  /**
   * The id the spawned db:remove is asked to remove. These runs use the real CLI, which reads
   * and writes the live NDJSON and repo, so the id must be one no item can carry: `slugify`
   * lowercases and turns spaces into hyphens, so no minted id holds a capital or a space, and
   * the CLI can only refuse it.
   */
  const NO_SUCH_ID = 'sw:NO SUCH ITEM';

  /** Runs db:remove at `cli` on NO_SUCH_ID, and checks it ran and refused by message alone. */
  function expectRefusal(cli: string, how: string): void {
    const run = spawnSync(join(SITE_ROOT, 'node_modules', '.bin', 'tsx'), [cli, NO_SUCH_ID], {
      encoding: 'utf-8',
      env: { ...process.env, NODE_OPTIONS: '--experimental-sqlite --no-warnings' },
    });
    expect(run.status, `db:remove ${how} exited without running`).toBe(1);
    expect(run.stderr.trim(), 'db:remove printed more than its refusal').toBe(`removeItem: no item '${NO_SUCH_ID}'`);
  }

  it('runs the CLI when the checkout is reached through a symlink, rather than exiting 0', () => {
    const link = join(mkdtempSync(join(tmpdir(), 'caail-db-link-')), 'db');
    scratch.push(dirname(link));
    symlinkSync(fileURLToPath(new URL('.', import.meta.url)), link, 'dir');
    expectRefusal(join(link, 'remove-item.ts'), 'run through a symlink');
  });

  it.each(['remove-item', 'remove-item.js'])('runs the CLI when it is named %s, rather than exiting 0', (name) => {
    expectRefusal(fileURLToPath(new URL(`./${name}`, import.meta.url)), `named ${name}`);
  });

  it('prints db:remove\'s usage error alone when it is given no id', () => {
    const run = spawnSync(join(SITE_ROOT, 'node_modules', '.bin', 'tsx'), [fileURLToPath(new URL('./remove-item.ts', import.meta.url))], {
      encoding: 'utf-8',
      env: { ...process.env, NODE_OPTIONS: '--experimental-sqlite --no-warnings' },
    });
    expect(run.status).toBe(1);
    expect(run.stderr.trim()).toBe('usage: db:remove <id>   (e.g. sw:oldtool, paper:123)');
  });
});

describe('a db CLI prints a refusal alone and lets a bug keep its stack', () => {
  afterEach(() => { vi.restoreAllMocks(); });

  it('prints a RefusalError by its message and exits 1', () => {
    const printed = vi.spyOn(console, 'error').mockImplementation(() => {});
    vi.spyOn(process, 'exit').mockImplementation(((code?: number) => { throw new Error(`exit ${code}`); }) as never);

    expect(() => exitOnRefusal(new RefusalError('db:remove: refused'))).toThrow('exit 1');
    expect(printed.mock.calls).toEqual([['db:remove: refused']]);
  });

  it('rethrows any other error, printing nothing and not exiting', () => {
    const printed = vi.spyOn(console, 'error').mockImplementation(() => {});
    const exit = vi.spyOn(process, 'exit').mockImplementation(((code?: number) => { throw new Error(`exit ${code}`); }) as never);
    const bug = new TypeError("Cannot read properties of undefined (reading 'rel')");

    expect(() => exitOnRefusal(bug)).toThrow(bug);
    expect(printed).not.toHaveBeenCalled();
    expect(exit).not.toHaveBeenCalled();
  });
});

describe('the check-emit-export tail the pause will be lifted onto', () => {
  it.each(validDescriptors())('adds the same new %s into the fixture, so the descriptor is valid', (_type, spec) => {
    const paths = fixture();
    const db = importNdjson(paths.ndjsonDir);
    const id = addItem(db, spec);

    const { written } = checkAndRegenerate(db, `adding ${id}`, paths);

    expect(written.length).toBeGreaterThan(0);
    expect(importNdjson(paths.ndjsonDir).prepare('SELECT 1 FROM items WHERE id = ?').get(id)).toBeDefined();
  });

  it('throws, writing nothing, when a check fails', () => {
    const paths = fixture();
    const before = snapshot(paths.ndjsonDir, paths.root);
    const db = importNdjson(paths.ndjsonDir);
    const id = addItem(db, invalidDatasetRow());

    expect(() => checkAndRegenerate(db, `db:add: integrity check failed after adding ${id}`, paths))
      .toThrow(/integrity check failed after adding ds:gse999998 — nothing written:\n {2}✗ dataset_rows/);
    expect(changed(before, snapshot(paths.ndjsonDir, paths.root))).toEqual([]);
    expect(existsSync(stampPathFor(paths.ndjsonDir)), 'a refused change stamped the NDJSON').toBe(false);
  });
});

describe('changes to held items stay open while new items are paused', () => {
  it('the edit flow regenerates an edited held entry and passes the checks', () => {
    const paths = fixture();
    const db = importNdjson(paths.ndjsonDir);
    const held = heldTool(db);
    db.prepare('UPDATE catalog SET body_md = ? WHERE item_id = ?').run('Summary: an edited description of a held tool.', held.id);

    expect(runChecks(db, paths.root).filter((r) => !r.ok)).toEqual([]);
    emitAll(db, paths.root);
    exportNdjson(db, paths.ndjsonDir);

    const again = importNdjson(paths.ndjsonDir);
    expect((again.prepare('SELECT body_md FROM catalog WHERE item_id = ?').get(held.id) as { body_md: string }).body_md)
      .toBe('Summary: an edited description of a held tool.');
    const entry = parseCatalogFile(join(paths.root, 'Software.md'), 'Software.md').find((e) => e.url === held.url);
    expect(entry?.summary).toContain('an edited description of a held tool');
  });

  it('db:remove removes a held item and regenerates', () => {
    const paths = fixture();
    const held = heldTool(importNdjson(paths.ndjsonDir));

    const { written } = dbRemove(held.id, paths);

    expect(written).toContain('Software.md');
    expect(importNdjson(paths.ndjsonDir).prepare('SELECT 1 FROM items WHERE id = ?').get(held.id)).toBeUndefined();
    expect(parseCatalogFile(join(paths.root, 'Software.md'), 'Software.md').some((e) => e.url === held.url)).toBe(false);
    // The tail stamps what it exported, so the tree is ready to commit and parse dates it
    // (tucca-cellag/caail-planning#655). The stamp lands beside the fixture's NDJSON, not the repo's.
    expect(inspectStamp(paths.ndjsonDir).problem).toBeNull();
    expect(stampPathFor(paths.ndjsonDir).startsWith(tmpdir())).toBe(true);
  });

  it('db:remove says what it already wrote when the stamp cannot be written, and names db:stamp', () => {
    const paths = fixture();
    const held = heldTool(importNdjson(paths.ndjsonDir));
    mkdirSync(stampPathFor(paths.ndjsonDir));

    expect(() => dbRemove(held.id, paths)).toThrow(
      /Markdown \(\d+ files\) and the NDJSON were written, but the corpus stamp was not: .*could not be written.*db:stamp/s,
    );
    expect(parseCatalogFile(join(paths.root, 'Software.md'), 'Software.md').some((e) => e.url === held.url)).toBe(false);
  });
});

describe('the hand-written statements of the pause agree with NEW_ITEMS_PAUSED', () => {
  it.each([
    '.claude/skills/caail-db-authoring/SKILL.md',
    '.claude/skills/zotero-to-caail-sync/SKILL.md',
    'CONTRIBUTING.md',
  ])('%s', (file) => {
    // Whitespace is flattened first, in both directions, since a hard-wrapped statement can
    // break anywhere in a phrase.
    const flat = readFileSync(join(REPO_ROOT, file), 'utf-8').replace(/\s+/g, ' ');
    if (NEW_ITEMS_PAUSED) {
      expect(flat.includes('paused until CAAIL v2'), `${file} does not say new items are paused until CAAIL v2, while db:add refuses them`).toBe(true);
    } else {
      // Every statement of the pause, in whatever words, names a pause ("are paused", "while
      // the pause holds") or says something waits for v2, so the lifted direction looks for
      // any of those rather than for the one phrase the top note uses.
      const left = [...flat.matchAll(/.{0,40}(?:\bpause[ds]?\b|until CAAIL v2|wait for v2).{0,40}/gi)].map((m) => m[0]);
      expect(left, `${file} still states the pause after db:add stopped refusing`).toEqual([]);
    }
  });
});

/**
 * A dataset's `species` column is held to dataset-species.json by db:check, so a command that adds or removes a dataset
 * moves its key in that file, and leaves the file as it was when it refuses (tucca-cellag/caail-planning#907).
 */
describe('a dataset and its key in dataset-species.json', () => {
  const keys = (file: string) => (JSON.parse(readFileSync(file, 'utf-8')) as { datasets: Record<string, string[]> }).datasets;
  /** A Fish row no curated input names but this file, as `heldTool` is for the catalog. */
  const row = () => (live().prepare("SELECT item_id AS id, page, cells_json FROM dataset_rows WHERE page='Fish' AND subseries IS NULL ORDER BY item_id LIMIT 1")
    .get() as { id: string; page: string; cells_json: string });

  it('db:remove takes the key with the row', () => {
    const paths = fixture();
    const { id } = row();
    expect(keys(paths.speciesFile)[id]).toBeDefined();
    dbRemove(id, paths);
    expect(keys(paths.speciesFile)[id]).toBeUndefined();
    expect(importNdjson(paths.ndjsonDir).prepare('SELECT COUNT(*) n FROM dataset_rows WHERE item_id=?').get(id)).toEqual({ n: 0 });
  });

  it('a row added through the tail db:add uses passes every check with its key, and fails without it', () => {
    const paths = fixture();
    const { cells_json, page } = row();
    const cells = JSON.parse(cells_json) as string[];
    const at = extractInventory(join(paths.root, 'Datasets', 'Fish.md'))!.header;
    cells[at.indexOf('Data')] = '[`PRJNA99999999`](https://www.ncbi.nlm.nih.gov/bioproject/?term=PRJNA99999999)';
    cells[at.indexOf('Paper')] = '[DOI](https://doi.org/10.9999/new-row)';
    cells[at.indexOf('Species')] = '*Danio rerio*';
    const spec: ItemAdd = { type: 'dataset', page, cells, species: ['fish', 'zebrafish'] };
    const before = readFileSync(paths.speciesFile, 'utf-8');
    const refused = importNdjson(paths.ndjsonDir);
    addItem(refused, spec);
    expect(() => checkAndRegenerate(refused, 'x', paths)).toThrow(/differ from dataset-species\.json/);
    const db = importNdjson(paths.ndjsonDir);
    const id = addItem(db, spec);
    checkAndRegenerate(db, 'x', paths, { id, species: spec.species });
    expect(keys(paths.speciesFile)[id]).toEqual(['fish', 'zebrafish']);
    expect(readFileSync(paths.speciesFile, 'utf-8')).not.toBe(before);
  });

  it('leaves the file as it was, byte for byte, when a check refuses', () => {
    const paths = fixture();
    const before = readFileSync(paths.speciesFile, 'utf-8');
    const db = importNdjson(paths.ndjsonDir);
    const id = addItem(db, invalidDatasetRow());
    expect(() => checkAndRegenerate(db, 'x', paths, { id, species: ['cow'] })).toThrow(/nothing written/);
    expect(readFileSync(paths.speciesFile, 'utf-8')).toBe(before);
  });

  // Round 6 of the review: the file used to be written before the checks and put back when they refused, so a
  // command stopped while they ran (Ctrl-C) left the key in the file and not in the NDJSON. The checks now read a
  // copy in the temp directory, and the real file is written only as the export begins.
  it('leaves the real file as it was while the checks run, so a command stopped then changes nothing', () => {
    const paths = fixture();
    const before = readFileSync(paths.speciesFile, 'utf-8');
    const db = importNdjson(paths.ndjsonDir);
    const id = addItem(db, invalidDatasetRow());
    // The real file, read each time the checks prepare a statement.
    const seen: string[] = [];
    const watched = new Proxy(db, {
      get(target, key) {
        if (key === 'prepare') seen.push(readFileSync(paths.speciesFile, 'utf-8'));
        const value = Reflect.get(target, key, target) as unknown;
        return typeof value === 'function' ? value.bind(target) : value;
      },
    });
    expect(() => checkAndRegenerate(watched, 'x', paths, { id, species: ['cow'] })).toThrow(/nothing written/);
    expect(seen.length).toBeGreaterThan(0);
    expect(seen.filter((text) => text !== before).length, 'readings of the real file that differ from it before').toBe(0);
  });

  // The other half of round 6's fix: the file is written as the export begins, so an export that fails leaves the
  // file ahead of the NDJSON, which db:check refuses, and never the NDJSON ahead of the file, which
  // db:reseed-axes would settle by wiping the dataset's species.
  it('writes the file just before the NDJSON, so a failed export leaves the file ahead of it', () => {
    const paths = fixture();
    const { id } = row();
    const db = importNdjson(paths.ndjsonDir);
    removeItem(db, id);
    const table = join(paths.ndjsonDir, 'dataset_rows.ndjson');
    rmSync(table);
    mkdirSync(table);
    expect(() => checkAndRegenerate(db, 'x', paths, { id, species: null })).toThrow(/EISDIR/);
    expect(keys(paths.speciesFile)[id]).toBeUndefined();
  });

  // Round 2 of the review: the file used to be put back for any throw, so a stamp that failed after the
  // NDJSON was written left the row's species in the NDJSON and not in the file, which db:reseed-axes
  // would then have wiped. From the export on, the file has to stay with the NDJSON.
  it('keeps the key when the throw comes after the NDJSON is written, so the two still agree', () => {
    const paths = fixture();
    const { id } = row();
    mkdirSync(stampPathFor(paths.ndjsonDir));
    expect(() => dbRemove(id, paths)).toThrow(/the NDJSON and dataset-species\.json were written, but the corpus stamp was not/);
    expect(keys(paths.speciesFile)[id]).toBeUndefined();
    expect(importNdjson(paths.ndjsonDir).prepare('SELECT COUNT(*) n FROM dataset_rows WHERE item_id=?').get(id)).toEqual({ n: 0 });
  });

  // Round 7 of the review: a file the command could not parse crashed it with the parser's own error, naming no file.
  it.each([
    ['a merge conflict left in it', (f: string) => writeFileSync(f, '<<<<<<< HEAD\n{}\n')],
    ['no "datasets" object', (f: string) => writeFileSync(f, '{"rows": {}}\n')],
    ['the file gone', (f: string) => rmSync(f)],
  ] as [string, (f: string) => void][])('refuses, naming the file, with %s, and writes nothing', (_what, spoil) => {
    const paths = fixture();
    spoil(paths.speciesFile);
    const { id } = row();
    let thrown: unknown;
    try { dbRemove(id, paths); } catch (err) { thrown = err; }
    expect(thrown).toBeInstanceOf(RefusalError);
    expect((thrown as Error).message).toContain(`${paths.speciesFile} `);
    expect(importNdjson(paths.ndjsonDir).prepare('SELECT COUNT(*) n FROM dataset_rows WHERE item_id=?').get(id)).toEqual({ n: 1 });
  });

  it('writes the file as the committed one is written, so an untouched key moves nothing', () => {
    const paths = fixture();
    const before = readFileSync(paths.speciesFile, 'utf-8');
    checkAndRegenerate(importNdjson(paths.ndjsonDir), 'x', paths, { id: 'ds:no-such-dataset', species: null });
    expect(readFileSync(paths.speciesFile, 'utf-8')).toBe(before);
  });

  // Round 2 of the review: db:add and db:remove dropped every passing check's warning, so a dataset naming a
  // species with no entry in species.json was never prompted for one, as db:check prompts.
  it('returns the warnings db:check prints, such as a species with no entry', () => {
    const paths = fixture();
    const { id } = row();
    const file = JSON.parse(readFileSync(paths.speciesFile, 'utf-8')) as { datasets: Record<string, string[]> };
    file.datasets[id] = [...file.datasets[id]!, 'no such animal'];
    writeFileSync(paths.speciesFile, `${JSON.stringify(file, null, 1)}\n`);
    const db = importNdjson(paths.ndjsonDir);
    db.prepare('UPDATE dataset_rows SET species = ? WHERE item_id = ?').run(JSON.stringify(file.datasets[id]), id);
    const { warnings } = checkAndRegenerate(db, 'x', paths);
    expect(warnings.some((w) => /no entry in species\.json for: .*no such animal \(1 dataset\(s\)\)/.test(w)), warnings.join('\n')).toBe(true);
  });

  it('refuses a dataset descriptor with no species', () => {
    const spec = { type: 'dataset', page: 'Fish', cells: ['x'] } as unknown as ItemAdd;
    expect(() => addItem(importNdjson(), spec)).toThrow(/needs a `species` list/);
  });
});
