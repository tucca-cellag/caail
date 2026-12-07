/**
 * The scoring run's output file (scripts/score-questions.ts).
 *
 * The script never deletes a file. A name already in use is refused before
 * anything is sent (outFileProblem), and the file is created only at the first
 * write, with the `wx` flag, which fails rather than overwrite a file that
 * appeared after that check (outFileWriter). So a run refused before its first
 * write leaves nothing behind, and an earlier run's results are never
 * overwritten.
 *
 * Not imported by the Worker. Imports only node: modules, so the scoring
 * script runs it under Node's own type stripping.
 */
import { accessSync, constants, existsSync, statSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';

/**
 * Why `path` cannot be the output file, checked before anything is sent, or
 * null when it can: it must not exist yet, and its directory must exist and
 * be writable, so a run does not spend its requests and then fail to save.
 * It creates nothing.
 */
export function outFileProblem(path: string): string | null {
  if (existsSync(path)) return `--out ${path} already exists. Name a new file.`;
  const dir = dirname(path);
  try {
    if (!statSync(dir).isDirectory()) return `--out ${path}: ${dir} is not a directory.`;
    accessSync(dir, constants.W_OK);
  } catch (err) {
    return `--out ${path}: its directory ${dir} does not exist or cannot be written to (${(err as Error).message}).`;
  }
  return null;
}

export interface OutFileWriter {
  /**
   * Write `text` as the file's whole contents. The first write creates the
   * file with the `wx` flag and throws if a file of that name exists by then;
   * later writes replace what this writer wrote.
   */
  write(text: string): void;
}

/** A writer that creates `path` at its first write and not before. */
export function outFileWriter(path: string): OutFileWriter {
  let created = false;
  return {
    write(text) {
      writeFileSync(path, text, { flag: created ? 'w' : 'wx' });
      created = true;
    },
  };
}

/**
 * What a run says when a write to its output file fails, naming the requests
 * it had already sent. EEXIST comes only from the first write: a file of that
 * name appeared after the run checked it, so nothing of this run was saved.
 */
export function outFileWriteProblem(path: string, err: unknown, sent: { workersAi: number; vectorize: number }): string {
  const spent = `${sent.workersAi + sent.vectorize} requests had been sent (${sent.workersAi} to Workers AI, ${sent.vectorize} to Vectorize)`;
  if ((err as { code?: unknown } | null)?.code === 'EEXIST') {
    return (
      `--out ${path} was created by something else after this run checked it, so this run stopped rather than overwrite it, ` +
      `and saved nothing. ${spent}.`
    );
  }
  return `--out ${path} could not be written (${(err as Error)?.message ?? String(err)}), so this run stopped. ${spent}.`;
}
