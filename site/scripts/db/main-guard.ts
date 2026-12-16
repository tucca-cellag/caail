/**
 * main-guard.ts: how a CLI module under site/scripts tells whether it is the script this
 * process was started on, so it runs its `main()` only when executed and not when a test
 * imports it.
 *
 * Its own module, importing only path and file helpers, because the CLIs outside db/ need it
 * too. lib.ts, which re-exports it for the db CLIs, also imports `node:sqlite`, and a parser
 * CLI that imported it from there would load a database driver it never uses: on a Node where
 * `node:sqlite` is still behind `--experimental-sqlite` the import throws before the CLI does
 * anything, and on others it prints an experimental-feature warning. Import nothing here
 * beyond `node:` path and file modules. main-guard.test.ts holds the scripts package.json
 * runs without that flag to it.
 */

import { realpathSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

/**
 * Whether the module at `moduleUrl` is the script this process was started on, so a CLI
 * module runs its `main()` only when executed and not when a test imports it. A wrong "no"
 * makes the CLI exit 0 having done nothing, so an entry that exists is compared by real path
 * (it keeps a symlink the module URL has resolved). An entry that does not exist as written
 * may be the module named without its extension, or with one it does not have, which a
 * runner resolves itself (tsx given `scripts/db/remove-item`, or `scripts/db/remove-item.js`
 * by the ESM convention), so only then are both extensions ignored. An entry that resolves
 * neither way cannot be this module, and the answer is "not main" rather than an error
 * thrown while the module is imported.
 */
export function runsAsMain(moduleUrl: string): boolean {
  const entry = process.argv[1];
  if (!entry) return false;
  const modulePath = realpathSync(fileURLToPath(moduleUrl));
  try {
    return realpathSync(entry) === modulePath;
  } catch {
    // Not there as written: compare it with the module by name, extensions aside.
  }
  const stem = (path: string) => path.replace(/\.[cm]?[jt]sx?$/, '');
  try {
    return join(realpathSync(dirname(entry)), stem(basename(entry))) === stem(modulePath);
  } catch {
    return false;
  }
}
