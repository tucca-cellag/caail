/**
 * The scoring script's output file, with the script run as an operator runs it
 * (node with type stripping, --send, --out), in a fresh temporary directory per
 * test. fetch is replaced before the script loads, so nothing leaves this
 * machine: each request the script makes is written to stderr and answered as
 * an index holding no corpus record answers.
 */
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, readlinkSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

const SCRIPT = fileURLToPath(new URL('../scripts/score-questions.ts', import.meta.url));
const SENT = 'stub fetch: ';
const STUB =
  `globalThis.fetch = async (url) => { process.stderr.write(${JSON.stringify(SENT)} + url + '\\n'); ` +
  `return new Response(JSON.stringify({ success: true, result: { vectors: [] } })); };`;

/** Run the scorer with --send and --out `out`: its exit status, its stderr, and every request it made. */
function score(out: string) {
  const run = spawnSync(
    process.execPath,
    ['--experimental-strip-types', '--import', `data:text/javascript,${encodeURIComponent(STUB)}`, SCRIPT, '--send', '--out', out],
    { encoding: 'utf8', env: { PATH: process.env.PATH ?? '', CLOUDFLARE_ACCOUNT_ID: 'test-account', CLOUDFLARE_API_TOKEN: 'not-a-token' } },
  );
  return { status: run.status, stderr: run.stderr, sent: run.stderr.split('\n').filter((line) => line.startsWith(SENT)) };
}

describe("the scoring script's output file", () => {
  let dir: string;
  let out: string;
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'caail-score-out-'));
    out = join(dir, 'scores.json');
  });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  it('refuses a name already in use before anything is sent, with the system error, and leaves that file as it was', () => {
    writeFileSync(out, 'an earlier run');
    const run = score(out);
    expect(run.sent, 'requests were sent before the output file was created').toEqual([]);
    expect(run.status).toBe(1);
    expect(run.stderr).toContain(`--out ${out}`);
    expect(run.stderr).toContain('EEXIST');
    expect(run.stderr).toContain('Nothing was sent.');
    expect(readFileSync(out, 'utf8')).toBe('an earlier run');
  });

  // A check that the name is free follows the link and finds nothing there; the
  // create does not follow it, so it is refused before anything is sent.
  it('refuses a symlink to nothing before anything is sent, and creates nothing where it points', () => {
    const target = join(dir, 'elsewhere.json');
    symlinkSync(target, out);
    const run = score(out);
    expect(run.sent, 'requests were sent before the output file was created').toEqual([]);
    expect(run.status).toBe(1);
    expect(run.stderr).toContain('Nothing was sent.');
    expect(existsSync(target)).toBe(false);
    expect(readlinkSync(out)).toBe(target);
  });

  // The file is created before anything is sent, so a run the index checks
  // refuse leaves it, empty, and says so.
  it('names the empty file a run refused by the index checks leaves', () => {
    const run = score(out);
    expect(run.sent, 'the run should read the corpus record, and stop there').toHaveLength(1);
    expect(run.status).toBe(1);
    expect(run.stderr).toContain('The index holds no corpus record.');
    expect(readFileSync(out, 'utf8')).toBe('');
    expect(run.stderr, 'the refusal does not name the empty file it left').toContain(`The output file ${out} is left behind, empty.`);
  });
});
