/**
 * The scoring run's output file (scripts/score-questions.ts). It is created
 * before anything is sent, so a name already in use is refused while nothing
 * has been spent, and it is removed again when the run is refused before
 * anything was written to it, so a refused run does not leave an empty file
 * that blocks reusing its name.
 *
 * Not imported by the Worker. Imports only node: modules, so the scoring
 * script runs it under Node's own type stripping.
 */
import { closeSync, openSync, statSync, unlinkSync, writeFileSync } from 'node:fs';

export interface OutFile {
  path: string;
  /** Replace the file's contents with `text`. */
  write(text: string): void;
  /**
   * Remove the file if it is still the empty file this handle created: nothing
   * was written through the handle, it is the same file (device and inode),
   * and it is empty. True when it was removed. Never throws.
   */
  discardIfEmpty(): boolean;
}

/**
 * Create `path`, which must not exist yet: it throws if it does, and leaves
 * that file alone. Only a file this function created can be discarded, and
 * only through the handle it returns, so a file the run did not create is
 * never removed.
 */
export function createOutFile(path: string): OutFile {
  closeSync(openSync(path, 'wx'));
  const created = statSync(path);
  let written = false;
  return {
    path,
    write(text) {
      writeFileSync(path, text);
      written = true;
    },
    discardIfEmpty() {
      if (written) return false;
      try {
        const now = statSync(path);
        if (now.dev !== created.dev || now.ino !== created.ino || now.size !== 0) return false;
        unlinkSync(path);
        return true;
      } catch {
        return false;
      }
    },
  };
}
