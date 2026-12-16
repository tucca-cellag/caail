/**
 * regenerate.ts: the shared tail of db:add and db:remove. After either CLI has mutated the
 * DB, this runs the integrity checks, then writes the canonical Markdown, then exports the
 * NDJSON and stamps it and the id map. A failed check writes nothing, and so does a failed emit,
 * since `emitAll` computes every file, throwing on a bad state, before it writes any. The export is not atomic with
 * the emit, though: if writing the NDJSON fails after the Markdown is written, the Markdown
 * is ahead of the NDJSON until the command runs again cleanly, and `lint-papers.yml`'s sync
 * guard reports the mismatch in the meantime. Nor is the stamp atomic with either: if it cannot be
 * written, the Markdown and the NDJSON already are, and the refusal says so and names `db:stamp`,
 * since `db:check` and `pnpm parse` refuse the stale stamp until it runs.
 *
 * A dataset's key in `dataset-species.json` moves with it (`DatasetSpeciesChange`). The checks read the
 * changed file from a copy in the OS's temp directory, and the real file is written only as the NDJSON
 * export begins, so a refused command, or one stopped during the checks (Ctrl-C), leaves it as it was.
 * It is written just before the export rather than after, so that an export which fails leaves the file
 * ahead of the NDJSON, which `db:check` refuses until the command runs again. The other order would leave
 * the NDJSON ahead of the file, the one direction `db:reseed-axes` cannot repair, since the reseed folds
 * the file onto the column and would wipe the dataset's species.
 */

import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { exportNdjson, NDJSON_DIR, RefusalError, type Db } from './lib.js';
import { runChecks } from './check.js';
import { stampAfterWriting } from './corpus-stamp.js';
import { emitAll } from './emit-files.js';
import { DATASET_SPECIES_PATH } from './seed.js';

/**
 * Where the tail reads and writes. `ndjsonDir` is the NDJSON it exports to; `root` is the
 * repo the checks read and the Markdown is written into. Both default to the repo, and are
 * injectable so a test can point them at fixture copies.
 */
export interface RegeneratePaths {
  ndjsonDir?: string;
  root?: string;
  /** `dataset-species.json`, which an added or removed dataset's key is written to or taken from. */
  speciesFile?: string;
}

/**
 * A dataset an add or a remove touches: its key in `dataset-species.json` is set to `species`, or deleted
 * for null. The `species` column is held to that file by `checkSpecies`, so neither command can touch a
 * dataset without it.
 */
export interface DatasetSpeciesChange {
  id: string;
  species: string[] | null;
}

/** What the tail wrote, and the warnings of the checks that passed, which `db:check` would print beside them. */
export interface Regenerated {
  written: string[];
  warnings: string[];
}

/**
 * `dataset-species.json`'s text with one key set or deleted, written as the committed file is, keys sorted. Refuses,
 * naming the file, one it cannot read or parse, or that holds no `datasets` object (a merge conflict left in it, say),
 * since the command has written nothing yet and the file is what to repair.
 */
function withSpeciesKey(path: string, change: DatasetSpeciesChange): string {
  let file: { datasets?: unknown } | null;
  try {
    file = JSON.parse(readFileSync(path, 'utf-8')) as { datasets?: unknown } | null;
  } catch (err) {
    throw new RefusalError(`${path} could not be read as JSON (${err instanceof Error ? err.message : String(err)}): repair it and run the command again. Nothing was written.`);
  }
  if (typeof file?.datasets !== 'object' || file.datasets === null || Array.isArray(file.datasets)) {
    throw new RefusalError(`${path} holds no "datasets" object: repair it and run the command again. Nothing was written.`);
  }
  const datasets = { ...(file.datasets as Record<string, string[]>) };
  if (change.species === null) delete datasets[change.id];
  else datasets[change.id] = change.species;
  const sorted = Object.fromEntries(Object.entries(datasets).sort(([a], [b]) => (a < b ? -1 : 1)));
  return `${JSON.stringify({ ...file, datasets: sorted }, null, 1)}\n`;
}

/**
 * Check `db`, then regenerate from it, then stamp the exported NDJSON (corpus-stamp.ts), so the
 * tree is ready to commit with the stamp dating it. Returns the canonical files written and the
 * passing checks' warnings, such as a species with no entry in `species.json`, which is the prompt to add
 * one. Throws, writing nothing, when a check fails; `failure` opens the message, e.g.
 * "db:remove: integrity check failed after removing sw:x". `species`, for a dataset, moves its key in
 * `dataset-species.json` as the module header says.
 */
export function checkAndRegenerate(
  db: Db, failure: string, paths: RegeneratePaths = {}, species?: DatasetSpeciesChange,
): Regenerated {
  const speciesFile = paths.speciesFile ?? DATASET_SPECIES_PATH;
  const changed = species ? withSpeciesKey(speciesFile, species) : null;
  const copyDir = changed === null ? null : mkdtempSync(join(tmpdir(), 'caail-dataset-species-'));
  const checked = copyDir === null ? speciesFile : join(copyDir, 'dataset-species.json');
  try {
    // Inside the try, so a copy that cannot be written still has its directory removed.
    if (changed !== null) writeFileSync(checked, changed);
    const results = runChecks(db, paths.root, checked);
    const bad = results.filter((r) => !r.ok);
    if (bad.length) {
      throw new RefusalError(`${failure} — nothing written:\n${bad.map((r) => `  ✗ ${r.label}: ${r.detail}`).join('\n')}`);
    }
    const written = emitAll(db, paths.root);
    const ndjsonDir = paths.ndjsonDir ?? NDJSON_DIR;
    if (changed !== null) writeFileSync(speciesFile, changed);
    exportNdjson(db, ndjsonDir);
    const markdown = `The canonical Markdown (${written.length} files)`;
    stampAfterWriting(ndjsonDir, species
      ? `${markdown}, the NDJSON and dataset-species.json were written`
      : `${markdown} and the NDJSON were written`);
    return { written, warnings: results.flatMap((r) => (r.warn ? [r.warn] : [])) };
  } finally {
    if (copyDir !== null) rmSync(copyDir, { recursive: true, force: true });
  }
}
