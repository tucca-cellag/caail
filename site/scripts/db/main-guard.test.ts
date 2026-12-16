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
 */

import { afterAll, describe, expect, it } from 'vitest';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, symlinkSync } from 'node:fs';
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
