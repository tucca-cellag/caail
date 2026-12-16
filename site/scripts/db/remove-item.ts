/**
 * remove-item.ts (db:remove) — remove one item by its frozen id. Rebuilds the DB
 * from committed NDJSON, deletes the item and its dependent rows (a paper's id is
 * retired, never reused), runs the integrity guards, and — only if clean — writes
 * the updated NDJSON + canonical Markdown and stamps the NDJSON and id map. Commit them together.
 *
 *   NODE_OPTIONS='--experimental-sqlite --no-warnings' pnpm --dir site db:remove <id>
 *   e.g.  pnpm --dir site db:remove sw:oldtool
 */

import { exitOnRefusal, importNdjson, RefusalError, runsAsMain } from './lib.js';
import { removeItem } from './mutate.js';
import { checkAndRegenerate, type Regenerated, type RegeneratePaths } from './regenerate.js';

/**
 * Remove one item and regenerate. Returns the canonical files written and the passing checks'
 * warnings. Throws, writing nothing, when the id is unknown or a guard fails.
 */
export function dbRemove(id: string, paths: RegeneratePaths = {}): Regenerated {
  const db = importNdjson(paths.ndjsonDir);
  removeItem(db, id);
  const species = id.startsWith('ds:') ? { id, species: null } : undefined;
  return checkAndRegenerate(db, `db:remove: integrity check failed after removing ${id}`, paths, species);
}

function main(): void {
  const id = process.argv[2];
  let result: Regenerated;
  try {
    if (!id) throw new RefusalError('usage: db:remove <id>   (e.g. sw:oldtool, paper:123)');
    result = dbRemove(id);
  } catch (err) {
    exitOnRefusal(err);
  }
  console.log(`Removed ${id}. Regenerated ${result.written.length} canonical files + NDJSON, and stamped it and any id map.`);
  for (const w of result.warnings) console.log(`warning: ${w}`);
  console.log(
    'Review the diff, run pnpm --dir site parse, then commit the Markdown, the NDJSON, ' +
      'site/db/corpus-stamp.json, site/db/id-map.json if it changed, site/scripts/db/dataset-species.json for a dataset, and what parse changed ' +
      'under site/public/ together.',
  );
}

if (runsAsMain(import.meta.url)) main();
