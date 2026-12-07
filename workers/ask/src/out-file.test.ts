/**
 * The scoring run's output file, in a fresh temporary directory per test. The
 * script deletes nothing: a name in use is refused before anything is sent, the
 * file is created only at the first write, and a name that appears in between
 * stops the run at that write.
 */
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { outFileProblem, outFileWriteProblem, outFileWriter } from './out-file.ts';

describe('the output file', () => {
  let dir: string;
  let path: string;
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'caail-out-file-'));
    path = join(dir, 'scores.json');
  });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  describe('before anything is sent', () => {
    it('refuses a name already in use, and leaves that file as it was', () => {
      writeFileSync(path, 'an earlier run');
      expect(outFileProblem(path)).toBe(`--out ${path} already exists. Name a new file.`);
      expect(readFileSync(path, 'utf8')).toBe('an earlier run');
    });

    it('refuses a name whose directory does not exist', () => {
      expect(outFileProblem(join(dir, 'missing', 'scores.json'))).toMatch(/its directory .* does not exist or cannot be written to/);
    });

    it('accepts a new name in a directory that exists, and creates nothing', () => {
      expect(outFileProblem(path)).toBeNull();
      expect(existsSync(path)).toBe(false);
    });
  });

  describe('the writer', () => {
    // A run refused after the check and before its first write (an index
    // check, a failed read) never wrote, so there is nothing to clean up.
    it('creates no file until it first writes, so a refused run leaves none', () => {
      outFileWriter(path);
      expect(existsSync(path), 'the writer created the file before its first write').toBe(false);
    });

    it('creates the file at the first write, and later writes replace its contents', () => {
      const out = outFileWriter(path);
      out.write('one\n');
      expect(readFileSync(path, 'utf8')).toBe('one\n');
      out.write('two\n');
      expect(readFileSync(path, 'utf8')).toBe('two\n');
    });

    // The race: the name was free at the check and taken by the first write.
    it('refuses at the first write a file that appeared after the check, and leaves it as it was', () => {
      expect(outFileProblem(path)).toBeNull();
      const out = outFileWriter(path);
      writeFileSync(path, 'someone else');
      expect(() => out.write('this run')).toThrow(expect.objectContaining({ code: 'EEXIST' }));
      expect(readFileSync(path, 'utf8')).toBe('someone else');
    });
  });

  describe('a failed write', () => {
    it('reports the race, naming the requests already sent', () => {
      const out = outFileWriter(path);
      writeFileSync(path, 'someone else');
      let error: unknown;
      try {
        out.write('this run');
      } catch (err) {
        error = err;
      }
      expect(error, 'the first write overwrote a file that appeared after the check').toBeDefined();
      expect(outFileWriteProblem(path, error, { workersAi: 9, vectorize: 4 })).toBe(
        `--out ${path} was created by something else after this run checked it, so this run stopped rather than overwrite it, ` +
          'and saved nothing. 13 requests had been sent (9 to Workers AI, 4 to Vectorize).',
      );
    });

    it('reports any other failure with its reason and the requests sent', () => {
      expect(outFileWriteProblem(path, new Error('ENOSPC: no space left on device'), { workersAi: 1, vectorize: 2 })).toBe(
        `--out ${path} could not be written (ENOSPC: no space left on device), so this run stopped. 3 requests had been sent (1 to Workers AI, 2 to Vectorize).`,
      );
    });
  });
});
