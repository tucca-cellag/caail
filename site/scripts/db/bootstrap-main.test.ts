/**
 * bootstrap-main.test.ts: db:bootstrap's `main()` refuses, before it seeds or writes anything,
 * when the id map lists an id the committed NDJSON still holds as a live item.
 *
 * `main()` reads this checkout's id map and writes this checkout's NDJSON, so both are replaced
 * here. The id map's reader returns a made-up reservation holding one committed id, and the
 * NDJSON export throws, so a `main()` that went on past the refusal fails the test without
 * writing a byte. Both are module mocks, which apply to a whole file, hence a file of its own.
 */

import { describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const reservation = vi.hoisted(() => ({ ids: new Set<string>() }));

vi.mock('./id-map.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./id-map.js')>()),
  reservedV1Ids: () => reservation.ids,
}));
vi.mock('./lib.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./lib.js')>()),
  exportNdjson: vi.fn(() => {
    throw new Error('main() went on to write the NDJSON');
  }),
}));

import { exportNdjson, NDJSON_DIR } from './lib.js';
import { main } from './bootstrap.js';

describe('db:bootstrap main()', () => {
  it('refuses, writing nothing, when the id map lists an id the committed NDJSON holds as live', () => {
    // Checked first: with the export replaced, a main() that does not refuse cannot write the real NDJSON.
    expect(vi.isMockFunction(exportNdjson)).toBe(true);
    const committed = readFileSync(join(NDJSON_DIR, 'items.ndjson'), 'utf-8').split('\n').filter((l) => l.trim())
      .map((l) => (JSON.parse(l) as { id: string }).id);
    const live = committed.find((id) => id.startsWith('report:'));
    expect(live, 'the committed NDJSON holds no report to reserve').toBeDefined();
    reservation.ids = new Set([live!, 'sw:fixture-not-live']);

    const exit = vi.spyOn(process, 'exit').mockImplementation(((code?: number) => {
      throw new Error(`process.exit(${code})`);
    }) as never);
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      expect(() => main()).toThrow('process.exit(1)');
      expect(exit).toHaveBeenCalledWith(1);
      const printed = error.mock.calls.map((c) => String(c[0])).join('\n');
      expect(printed).toContain(`${live} is still a live item`);
      expect(printed).not.toContain('sw:fixture-not-live');
      expect(exportNdjson).not.toHaveBeenCalled();
    } finally {
      exit.mockRestore();
      error.mockRestore();
    }
  });
});
