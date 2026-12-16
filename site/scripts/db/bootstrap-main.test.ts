/**
 * bootstrap-main.test.ts: db:bootstrap's `main()` refuses, before it seeds or writes anything,
 * when the id map lists an id the committed NDJSON still holds as a live item.
 *
 * Before it refuses, `main()` reads two things: the id map under `REPO_ROOT` and `items.ndjson`
 * under `NDJSON_DIR`. Both point here into a temp directory this file writes, so the test holds
 * its own live id and its own map rather than borrowing an id from whatever the committed corpus
 * happens to hold, and `main()` reads the map through the same path it reads in a real run. The
 * NDJSON export throws, so a `main()` that went on past the refusal fails the test without
 * writing a byte. All of it is module mocks, which apply to a whole file, hence a file of its own.
 */

import { afterAll, describe, expect, it, vi } from 'vitest';
import { mkdirSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';

vi.mock('./lib.js', async (importOriginal) => {
  const { mkdtempSync } = await import('node:fs');
  const { tmpdir } = await import('node:os');
  const path = await import('node:path');
  const root = mkdtempSync(path.join(tmpdir(), 'caail-bootstrap-main-'));
  return {
    ...(await importOriginal<typeof import('./lib.js')>()),
    REPO_ROOT: root,
    NDJSON_DIR: path.join(root, 'site', 'db', 'ndjson'),
    exportNdjson: vi.fn(() => {
      throw new Error('main() went on to write the NDJSON');
    }),
  };
});

import { exportNdjson, NDJSON_DIR, REPO_ROOT } from './lib.js';
import { idMapPathOf, stillLiveProblem } from './id-map.js';
import { main } from './bootstrap.js';

afterAll(() => rmSync(REPO_ROOT, { recursive: true, force: true }));

/** The live id the fixture's items.ndjson holds and its id map lists. */
const LIVE = 'report:fixture-live';

/** Write the fixture: an items.ndjson holding `LIVE` and one other id, and an id map holding `entries`. */
function writeFixture(entries: object[]): void {
  mkdirSync(NDJSON_DIR, { recursive: true });
  const rows = [
    { id: LIVE, type: 'report', slug: 'fixture-live' },
    { id: 'sw:fixture-kept', type: 'software', slug: 'fixture-kept' },
  ];
  writeFileSync(join(NDJSON_DIR, 'items.ndjson'), rows.map((r) => JSON.stringify(r)).join('\n') + '\n');
  mkdirSync(dirname(idMapPathOf(REPO_ROOT)), { recursive: true });
  writeFileSync(idMapPathOf(REPO_ROOT), JSON.stringify({ entries }));
}

const retired = (v1Id: string) => ({
  kind: 'retired', v1Id, doi: null, url: null, title: 'Fixture item', reason: 'Made-up reason: leaves.', date: '2026-01-15',
});

/** Run `main()`, expecting it to exit 1, and return what it printed to stderr. */
function refusalOfMain(): string {
  const exit = vi.spyOn(process, 'exit').mockImplementation(((code?: number) => {
    throw new Error(`process.exit(${code})`);
  }) as never);
  const error = vi.spyOn(console, 'error').mockImplementation(() => {});
  try {
    expect(() => main()).toThrow('process.exit(1)');
    expect(exit).toHaveBeenCalledWith(1);
    return error.mock.calls.map((c) => String(c[0])).join('\n');
  } finally {
    exit.mockRestore();
    error.mockRestore();
  }
}

describe('db:bootstrap main()', () => {
  it('refuses, writing nothing, when the id map lists an id the committed NDJSON holds as live', () => {
    // Checked first: with these replaced, a main() that does not refuse cannot touch the real corpus.
    expect(vi.isMockFunction(exportNdjson)).toBe(true);
    expect(REPO_ROOT).toContain('caail-bootstrap-main-');
    expect(NDJSON_DIR.startsWith(REPO_ROOT)).toBe(true);
    writeFixture([retired(LIVE), retired('sw:fixture-not-live')]);

    const printed = refusalOfMain();
    expect(printed).toContain(`\n  - ${stillLiveProblem({ v1Id: LIVE, kind: 'retired' })}`);
    expect(printed).not.toContain('sw:fixture-not-live');
    expect(printed).not.toContain('sw:fixture-kept');
    expect(exportNdjson).not.toHaveBeenCalled();
    expect(readdirSync(NDJSON_DIR), 'main() wrote into the NDJSON directory').toEqual(['items.ndjson']);
  });

  it('tells a renamed entry\'s item to move to its successor, as db:check does, never to be removed', () => {
    const renamed = { ...retired(LIVE), kind: 'renamed', successor: 'report:fixture-new' };
    writeFixture([renamed]);

    const printed = refusalOfMain();
    expect(printed).toContain(`\n  - ${stillLiveProblem(renamed)}`);
    expect(printed).toContain(`${LIVE} (renamed) is still a live item`);
    expect(printed).toContain('move the item to report:fixture-new');
    expect(printed).not.toContain('db:remove');
    expect(exportNdjson).not.toHaveBeenCalled();
  });
});
