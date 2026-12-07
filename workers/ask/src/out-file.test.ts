/**
 * The scoring run's output file, in a fresh temporary directory per test: a
 * refused run removes the empty file it created, and never a file it did not
 * create or one it wrote to.
 */
import { appendFileSync, existsSync, mkdtempSync, readFileSync, renameSync, rmSync, unlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createOutFile } from './out-file.ts';

describe('the output file', () => {
  let dir: string;
  let path: string;
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'caail-out-file-'));
    path = join(dir, 'scores.json');
  });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  it('is created empty, before anything is written', () => {
    createOutFile(path);
    expect(readFileSync(path, 'utf8')).toBe('');
  });

  it('refuses a name already in use, and leaves that file as it was', () => {
    writeFileSync(path, 'an earlier run');
    expect(() => createOutFile(path)).toThrow(/EEXIST/);
    expect(readFileSync(path, 'utf8')).toBe('an earlier run');
  });

  it('is removed by a refused run while still empty, so its name can be used again', () => {
    const out = createOutFile(path);
    expect(out.discardIfEmpty()).toBe(true);
    expect(existsSync(path)).toBe(false);
    expect(() => createOutFile(path)).not.toThrow();
  });

  it('is kept once the run has written to it, even if what it wrote is empty', () => {
    const out = createOutFile(path);
    out.write('{"questions":[]}\n');
    expect(out.discardIfEmpty()).toBe(false);
    expect(readFileSync(path, 'utf8')).toBe('{"questions":[]}\n');

    const other = join(dir, 'empty.json');
    const blank = createOutFile(other);
    blank.write('');
    expect(blank.discardIfEmpty()).toBe(false);
    expect(existsSync(other)).toBe(true);
  });

  it('is kept when something else has written to it', () => {
    const out = createOutFile(path);
    appendFileSync(path, 'not this run');
    expect(out.discardIfEmpty()).toBe(false);
    expect(readFileSync(path, 'utf8')).toBe('not this run');
  });

  // Same name, another file: moved away, and an empty one made in its place by
  // someone else. It is not the file this run created, so not this run's to
  // remove. The original is moved rather than deleted, so it keeps its inode
  // and the new file cannot be given the same one.
  it('leaves an empty file at its path that this run did not create', () => {
    const out = createOutFile(path);
    renameSync(path, join(dir, 'moved.json'));
    writeFileSync(path, '');
    expect(out.discardIfEmpty()).toBe(false);
    expect(existsSync(path)).toBe(true);
    expect(existsSync(join(dir, 'moved.json'))).toBe(true);
  });

  it('does not throw when the file is already gone', () => {
    const out = createOutFile(path);
    unlinkSync(path);
    expect(out.discardIfEmpty()).toBe(false);
  });
});
