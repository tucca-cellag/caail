/**
 * frozen-api.test.ts: the frozen copy of the v1 agent API under `site/public/api/v1/`, and
 * what is written and built beside it.
 *
 * Every fixture is built here, in a temp dir, with clearly fake values: no real `v1/`
 * directory is read or written. The hashes in the fixtures are computed with node:crypto
 * in this file rather than by the module under test, and one is a published known answer,
 * so a wrong algorithm or encoding in the module cannot agree with itself.
 */

import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  utimesSync,
  writeFileSync,
  chmodSync,
} from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import { dirname, join } from 'node:path';

import {
  FROZEN_API_DIR,
  FROZEN_MANIFEST,
  FROZEN_TAG,
  describeFrozenApi,
  frozenOpenApi,
  verifyFrozenApi,
} from './frozen-api.js';
import { serializeApiFile, writeAgentApi } from './agent-api.js';
import { checkFrozenApiTag, runCli, tagRefProblem } from './frozen-api-tag.js';
import { parse as parseYaml } from 'yaml';
import { writeParseOutputs, type ParseOutputDirs } from './generate-data.js';
import { corpusDateNote } from './llms-corpus-date.js';
import { API_ENDPOINTS, OPENAPI_FILE, PATH_PREFIX, RAW_MIRROR_BASE } from './openapi.js';
import { REPO_ROOT } from '../db/lib.js';
import { SITE_ORIGIN } from '../../src/content/site-config.ts';

/** Fake values only: no tag of this name exists, and the date is long past on purpose. */
const FAKE_TAG = 'fixture-tag-not-a-real-tag';
const FAKE_REMOVE_ON = '2000-01-01';
/** A fixed old mtime, so a rewrite with identical bytes still shows in a snapshot. */
const OLD_TIME = 946684800;

const roots: string[] = [];
afterAll(() => {
  for (const r of roots) rmSync(r, { recursive: true, force: true });
});

function tempRoot(): string {
  const root = mkdtempSync(join(os.tmpdir(), 'caail-frozen-api-'));
  roots.push(root);
  return root;
}

const sha256 = (body: string | Buffer) => createHash('sha256').update(body).digest('hex');

/** The values a freeze made today records: the generator's mirror base and the v1 path prefix. */
const FROZEN_WITH = { mirrorBase: RAW_MIRROR_BASE, sourcePrefix: PATH_PREFIX, pathPrefix: `${PATH_PREFIX}v1/` };
/** What a launch today passes `frozenOpenApi` for `tag`. */
const launch = (tag: string) => ({ tag, ...FROZEN_WITH });

/**
 * Write `files` under `<apiDir>/v1/` and a FROZEN.json recording their hashes, with
 * `override` merged over the manifest's fields. Returns the v1 directory.
 */
function writeFrozen(
  apiDir: string,
  files: Record<string, string>,
  override: Record<string, unknown> = {},
): string {
  const v1 = join(apiDir, 'v1');
  mkdirSync(v1, { recursive: true });
  for (const [rel, body] of Object.entries(files)) {
    mkdirSync(dirname(join(v1, rel)), { recursive: true });
    writeFileSync(join(v1, rel), body);
  }
  const manifest = {
    tag: FAKE_TAG,
    removeOn: FAKE_REMOVE_ON,
    ...FROZEN_WITH,
    sha256: Object.fromEntries(Object.entries(files).map(([rel, body]) => [rel, sha256(body)])),
    ...override,
  };
  writeFileSync(join(v1, 'FROZEN.json'), JSON.stringify(manifest, null, 2) + '\n');
  return v1;
}

/** Every entry under `dir`, recursively: its kind, bytes' hash and mtime. */
function snapshot(dir: string): Record<string, string> {
  const out: Record<string, string> = {};
  const walk = (d: string, prefix: string) => {
    for (const name of readdirSync(d).sort()) {
      const full = join(d, name);
      const rel = prefix + name;
      const st = lstatSync(full);
      if (st.isDirectory()) {
        out[rel + '/'] = 'dir';
        walk(full, rel + '/');
      } else {
        out[rel] = `${st.isSymbolicLink() ? 'link' : 'file'} ${sha256(readFileSync(full))} ${st.mtimeMs}`;
      }
    }
  };
  walk(dir, '');
  return out;
}

/** Set every file under `dir` to OLD_TIME, so any later write moves its mtime. */
function ageTree(dir: string): void {
  for (const name of readdirSync(dir)) {
    const full = join(dir, name);
    if (lstatSync(full).isDirectory()) ageTree(full);
    utimesSync(full, OLD_TIME, OLD_TIME);
  }
}

/** Every file the v2 API writes: each endpoint, and the OpenAPI document describing them. */
const V2_FILES = [...API_ENDPOINTS.map((e) => e.file), OPENAPI_FILE];

/** The message `fn` throws, or '' when it does not throw. */
function errorOf(fn: () => unknown): string {
  try {
    fn();
  } catch (err) {
    return (err as Error).message;
  }
  return '';
}

/**
 * The environment every git call here runs in: no machine config or attributes file, no
 * inherited repository, and a fake identity.
 */
const GIT_ENV: NodeJS.ProcessEnv = {
  ...process.env,
  GIT_CONFIG_GLOBAL: '/dev/null',
  GIT_CONFIG_NOSYSTEM: '1',
  GIT_AUTHOR_NAME: 'fixture',
  GIT_AUTHOR_EMAIL: 'fixture@example.invalid',
  GIT_COMMITTER_NAME: 'fixture',
  GIT_COMMITTER_EMAIL: 'fixture@example.invalid',
};
for (const v of ['GIT_DIR', 'GIT_WORK_TREE', 'GIT_INDEX_FILE', 'GIT_OBJECT_DIRECTORY', 'GIT_COMMON_DIR']) delete GIT_ENV[v];

/** Run git in `cwd`, with `input` on stdin if given; returns stdout, trimmed. */
function git(cwd: string, args: string[], input?: string): string {
  return execFileSync('git', ['-C', cwd, '-c', 'core.attributesFile=/dev/null', ...args], {
    encoding: 'utf-8',
    env: GIT_ENV,
    input,
    stdio: ['pipe', 'pipe', 'pipe'],
  }).trim();
}

/** A frozen openapi.json describing `names`, each a file under v1/. */
function v1Openapi(names: string[]): string {
  const paths = Object.fromEntries(names.map((n) => [`/api/v1/${n}`, { get: {} }]));
  return JSON.stringify({ openapi: '3.1.0', info: { title: 'fixture', version: '1' }, paths }, null, 2) + '\n';
}

/** A plausible frozen copy: two endpoint-named files, one nested file, and a document describing the two. */
const V1_FILES: Record<string, string> = {
  'index.json': '{"fixture":"a v1 manifest, not a real one"}\n',
  'papers.json': '{"fixture":"v1 papers"}\n',
  'nested/deep.json': '{"fixture":"a file one level down"}\n',
  'openapi.json': v1Openapi(['index.json', 'papers.json']),
};

describe('the frozen copy lives where the decision put it', () => {
  it('is site/public/api/v1/, described by FROZEN.json', () => {
    expect([FROZEN_API_DIR, FROZEN_MANIFEST]).toEqual(['v1', 'FROZEN.json']);
  });
});

describe('verifyFrozenApi(): passes', () => {
  afterEach(() => {
    vi.restoreAllMocks();
    vi.useRealTimers();
  });

  it('when v1/ is absent, and says nothing', () => {
    const apiDir = join(tempRoot(), 'api');
    mkdirSync(apiDir);
    const spies = (['log', 'info', 'warn', 'error', 'debug'] as const).map((m) =>
      vi.spyOn(console, m).mockImplementation(() => {}),
    );
    const result = verifyFrozenApi(apiDir);
    expect(result).toEqual({ status: 'absent' });
    expect(describeFrozenApi(result)).toBeNull();
    for (const s of spies) expect(s).not.toHaveBeenCalled();
  });

  it('when the API directory itself does not exist yet', () => {
    expect(verifyFrozenApi(join(tempRoot(), 'no-such-api'))).toEqual({ status: 'absent' });
  });

  it('when every file matches its recorded hash', () => {
    const apiDir = join(tempRoot(), 'api');
    writeFrozen(apiDir, V1_FILES);
    const result = verifyFrozenApi(apiDir);
    expect(result).toEqual({ status: 'verified', tag: FAKE_TAG, removeOn: FAKE_REMOVE_ON, files: 4 });
    const note = describeFrozenApi(result);
    expect(note).toContain(FAKE_TAG);
    expect(note).toContain(FAKE_REMOVE_ON);
    expect(note).toContain('4 files');
  });

  it('with a hash written by hand: the SHA-256 of "abc", in lowercase hex', () => {
    const apiDir = join(tempRoot(), 'api');
    const openapi = v1Openapi(['abc.txt']);
    writeFrozen(apiDir, { 'abc.txt': 'abc', 'openapi.json': openapi }, {
      sha256: { 'abc.txt': 'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad', 'openapi.json': sha256(openapi) },
    });
    expect(verifyFrozenApi(apiDir)).toMatchObject({ status: 'verified', files: 2 });
  });

  it('long after the removal date: the date is recorded, never enforced', () => {
    const apiDir = join(tempRoot(), 'api');
    writeFrozen(apiDir, V1_FILES, { removeOn: '2001-02-03' });
    vi.useFakeTimers({ now: new Date('2099-12-31T23:59:59Z') });
    expect(verifyFrozenApi(apiDir)).toMatchObject({ status: 'verified', removeOn: '2001-02-03' });
  });

  it('with files named like keys every object inherits, when FROZEN.json lists them', () => {
    const apiDir = join(tempRoot(), 'api');
    // A computed key, since `__proto__:` in an object literal sets the prototype instead.
    writeFrozen(apiDir, {
      constructor: 'a\n',
      toString: 'b\n',
      ['__proto__']: 'c\n',
      'openapi.json': v1Openapi(['constructor', 'toString', '__proto__']),
    });
    expect(verifyFrozenApi(apiDir)).toMatchObject({ status: 'verified', files: 4 });
  });

  it('reading only: the tree is byte-identical afterwards, mtimes included', () => {
    const apiDir = join(tempRoot(), 'api');
    const v1 = writeFrozen(apiDir, V1_FILES);
    ageTree(v1);
    const before = snapshot(v1);
    verifyFrozenApi(apiDir);
    expect(snapshot(v1)).toEqual(before);
  });
});

describe('verifyFrozenApi(): fails, naming the problem', () => {
  it('on a changed byte, printing no hash a hand edit could paste into FROZEN.json', () => {
    const apiDir = join(tempRoot(), 'api');
    const v1 = writeFrozen(apiDir, V1_FILES);
    const edited = '{"fixture":"v1 paperz"}\n';
    writeFileSync(join(v1, 'papers.json'), edited);
    const message = errorOf(() => verifyFrozenApi(apiDir));
    expect(message, 'the edited bytes\' hash is printed').not.toContain(sha256(edited));
    expect(message).not.toMatch(/[0-9a-f]{64}/);
    expect(message).toMatch(/api\/v1\/papers\.json: its bytes differ from the sha256 FROZEN\.json records/);
  });

  it('on a changed byte in a nested file', () => {
    const apiDir = join(tempRoot(), 'api');
    const v1 = writeFrozen(apiDir, V1_FILES);
    writeFileSync(join(v1, 'nested', 'deep.json'), '{"fixture":"changed"}\n');
    expect(() => verifyFrozenApi(apiDir)).toThrow(/api\/v1\/nested\/deep\.json: its bytes differ/);
  });

  it('on a copy with no openapi.json', () => {
    const apiDir = join(tempRoot(), 'api');
    const { 'openapi.json': _doc, ...noDoc } = V1_FILES;
    writeFrozen(apiDir, noDoc);
    expect(() => verifyFrozenApi(apiDir)).toThrow(/api\/v1\/openapi\.json is missing: a frozen copy carries the OpenAPI document/);
  });

  it('on an openapi.json path to a file the copy does not hold', () => {
    const apiDir = join(tempRoot(), 'api');
    writeFrozen(apiDir, { ...V1_FILES, 'openapi.json': v1Openapi(['index.json', 'missing.json']) });
    expect(() => verifyFrozenApi(apiDir)).toThrow(
      'api/v1/openapi.json: path "/api/v1/missing.json" names a file the copy does not hold',
    );
  });

  it('on a file missing from v1/', () => {
    const apiDir = join(tempRoot(), 'api');
    const v1 = writeFrozen(apiDir, V1_FILES);
    rmSync(join(v1, 'index.json'));
    expect(() => verifyFrozenApi(apiDir)).toThrow(/api\/v1\/index\.json: listed in FROZEN\.json but missing/);
  });

  it('on a file FROZEN.json does not list, at the top or nested', () => {
    const apiDir = join(tempRoot(), 'api');
    const v1 = writeFrozen(apiDir, V1_FILES);
    writeFileSync(join(v1, 'extra.json'), '{}\n');
    mkdirSync(join(v1, 'more'));
    writeFileSync(join(v1, 'more', 'stray.json'), '{}\n');
    expect(() => verifyFrozenApi(apiDir)).toThrow(/api\/v1\/extra\.json: not listed in FROZEN\.json/);
    expect(() => verifyFrozenApi(apiDir)).toThrow(/api\/v1\/more\/stray\.json: not listed in FROZEN\.json/);
  });

  it.each([['constructor'], ['toString'], ['__proto__']])(
    'on an unlisted file named %s, as unlisted rather than as changed',
    (name) => {
      const apiDir = join(tempRoot(), 'api');
      const v1 = writeFrozen(apiDir, V1_FILES);
      writeFileSync(join(v1, name), '{}\n');
      const message = errorOf(() => verifyFrozenApi(apiDir));
      expect(message).toContain(`api/v1/${name}: not listed in FROZEN.json`);
      expect(message).not.toMatch(/its bytes differ/);
    },
  );

  it.each([['.DS_Store'], ['nested/.DS_Store'], ['Thumbs.db'], ['desktop.ini'], ['._papers.json']])(
    'on an OS metadata file %s, saying to delete it',
    (rel) => {
      const apiDir = join(tempRoot(), 'api');
      const v1 = writeFrozen(apiDir, V1_FILES);
      writeFileSync(join(v1, rel), 'metadata');
      expect(() => verifyFrozenApi(apiDir)).toThrow(
        `api/v1/${rel}: not listed in FROZEN.json; it is operating-system metadata, not part of the copy, so delete it`,
      );
    },
  );

  it('on an ordinary unlisted file, without telling anyone to delete it', () => {
    const apiDir = join(tempRoot(), 'api');
    const v1 = writeFrozen(apiDir, V1_FILES);
    writeFileSync(join(v1, 'DS_Store.json'), '{}\n');
    const message = errorOf(() => verifyFrozenApi(apiDir));
    expect(message).toContain('api/v1/DS_Store.json: not listed in FROZEN.json');
    expect(message).not.toContain('delete it');
  });

  it('on every problem at once, not only the first', () => {
    const apiDir = join(tempRoot(), 'api');
    const v1 = writeFrozen(apiDir, V1_FILES);
    writeFileSync(join(v1, 'papers.json'), 'changed\n');
    rmSync(join(v1, 'index.json'));
    writeFileSync(join(v1, 'extra.json'), '{}\n');
    const message = errorOf(() => verifyFrozenApi(apiDir));
    expect(message).toMatch(/papers\.json: its bytes differ/);
    expect(message).toMatch(/index\.json: listed in FROZEN\.json but missing/);
    expect(message).toMatch(/extra\.json: not listed in FROZEN\.json/);
    expect(message).toContain(FAKE_TAG);
  });

  it.each([['v0'], ['V1'], ['v2']])('on a directory api/%s/ beside the frozen copy, naming it', (name) => {
    const apiDir = join(tempRoot(), 'api');
    mkdirSync(join(apiDir, name), { recursive: true });
    writeFileSync(join(apiDir, name, 'papers.json'), '{"fixture":"edited by hand, no manifest"}\n');
    expect(readdirSync(apiDir)).toEqual([name]);
    expect(() => verifyFrozenApi(apiDir)).toThrow(`api/${name}: a directory under api/; the only one allowed is api/v1/`);
  });

  it('on a stray directory even when api/v1/ is a good copy', () => {
    const apiDir = join(tempRoot(), 'api');
    writeFrozen(apiDir, V1_FILES);
    mkdirSync(join(apiDir, 'v0'));
    expect(() => verifyFrozenApi(apiDir)).toThrow('api/v0: a directory under api/');
  });

  it('on a symbolic link in the API directory', () => {
    const apiDir = join(tempRoot(), 'api');
    mkdirSync(apiDir, { recursive: true });
    symlinkSync(tempRoot(), join(apiDir, 'v2'));
    expect(() => verifyFrozenApi(apiDir)).toThrow('api/v2: a symbolic link under api/');
  });

  it('on a missing manifest', () => {
    const apiDir = join(tempRoot(), 'api');
    const v1 = writeFrozen(apiDir, V1_FILES);
    rmSync(join(v1, 'FROZEN.json'));
    expect(() => verifyFrozenApi(apiDir)).toThrow(/api\/v1\/FROZEN\.json is missing/);
  });

  it('on an empty v1/ with no manifest', () => {
    const apiDir = join(tempRoot(), 'api');
    mkdirSync(join(apiDir, 'v1'), { recursive: true });
    expect(() => verifyFrozenApi(apiDir)).toThrow(/api\/v1\/FROZEN\.json is missing/);
  });

  it('on a manifest that is not JSON', () => {
    const apiDir = join(tempRoot(), 'api');
    const v1 = writeFrozen(apiDir, V1_FILES);
    writeFileSync(join(v1, 'FROZEN.json'), '{ "tag": ');
    expect(() => verifyFrozenApi(apiDir)).toThrow(/api\/v1\/FROZEN\.json is not valid JSON/);
  });

  it.each([
    ['an array', [], /must be a JSON object/],
    ['no tag', { tag: undefined }, /tag: must be a tag name of letters, digits, "\.", "_" and "-", starting with a letter or digit/],
    ['an empty tag', { tag: '' }, /tag: must be a tag name of letters, digits, "\.", "_" and "-", starting with a letter or digit/],
    ['a tag with a space', { tag: 'v1 final' }, /tag: must be a tag name of letters, digits, "\.", "_" and "-", starting with a letter or digit/],
    ['a tag with a slash', { tag: 'api/v1' }, /tag: must be a tag name of letters, digits, "\.", "_" and "-", starting with a letter or digit/],
    ['a tag with a plus', { tag: 'v1.0.0+api' }, /tag: must be a tag name of letters, digits, "\.", "_" and "-", starting with a letter or digit/],
    ['a tag starting with a dash', { tag: '-v1' }, /tag: must be a tag name of letters, digits, "\.", "_" and "-", starting with a letter or digit/],
    ['a tag starting with a dot', { tag: '.v1' }, /tag: must be a tag name of letters, digits, "\.", "_" and "-", starting with a letter or digit/],
    ['a tag with two dots in a row', { tag: 'v1..2' }, /tag: must be a tag name of letters, digits, "\.", "_" and "-", starting with a letter or digit/],
    ['a tag ending in .lock', { tag: 'v1.lock' }, /tag: must be a tag name of letters, digits, "\.", "_" and "-", starting with a letter or digit/],
    ['a tag ending in a dot', { tag: 'v1.0.' }, /tag: must be a tag name of letters, digits, "\.", "_" and "-", starting with a letter or digit/],
    ['no removal date', { removeOn: undefined }, /removeOn: must be a calendar date written YYYY-MM-DD/],
    ['a date that does not exist', { removeOn: '2027-02-30' }, /removeOn: must be a calendar date/],
    ['a date in another format', { removeOn: '30/06/2027' }, /removeOn: must be a calendar date/],
    ['no hash list', { sha256: undefined }, /sha256: must map each file under v1\/ to its hash/],
    ['an empty hash list', { sha256: {} }, /sha256: lists no files/],
    ['a short hash', { sha256: { 'index.json': 'abc123' } }, /sha256\["index\.json"\]: must be 64 lowercase hex digits/],
    ['an uppercase hash', { sha256: { 'index.json': 'A'.repeat(64) } }, /sha256\["index\.json"\]: must be 64 lowercase hex digits/],
    ['a path climbing out', { sha256: { '../index.json': 'a'.repeat(64) } }, /sha256\["\.\.\/index\.json"\]: must be a path inside v1\//],
    ['an absolute path', { sha256: { '/etc/hosts': 'a'.repeat(64) } }, /sha256\["\/etc\/hosts"\]: must be a path inside v1\//],
    ['itself', { sha256: { 'FROZEN.json': 'a'.repeat(64) } }, /sha256\["FROZEN\.json"\]: the manifest cannot record its own hash/],
    ['an unknown field', { note: 'hello' }, /unknown field "note"/],
    ['no mirror base', { mirrorBase: undefined }, /mirrorBase: must be the raw-mirror URL/],
    ['a mirror base that is not a raw-mirror URL', { mirrorBase: 'https://example.org/site/public/api/' }, /mirrorBase: must be the raw-mirror URL/],
    ['a mirror base with no trailing slash', { mirrorBase: RAW_MIRROR_BASE.slice(0, -1) }, /mirrorBase: must be the raw-mirror URL/],
    ['no path prefix', { pathPrefix: undefined }, /pathPrefix: must be the path the copy is served under/],
    ['no source prefix', { sourcePrefix: undefined }, /sourcePrefix: must be the path the tag's openapi\.json puts its files under/],
    ['a source prefix not ending in /api/', { sourcePrefix: '/api/v1/' }, /sourcePrefix: must be the path the tag's openapi\.json puts its files under/],
    ['a path prefix not ending in /api/v1/', { pathPrefix: '/api/' }, /pathPrefix: must be the path the copy is served under/],
    ['a path prefix with a .. segment', { pathPrefix: '/x/../api/v1/' }, /pathPrefix: must be the path the copy is served under/],
  ])('on a manifest with %s', (_what, override, message) => {
    const apiDir = join(tempRoot(), 'api');
    const v1 = writeFrozen(apiDir, V1_FILES);
    const base = JSON.parse(readFileSync(join(v1, 'FROZEN.json'), 'utf-8'));
    const body = Array.isArray(override) ? override : { ...base, ...override };
    writeFileSync(join(v1, 'FROZEN.json'), JSON.stringify(body));
    expect(() => verifyFrozenApi(apiDir)).toThrow(message);
  });

  it('on v1 that is a file rather than a directory', () => {
    const apiDir = join(tempRoot(), 'api');
    mkdirSync(apiDir);
    writeFileSync(join(apiDir, 'v1'), 'not a directory');
    expect(() => verifyFrozenApi(apiDir)).toThrow(/api\/v1 is not a directory/);
  });

  it('on a symbolic link inside v1/, which is not a frozen file', () => {
    const apiDir = join(tempRoot(), 'api');
    const v1 = writeFrozen(apiDir, V1_FILES);
    symlinkSync(join(v1, 'papers.json'), join(v1, 'alias.json'));
    expect(() => verifyFrozenApi(apiDir)).toThrow(/api\/v1\/alias\.json: not a regular file/);
  });
});

describe('the tag rule lives in one place', () => {
  it('accepts a plain release tag', () => {
    expect(['v1.1.0', 'v1', 'v1.0.0-rc.1', 'release_1-final', 'v1.locked', FAKE_TAG].filter((t) => !FROZEN_TAG.test(t))).toEqual([]);
    const apiDir = join(tempRoot(), 'api');
    writeFrozen(apiDir, V1_FILES, { tag: 'v1.1.0' });
    expect(verifyFrozenApi(apiDir)).toMatchObject({ status: 'verified', tag: 'v1.1.0' });
  });

  it('agrees with git about which names are tags, and api:check-frozen asks git too', () => {
    for (const tag of ['v1.1.0', 'v1.0.0-rc.1', FAKE_TAG]) expect(tagRefProblem(tag), tag).toBeNull();
    for (const tag of ['v1..2', 'v1.lock', 'v1.0.', 'v1@{0}']) {
      expect(tagRefProblem(tag), tag).toMatch(new RegExp(`git check-ref-format refuses refs/tags/${tag.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`));
      expect(FROZEN_TAG.test(tag), tag).toBe(false);
    }
  });

  it('runs lint-papers.yml on a change to site/package.json, which defines api:check-frozen', () => {
    // lint-papers.yml filters on no path, so a change to site/package.json alone starts it on a
    // pull request and on a push to main. A filter that comes back on either has to list it.
    const workflow = parseYaml(readFileSync(join(REPO_ROOT, '.github', 'workflows', 'lint-papers.yml'), 'utf-8')) as {
      on: Record<string, { paths?: string[]; 'paths-ignore'?: string[] } | null>;
    };
    const scripts = (JSON.parse(readFileSync(join(REPO_ROOT, 'site', 'package.json'), 'utf-8')) as { scripts: Record<string, string> }).scripts;
    expect(scripts['api:check-frozen']).toContain('frozen-api-tag.ts');
    for (const event of ['pull_request', 'push']) {
      expect(Object.keys(workflow.on), `lint-papers.yml has no ${event} trigger`).toContain(event);
      const trigger = workflow.on[event];
      expect(trigger?.['paths-ignore'], `lint-papers.yml's ${event} trigger ignores paths`).toBeUndefined();
      if (trigger?.paths !== undefined) expect(trigger.paths, `lint-papers.yml's ${event} paths`).toContain('site/package.json');
    }
  });

  it("is not restated in lint-papers.yml, which takes the tag from api:check-frozen --print-tag", () => {
    const workflow = parseYaml(readFileSync(join(REPO_ROOT, '.github', 'workflows', 'lint-papers.yml'), 'utf-8')) as {
      jobs: Record<string, { steps: Array<{ name?: string; run?: string }> }>;
    };
    const steps = Object.values(workflow.jobs).flatMap((j) => j.steps);
    const step = steps.find((st) => st.name === 'Frozen v1 API ↔ tag check');
    expect(step?.run, 'the frozen tag step').toBeDefined();
    const run = step!.run!;
    expect(run).toContain('TAG=$(pnpm --silent --dir site api:check-frozen --print-tag)');
    // It neither reads the manifest itself nor carries a tag pattern of its own.
    expect(run).not.toContain('FROZEN.json');
    expect(run).not.toMatch(/A-Za-z|\[!|case /);
  });
});

describe('verifyFrozenApi(): the shape of the frozen openapi.json', () => {
  /** A frozen openapi.json with `paths` keys and any `extra` top-level fields, as text. */
  function openapiText(paths: string[], extra: Record<string, unknown> = {}): string {
    const doc = {
      openapi: '3.1.0',
      info: { title: 'fixture', version: '1' },
      ...extra,
      paths: Object.fromEntries(paths.map((p) => [p, { get: {} }])),
    };
    return JSON.stringify(doc, null, 2) + '\n';
  }

  /** The message verifyFrozenApi throws for a v1/ holding `openapi.json` as `text`, or ''. */
  function messageFor(text: string): string {
    const apiDir = join(tempRoot(), 'api');
    writeFrozen(apiDir, { ...V1_FILES, 'openapi.json': text });
    return errorOf(() => verifyFrozenApi(apiDir));
  }

  it('passes with every path /api/v1/<file> naming a file the copy holds', () => {
    expect(messageFor(openapiText(['/api/v1/index.json', '/api/v1/papers.json']))).toBe('');
  });

  it.each([
    ['a path outside /api/v1/', '/api/papers.json'],
    ['a path in a subdirectory of /api/v1/', '/api/v1/nested/deep.json'],
    ['a .. segment', '/api/v1/../papers.json'],
    ['a . segment', '/api/v1/./papers.json'],
    ['a doubled slash', '/api/v1//papers.json'],
    ['/api/v1 with no file', '/api/v1'],
    ['a key no URL parser accepts', '//[x'],
  ])('fails on %s, naming the path', (_what, path) => {
    const message = messageFor(openapiText(['/api/v1/index.json', path]));
    expect(message).toContain(`api/v1/openapi.json: path ${JSON.stringify(path)} is not /api/v1/<file>`);
    expect(message).not.toContain('"/api/v1/index.json"');
  });

  it.each([['..'], ['%2e%2e']])('fails on /api/v1/%s, which names no file the copy holds', (name) => {
    expect(messageFor(openapiText(['/api/v1/index.json', `/api/v1/${name}`]))).toContain(
      `api/v1/openapi.json: path "/api/v1/${name}" names a file the copy does not hold`,
    );
  });

  it('fails on a servers block', () => {
    expect(messageFor(openapiText(['/api/v1/index.json'], { servers: [{ url: '/api' }] }))).toContain(
      'api/v1/openapi.json: has a servers block',
    );
  });

  it('fails on no paths, on a file that is not JSON, and on one that is not an object', () => {
    expect(messageFor(openapiText([]))).toContain('api/v1/openapi.json: has no paths');
    expect(messageFor('{ "openapi": ')).toContain('api/v1/openapi.json: is not valid JSON');
    expect(messageFor('[]\n')).toContain('api/v1/openapi.json: is not a JSON object');
  });

  it("fails on a byte copy of today's v2 openapi.json", () => {
    const today = readFileSync(join(REPO_ROOT, 'site', 'public', 'api', 'openapi.json'), 'utf-8');
    expect(messageFor(today)).toContain('api/v1/openapi.json: path "/api/index.json" is not /api/v1/<file>');
  });
});

describe('frozenOpenApi(): the tag\'s openapi.json, rewritten for /api/v1/', () => {
  /** A document as the generator writes it: paths under /api/, the raw mirror on main. */
  const tagDoc = {
    openapi: '3.1.0',
    info: { title: 'fixture', description: `Mirrored at ${RAW_MIRROR_BASE}, by filename.` },
    'x-corpus-date': '2000-01-01',
    paths: {
      '/api/index.json': { get: { description: 'The manifest.' } },
      '/api/papers.json': { get: { description: 'Papers.' } },
    },
    components: { schemas: { Manifest: { type: 'object' } } },
  };

  it('moves each path under /api/v1/ and points the mirror at the tag, changing nothing else', () => {
    const expected = {
      ...tagDoc,
      info: {
        ...tagDoc.info,
        description: 'Mirrored at https://raw.githubusercontent.com/tucca-cellag/caail/v1.1.0/site/public/api/, by filename.',
      },
      paths: {
        '/api/v1/index.json': tagDoc.paths['/api/index.json'],
        '/api/v1/papers.json': tagDoc.paths['/api/papers.json'],
      },
    };
    expect(frozenOpenApi(JSON.stringify(tagDoc, null, 2) + '\n', launch('v1.1.0'))).toBe(JSON.stringify(expected, null, 2) + '\n');
  });

  it('points the mirror at the tag inside a path item too', () => {
    const doc = {
      ...tagDoc,
      paths: { '/api/papers.json': { get: { description: `Also at ${RAW_MIRROR_BASE}papers.json` } } },
    };
    const out = JSON.parse(frozenOpenApi(JSON.stringify(doc), launch('v1.1.0'))) as {
      paths: Record<string, { get: { description: string } }>;
    };
    expect(out.paths['/api/v1/papers.json']!.get.description).toBe(
      'Also at https://raw.githubusercontent.com/tucca-cellag/caail/v1.1.0/site/public/api/papers.json',
    );
  });

  it('writes the document as the parser writes openapi.json', () => {
    const out = frozenOpenApi(JSON.stringify(tagDoc), launch('v1.1.0'));
    expect(out).toBe(serializeApiFile(OPENAPI_FILE, JSON.parse(out)));
  });

  it.each([
    ['a path in a subdirectory', { '/api/sub/papers.json': {} }, '"/api/sub/papers.json"'],
    ['a path outside /api/', { '/papers.json': {} }, '"/papers.json"'],
    ['a path already under /api/v1/', { '/api/v1/papers.json': {} }, '"/api/v1/papers.json"'],
  ])('refuses %s, naming it', (_what, paths, named) => {
    expect(() => frozenOpenApi(JSON.stringify({ ...tagDoc, paths }), launch('v1.1.0'))).toThrow(named);
  });

  it('refuses a document with no paths, one that is not JSON, and a tag the rule refuses', () => {
    expect(() => frozenOpenApi(JSON.stringify({ openapi: '3.1.0' }), launch('v1.1.0'))).toThrow(/has no paths/);
    expect(() => frozenOpenApi('{ "openapi": ', launch('v1.1.0'))).toThrow(/is not valid JSON/);
    expect(() => frozenOpenApi(JSON.stringify(tagDoc), launch('api/v1'))).toThrow(/is not a tag name/);
  });

  it('uses the values it is given, not the generator\'s, and refuses ones that are not those a freeze records', () => {
    const at = {
      tag: 'v1.1.0',
      mirrorBase: 'https://raw.githubusercontent.com/old-org/old-name/trunk/site/public/api/',
      sourcePrefix: '/old-base/api/',
      pathPrefix: '/old-base/api/v1/',
    };
    const old = {
      ...tagDoc,
      info: { ...tagDoc.info, description: `Mirrored at ${at.mirrorBase}, by filename.` },
      paths: { '/old-base/api/index.json': { get: {} } },
    };
    const out = JSON.parse(frozenOpenApi(JSON.stringify(old), at)) as { info: { description: string }; paths: object };
    expect(Object.keys(out.paths)).toEqual(['/old-base/api/v1/index.json']);
    expect(out.info.description).toBe('Mirrored at https://raw.githubusercontent.com/old-org/old-name/v1.1.0/site/public/api/, by filename.');
    // A document generated today names today's mirror, not the recorded one: refused, not left on main.
    expect(() => frozenOpenApi(JSON.stringify(tagDoc), { ...at, pathPrefix: '/api/v1/' })).toThrow(
      `never names the mirror base ${at.mirrorBase}`,
    );
    expect(() => frozenOpenApi(JSON.stringify(tagDoc), { ...launch('v1.1.0'), mirrorBase: 'https://example.org/' })).toThrow(/mirrorBase: must be/);
    expect(() => frozenOpenApi(JSON.stringify(tagDoc), { ...launch('v1.1.0'), pathPrefix: '/api/' })).toThrow(/pathPrefix: must be/);
  });

  describe("on today's site/public/api/openapi.json", () => {
    const today = readFileSync(join(REPO_ROOT, 'site', 'public', 'api', 'openapi.json'), 'utf-8');
    /** Every string in a parsed JSON value, object keys included. */
    const strings = (v: unknown): string[] =>
      typeof v === 'string'
        ? [v]
        : Array.isArray(v)
          ? v.flatMap(strings)
          : v !== null && typeof v === 'object'
            ? Object.entries(v).flatMap(([k, x]) => [k, ...strings(x)])
            : [];
    // Derived in a hook rather than at collection, so a derivation that throws fails these tests
    // by name instead of failing the whole file.
    let frozen = '';
    let doc: { paths: Record<string, unknown> } = { paths: {} };
    let all: string[] = [];
    beforeAll(() => {
      frozen = frozenOpenApi(today, launch('v1.1.0'));
      doc = JSON.parse(frozen) as { paths: Record<string, unknown> };
      all = strings(doc);
    });

    it('changes only the path keys and the mirror URL', () => {
      const keys = Object.keys((JSON.parse(today) as { paths: object }).paths);
      expect(today.split('"/api/').length - 1, 'each "/api/ is a path key').toBe(keys.length);
      expect(today.split(RAW_MIRROR_BASE).length - 1, 'the mirror URL').toBe(1);
      const expected = today
        .split('"/api/')
        .join('"/api/v1/')
        .replace(RAW_MIRROR_BASE, 'https://raw.githubusercontent.com/tucca-cellag/caail/v1.1.0/site/public/api/');
      expect(frozen).toBe(expected);
    });

    it('leaves no path key outside /api/v1/', () => {
      expect(Object.keys(doc.paths).filter((k) => !k.startsWith(`${PATH_PREFIX}v1/`))).toEqual([]);
    });

    it('leaves no URL to the v2 files on main', () => {
      expect(all.filter((s) => /raw\.githubusercontent\.com\/[^/\s]+\/[^/\s]+\/main\//.test(s))).toEqual([]);
      expect(all.filter((s) => /\/main\/site\/public\/api/.test(s))).toEqual([]);
    });

    it('leaves no site URL, absolute or relative, to a file under /api/ outside /api/v1/', () => {
      const origin = SITE_ORIGIN.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      expect(all.filter((s) => new RegExp(`${origin}/+api/(?!v1/)`, 'i').test(s))).toEqual([]);
      expect(all.filter((s) => /(^|[^\w/.])\/api\/(?!v1\/)[\w.-]+\.json/.test(s))).toEqual([]);
    });
  });
});

describe('the frozen copy is checked out byte for byte', () => {
  it.each([['text'], ['filter'], ['ident'], ['working-tree-encoding']])(
    'has %s unset under site/public/api/v1/, and only there',
    (attribute) => {
      const attr = (path: string) => git(REPO_ROOT, ['check-attr', attribute, '--', path]);
      for (const path of ['site/public/api/v1/x.json', 'site/public/api/v1/nested/x.json']) {
        expect(attr(path)).toBe(`${path}: ${attribute}: unset`);
      }
      expect(attr('site/public/api/x.json')).toBe(`site/public/api/x.json: ${attribute}: unspecified`);
    },
  );

  it("keeps the bytes under an attributes file that sets ident and a filter, with this repository's .gitattributes", () => {
    const body = '{"fixture":"v1 $Id$ abc"}\n';
    const rel = 'site/public/api/v1/x.json';
    /** The bytes a checkout writes for `body` under a global `*.json ident filter=x`, and `attributes` if given. */
    const checkedOut = (attributes: string | null): string => {
      const root = tempRoot();
      const global = join(tempRoot(), 'attributes');
      writeFileSync(global, '*.json ident filter=x\n');
      const cfg = ['-c', `core.attributesFile=${global}`, '-c', 'filter.x.smudge=tr a-z A-Z', '-c', 'filter.x.clean=cat'];
      git(root, ['init', '-q']);
      if (attributes !== null) writeFileSync(join(root, '.gitattributes'), attributes);
      const blob = git(root, [...cfg, 'hash-object', '-w', '--no-filters', '--stdin'], body);
      git(root, ['update-index', '--add', '--cacheinfo', `100644,${blob},${rel}`]);
      git(root, [...cfg, 'checkout-index', '-f', '--', rel]);
      return readFileSync(join(root, rel), 'utf-8');
    };
    // The control: without the repository's attributes the checkout does change the bytes.
    expect(checkedOut(null)).not.toBe(body);
    expect(checkedOut(readFileSync(join(REPO_ROOT, '.gitattributes'), 'utf-8'))).toBe(body);
  });

  it("is in test.yml's path filters, so an edit to .gitattributes alone runs these tests", () => {
    const workflow = parseYaml(readFileSync(join(REPO_ROOT, '.github', 'workflows', 'test.yml'), 'utf-8')) as {
      on: Record<'pull_request' | 'push', { paths: string[] }>;
    };
    expect(workflow.on.pull_request.paths).toContain('.gitattributes');
    expect(workflow.on.push.paths).toContain('.gitattributes');
  });

  it("keeps LF under core.autocrlf=true with this repository's .gitattributes", () => {
    const lf = '{\n  "fixture": "v1 papers"\n}\n';
    const rel = 'site/public/api/v1/papers.json';
    /** The bytes a checkout with core.autocrlf=true writes for `lf`, under `attributes` if given. */
    const checkedOut = (attributes: string | null): string => {
      const root = tempRoot();
      git(root, ['init', '-q']);
      if (attributes !== null) writeFileSync(join(root, '.gitattributes'), attributes);
      const blob = git(root, ['hash-object', '-w', '--stdin'], lf);
      git(root, ['update-index', '--add', '--cacheinfo', `100644,${blob},${rel}`]);
      git(root, ['-c', 'core.autocrlf=true', 'checkout-index', '-f', '--', rel]);
      return readFileSync(join(root, rel), 'utf-8');
    };
    // The control: without the attribute this git does convert, so the test can see it.
    expect(checkedOut(null)).toContain('\r\n');
    expect(checkedOut(readFileSync(join(REPO_ROOT, '.gitattributes'), 'utf-8'))).toBe(lf);
  });
});

describe('checkFrozenApiTag(): the frozen copy against the tag it was copied from', () => {
  /** The v2 files as the tag holds them, at site/public/api/ in the scratch repository. */
  /** The tag's openapi.json as the generator writes it: paths under /api/, the mirror on main. */
  const TAG_OPENAPI_DOC = {
    openapi: '3.1.0',
    info: { title: 'fixture', description: `Mirrored at ${RAW_MIRROR_BASE}, by filename.` },
    paths: { '/api/index.json': { get: { responses: { '200': { $ref: '#/components/schemas/Manifest' } } } } },
    components: { schemas: { Manifest: { type: 'object' } } },
  };
  const AT_TAG: Record<string, string> = {
    'index.json': '{"fixture":"the manifest at the tag"}\n',
    'papers.json': '{"fixture":"papers at the tag"}\n',
    'nested/deep.json': '{"fixture":"a nested file at the tag"}\n',
    'openapi.json': JSON.stringify(TAG_OPENAPI_DOC, null, 2) + '\n',
  };
  /** The frozen openapi.json: the tag's, rewritten for /api/v1/ and the tag, written out by hand. */
  const EMITTED_DOC = {
    ...TAG_OPENAPI_DOC,
    info: {
      ...TAG_OPENAPI_DOC.info,
      description: `Mirrored at https://raw.githubusercontent.com/tucca-cellag/caail/${FAKE_TAG}/site/public/api/, by filename.`,
    },
    paths: { '/api/v1/index.json': TAG_OPENAPI_DOC.paths['/api/index.json'] },
  };
  const EMITTED_OPENAPI = JSON.stringify(EMITTED_DOC, null, 2) + '\n';

  /**
   * A scratch repository whose commit tagged `tagName` holds AT_TAG under site/public/api/, with
   * a frozen copy of it (openapi.json emitted, not copied) written beside it under v1/.
   */
  function taggedRepo(
    opts: {
      annotated?: boolean;
      tagName?: string;
      atTag?: Record<string, string>;
      /** Symbolic links to commit at the tag, path to target, both under site/public/api/. */
      links?: Record<string, string>;
      /** Files to commit with the executable bit. */
      executable?: string[];
      frozen?: Record<string, string>;
      /** Fields to set in FROZEN.json over the defaults. */
      manifest?: Record<string, unknown>;
    } = {},
  ) {
    const root = tempRoot();
    const apiDir = join(root, 'site', 'public', 'api');
    const atTag = opts.atTag ?? AT_TAG;
    git(root, ['init', '-q']);
    for (const [rel, body] of Object.entries(atTag)) {
      mkdirSync(dirname(join(apiDir, rel)), { recursive: true });
      writeFileSync(join(apiDir, rel), body);
    }
    for (const [rel, target] of Object.entries(opts.links ?? {})) symlinkSync(target, join(apiDir, rel));
    for (const rel of opts.executable ?? []) chmodSync(join(apiDir, rel), 0o755);
    git(root, ['add', '-A']);
    git(root, ['commit', '-q', '-m', 'the last v1 files']);
    const tagName = opts.tagName ?? FAKE_TAG;
    git(root, opts.annotated ? ['tag', '-a', '-m', 'v1', tagName] : ['tag', tagName]);
    // The working tree then holds what it holds at a freeze: flat files and v1/, nothing else.
    // The tag keeps its directories and links, which is what is checked.
    for (const e of readdirSync(apiDir, { withFileTypes: true })) {
      if (e.isDirectory() || e.isSymbolicLink()) rmSync(join(apiDir, e.name), { recursive: true });
    }
    const { 'openapi.json': _v2, ...copied } = atTag;
    writeFrozen(apiDir, opts.frozen ?? { ...copied, 'openapi.json': EMITTED_OPENAPI }, opts.manifest);
    return { root, apiDir, v1: join(apiDir, 'v1') };
  }

  /** Point FROZEN.json at `tag`, keeping everything else. */
  function retag(v1: string, tag: string): void {
    const m = JSON.parse(readFileSync(join(v1, 'FROZEN.json'), 'utf-8'));
    writeFileSync(join(v1, 'FROZEN.json'), JSON.stringify({ ...m, tag }, null, 2) + '\n');
  }

  it("passes when every file is the tag's byte for byte, and openapi.json is its derivation", () => {
    const { root } = taggedRepo();
    expect(EMITTED_OPENAPI).toBe(frozenOpenApi(AT_TAG['openapi.json']!, launch(FAKE_TAG)));
    expect(checkFrozenApiTag(root)).toEqual({ status: 'matches', tag: FAKE_TAG, compared: 4 });
  });

  /**
   * A scratch repository whose tag's openapi.json was generated with `recorded`, frozen with the
   * same values: the paths under `recorded.pathPrefix`, the mirror moved to the tag.
   */
  function frozenWith(recorded: { mirrorBase: string; sourcePrefix: string; pathPrefix: string }) {
    const source = recorded.sourcePrefix;
    const oldDoc = {
      ...TAG_OPENAPI_DOC,
      info: { ...TAG_OPENAPI_DOC.info, description: `Mirrored at ${recorded.mirrorBase}, by filename.` },
      paths: { [`${source}index.json`]: TAG_OPENAPI_DOC.paths['/api/index.json'] },
    };
    const [, owner, repo] = /^https:\/\/raw\.githubusercontent\.com\/([^/]+)\/([^/]+)\//.exec(recorded.mirrorBase)!;
    const frozenDoc = {
      ...oldDoc,
      info: {
        ...oldDoc.info,
        description: `Mirrored at https://raw.githubusercontent.com/${owner}/${repo}/${FAKE_TAG}/site/public/api/, by filename.`,
      },
      paths: { [`${recorded.pathPrefix}index.json`]: TAG_OPENAPI_DOC.paths['/api/index.json'] },
    };
    const { 'openapi.json': _doc, 'nested/deep.json': _n, ...copied } = AT_TAG;
    return taggedRepo({
      atTag: { ...AT_TAG, 'openapi.json': JSON.stringify(oldDoc, null, 2) + '\n' },
      frozen: { ...copied, 'openapi.json': JSON.stringify(frozenDoc, null, 2) + '\n' },
      manifest: recorded,
    });
  }

  it("passes a copy frozen with another mirror than today's, using the one its manifest records", () => {
    const recorded = {
      mirrorBase: 'https://raw.githubusercontent.com/old-org/old-name/trunk/site/public/api/',
      sourcePrefix: PATH_PREFIX,
      pathPrefix: `${PATH_PREFIX}v1/`,
    };
    expect(recorded.mirrorBase).not.toBe(RAW_MIRROR_BASE);
    const { root, apiDir } = frozenWith(recorded);
    expect(verifyFrozenApi(apiDir)).toMatchObject({ status: 'verified' });
    expect(checkFrozenApiTag(root)).toMatchObject({ status: 'matches', compared: 3 });
  });

  it("fails api:check-frozen, and only it, on a recorded path prefix that is not today's, naming both", () => {
    const recorded = { mirrorBase: RAW_MIRROR_BASE, sourcePrefix: '/old-base/api/', pathPrefix: '/old-base/api/v1/' };
    expect(recorded.pathPrefix).not.toBe(`${PATH_PREFIX}v1/`);
    const { root, apiDir } = frozenWith(recorded);
    // Parse, and with it the deploy, still passes the copy.
    expect(verifyFrozenApi(apiDir)).toMatchObject({ status: 'verified' });
    expect(() => checkFrozenApiTag(root)).toThrow(
      `FROZEN.json records pathPrefix /old-base/api/v1/, but the site now serves the copy under ${PATH_PREFIX}v1/`,
    );
  });

  it('re-derives a copy after the site base moves, following the advice api:check-frozen gives', () => {
    // Frozen from a tag whose paths are /api/<file>, served under /api/v1/.
    const { root, apiDir, v1 } = taggedRepo();
    expect(checkFrozenApiTag(root)).toMatchObject({ status: 'matches' });
    // The site base moves: the copy is now served under /moved/api/v1/.
    const moved = '/moved/api/v1/';
    const advice = errorOf(() => checkFrozenApiTag(root, moved));
    expect(advice).toContain(`FROZEN.json records pathPrefix /api/v1/, but the site now serves the copy under ${moved}`);
    expect(advice).toContain(`sourcePrefix: "/api/", pathPrefix: "${moved}"`);
    // Follow it: re-derive with the new serving prefix and the recorded source prefix.
    const rederived = frozenOpenApi(AT_TAG['openapi.json']!, {
      tag: FAKE_TAG,
      mirrorBase: RAW_MIRROR_BASE,
      sourcePrefix: '/api/',
      pathPrefix: moved,
    });
    expect(Object.keys((JSON.parse(rederived) as { paths: object }).paths)).toEqual([`${moved}index.json`]);
    writeFileSync(join(v1, 'openapi.json'), rederived);
    const m = JSON.parse(readFileSync(join(v1, 'FROZEN.json'), 'utf-8'));
    m.pathPrefix = moved;
    m.sha256['openapi.json'] = sha256(rederived);
    writeFileSync(join(v1, 'FROZEN.json'), JSON.stringify(m, null, 2) + '\n');
    expect(verifyFrozenApi(apiDir)).toMatchObject({ status: 'verified' });
    expect(checkFrozenApiTag(root, moved)).toMatchObject({ status: 'matches', compared: 4 });
  });

  it('fails on a path that is not under the prefix the manifest records', () => {
    const { apiDir } = taggedRepo({ manifest: { pathPrefix: '/old-base/api/v1/' } });
    expect(() => verifyFrozenApi(apiDir)).toThrow('api/v1/openapi.json: path "/api/v1/index.json" is not /old-base/api/v1/<file>');
  });

  it('fails on an openapi.json whose schema was edited and its hash pasted into FROZEN.json', () => {
    const { root, apiDir, v1 } = taggedRepo();
    const edited = JSON.stringify({ ...EMITTED_DOC, components: { schemas: { Manifest: { type: 'array' } } } }, null, 2) + '\n';
    writeFileSync(join(v1, 'openapi.json'), edited);
    const m = JSON.parse(readFileSync(join(v1, 'FROZEN.json'), 'utf-8'));
    m.sha256['openapi.json'] = sha256(edited);
    writeFileSync(join(v1, 'FROZEN.json'), JSON.stringify(m, null, 2) + '\n');
    expect(verifyFrozenApi(apiDir)).toMatchObject({ status: 'verified' });
    expect(() => checkFrozenApiTag(root)).toThrow(
      `api/v1/openapi.json: differs from site/public/api/openapi.json at tag ${FAKE_TAG}, rewritten for /api/v1/`,
    );
  });

  it('fails on a tag with no openapi.json, and on one it cannot derive', () => {
    const { 'openapi.json': _doc, ...noDoc } = AT_TAG;
    const { 'nested/deep.json': _n, ...copied } = noDoc;
    const without = taggedRepo({ atTag: noDoc, frozen: { ...copied, 'nested/deep.json': AT_TAG['nested/deep.json']!, 'openapi.json': EMITTED_OPENAPI } });
    expect(() => checkFrozenApiTag(without.root)).toThrow(
      `api/v1/openapi.json: site/public/api/openapi.json is not at tag ${FAKE_TAG}`,
    );
    const underivable = taggedRepo({ atTag: { ...AT_TAG, 'openapi.json': '{"fixture":"no paths"}\n' } });
    expect(() => checkFrozenApiTag(underivable.root)).toThrow(
      "api/v1/openapi.json: frozenOpenApi: the tag's openapi.json has no paths",
    );
  });

  it('compares a file over 1 MiB', () => {
    const big = '{"pad":"' + 'x'.repeat(1_100_000) + '"}\n';
    const { root } = taggedRepo({ atTag: { ...AT_TAG, 'big.json': big } });
    expect(checkFrozenApiTag(root)).toMatchObject({ status: 'matches', compared: 5 });
  });

  it('prints the validated tag for the workflow to fetch, and nothing when there is no copy', () => {
    const { root } = taggedRepo();
    expect(runCli(['--print-tag'], root)).toEqual({ code: 0, stdout: `${FAKE_TAG}\n`, stderr: '' });
    expect(runCli(['--print-tag'], tempRoot())).toEqual({ code: 0, stdout: '', stderr: '' });
  });

  it('prints nothing to stdout for a tag the rule refuses, and fails', () => {
    const { root, v1 } = taggedRepo();
    retag(v1, 'v1$(touch pwned)');
    const out = runCli(['--print-tag'], root);
    expect(out.code).toBe(1);
    expect(out.stdout).toBe('');
    expect(out.stderr).toMatch(/tag: must be a tag name of letters, digits/);
  });

  it('fails on a symbolic link at the tag, naming it and its mode', () => {
    const { root } = taggedRepo({ links: { 'latest.json': 'papers.json' } });
    expect(git(root, ['ls-tree', FAKE_TAG, '--', 'site/public/api/latest.json'])).toMatch(/^120000 blob /);
    expect(() => checkFrozenApiTag(root)).toThrow(
      `site/public/api/latest.json at tag ${FAKE_TAG}: mode 120000, not a regular file`,
    );
  });

  it('reads a path holding a tab whole', () => {
    const { root } = taggedRepo({ atTag: { ...AT_TAG, 'a\tb.json': '{"fixture":"a name with a tab"}\n' } });
    expect(git(root, ['ls-tree', '-z', FAKE_TAG, '--', 'site/public/api/'])).toContain('site/public/api/a\tb.json');
    expect(checkFrozenApiTag(root)).toMatchObject({ status: 'matches', compared: 5 });
  });

  it('passes an executable file at the tag', () => {
    const { root } = taggedRepo({ executable: ['papers.json'] });
    expect(git(root, ['ls-tree', FAKE_TAG, '--', 'site/public/api/papers.json'])).toMatch(/^100755 blob /);
    expect(checkFrozenApiTag(root)).toMatchObject({ status: 'matches' });
  });

  it('passes with an annotated tag', () => {
    const { root } = taggedRepo({ annotated: true });
    expect(checkFrozenApiTag(root)).toMatchObject({ status: 'matches', compared: 4 });
  });

  it('does nothing when v1/ is absent, even outside a git repository', () => {
    expect(checkFrozenApiTag(tempRoot())).toEqual({ status: 'absent' });
  });

  it('fails on a hand edit whose new hash was pasted into FROZEN.json, which parse passes', () => {
    const { root, apiDir, v1 } = taggedRepo();
    const edited = '{"fixture":"papers EDITED BY HAND"}\n';
    writeFileSync(join(v1, 'papers.json'), edited);
    const m = JSON.parse(readFileSync(join(v1, 'FROZEN.json'), 'utf-8'));
    m.sha256['papers.json'] = sha256(edited);
    writeFileSync(join(v1, 'FROZEN.json'), JSON.stringify(m, null, 2) + '\n');
    expect(verifyFrozenApi(apiDir)).toMatchObject({ status: 'verified' });
    expect(() => checkFrozenApiTag(root)).toThrow(
      `api/v1/papers.json: differs from site/public/api/papers.json at tag ${FAKE_TAG}`,
    );
  });

  it('fails on a copy of 2 of the files the tag holds, naming each one left out', () => {
    const atTag = Object.fromEntries(V2_FILES.map((n) => [n, `{"fixture":"${n} at the tag"}\n`]));
    atTag['openapi.json'] = AT_TAG['openapi.json']!;
    const kept = ['index.json', 'matrix.json'];
    const { root } = taggedRepo({
      atTag,
      frozen: { ...Object.fromEntries(kept.map((n) => [n, atTag[n]!])), 'openapi.json': EMITTED_OPENAPI },
    });
    const message = errorOf(() => checkFrozenApiTag(root));
    const left = V2_FILES.filter((n) => !kept.includes(n) && n !== 'openapi.json');
    // Every kept file and openapi.json is one of the tag's files, and at least one is left out.
    expect(left.length).toBe(V2_FILES.length - kept.length - 1);
    expect(left.length).toBeGreaterThan(0);
    for (const n of left) {
      expect(message).toContain(`api/v1/${n}: missing from the copy, though site/public/api/${n} is at tag ${FAKE_TAG}`);
    }
    for (const n of [...kept, 'openapi.json']) expect(message).not.toContain(`api/v1/${n}:`);
  });

  it('passes a copy that leaves out a file in a subdirectory at the tag', () => {
    const { 'nested/deep.json': _nested, 'openapi.json': _v2, ...topLevel } = AT_TAG;
    const { root } = taggedRepo({
      frozen: { ...topLevel, 'openapi.json': EMITTED_OPENAPI },
    });
    expect(checkFrozenApiTag(root)).toMatchObject({ status: 'matches', compared: 3 });
  });

  it('fails on a listed file that is a directory at the tag, naming what git calls it', () => {
    const { 'nested/deep.json': _nested, 'openapi.json': _v2, ...topLevel } = AT_TAG;
    const { root } = taggedRepo({
      frozen: { ...topLevel, nested: '{"fixture":"a file named like the tag\'s directory"}\n', 'openapi.json': EMITTED_OPENAPI },
    });
    expect(() => checkFrozenApiTag(root)).toThrow(`api/v1/nested: site/public/api/nested at tag ${FAKE_TAG} is a tree, not a file`);
  });

  it('fails on a listed file the tag does not hold', () => {
    const { root } = taggedRepo({
      frozen: {
        'index.json': AT_TAG['index.json']!,
        'extra.json': '{"fixture":"not at the tag"}\n',
        'openapi.json': EMITTED_OPENAPI,
      },
    });
    expect(() => checkFrozenApiTag(root)).toThrow(
      `api/v1/extra.json: site/public/api/extra.json is not at tag ${FAKE_TAG}`,
    );
  });

  it('fails closed on a tag this clone does not have', () => {
    const { root, v1 } = taggedRepo();
    retag(v1, 'no-such-tag');
    expect(() => checkFrozenApiTag(root)).toThrow(/tag no-such-tag, which FROZEN\.json names, cannot be resolved in this clone/);
  });

  it('fails closed on a name that is a branch, not a tag', () => {
    const { root, v1 } = taggedRepo();
    git(root, ['branch', 'a-branch-not-a-tag']);
    retag(v1, 'a-branch-not-a-tag');
    expect(() => checkFrozenApiTag(root)).toThrow(/tag a-branch-not-a-tag, which FROZEN\.json names, cannot be resolved/);
  });

  it('fails closed outside a git repository', () => {
    const root = tempRoot();
    writeFrozen(join(root, 'site', 'public', 'api'), {
      'index.json': AT_TAG['index.json']!,
      'openapi.json': EMITTED_OPENAPI,
    });
    expect(() => checkFrozenApiTag(root)).toThrow(/cannot be resolved in this clone/);
  });

  /** `fn` run with PATH set to `path`, which is restored after. */
  function withPath<T>(path: string, fn: () => T): T {
    const saved = process.env.PATH;
    process.env.PATH = path;
    try {
      return fn();
    } finally {
      if (saved === undefined) delete process.env.PATH;
      else process.env.PATH = saved;
    }
  }

  /** A directory whose `git` runs the real one, but kills itself first when the sh test `when` holds for its arguments. */
  function gitKilledWhen(when: string): string {
    const realGit = execFileSync('/usr/bin/which', ['git'], { encoding: 'utf-8' }).trim();
    const bin = tempRoot();
    writeFileSync(join(bin, 'git'), `#!/bin/sh\nif ${when}; then kill -9 $$; fi\nexec '${realGit}' "$@"\n`);
    chmodSync(join(bin, 'git'), 0o755);
    return bin;
  }

  it('fails naming git, not the tag, when git cannot be run', () => {
    const { root } = taggedRepo();
    const message = withPath(tempRoot(), () => errorOf(() => checkFrozenApiTag(root)));
    expect(message).not.toContain('check-ref-format refuses');
    expect(message).toContain(`git itself failed: git check-ref-format refs/tags/${FAKE_TAG} could not be run (ENOENT)`);
  });

  it('fails naming git, not the path, when git is killed while reading the tag', () => {
    const { root } = taggedRepo();
    const bin = gitKilledWhen('[ "$1" = "-C" ] && [ "$3" = "cat-file" ] && [ "$4" = "-t" ]');
    const message = withPath(`${bin}:${process.env.PATH}`, () => errorOf(() => checkFrozenApiTag(root)));
    expect(message).not.toContain('is not at tag');
    expect(message).toContain(`git itself failed: git -C ${root} cat-file -t `);
    expect(message).toContain('was killed by SIGKILL');
  });

  it('fails naming git, not the clone, when git is killed while resolving the tag', () => {
    const { root } = taggedRepo();
    const bin = gitKilledWhen('[ "$1" = "-C" ] && [ "$3" = "rev-parse" ]');
    const message = withPath(`${bin}:${process.env.PATH}`, () => errorOf(() => checkFrozenApiTag(root)));
    expect(message).not.toContain('cannot be resolved');
    expect(message).toContain(`git itself failed: git -C ${root} rev-parse `);
    expect(message).toContain('was killed by SIGKILL');
  });

  it('fails on what parse fails on, before reading the tag', () => {
    const { root, v1 } = taggedRepo();
    writeFileSync(join(v1, 'index.json'), 'changed\n');
    expect(() => checkFrozenApiTag(root)).toThrow(/api\/v1\/index\.json: its bytes differ/);
  });
});

describe('pnpm parse beside a frozen v1/', () => {
  const CORPUS_DATE = '2026-01-02';

  /** Fresh output dirs, as the parse CLI lays them out, with a frozen v1/ already in the API dir. */
  function dirsWithFrozenV1(): { root: string; dirs: ParseOutputDirs; v1: string } {
    const root = tempRoot();
    const publicDir = join(root, 'public');
    mkdirSync(publicDir);
    writeFileSync(join(publicDir, 'llms.txt'), `# CAAIL\n\n${corpusDateNote(CORPUS_DATE, 'llms.txt')}\n`);
    const apiDir = join(publicDir, 'api');
    const v1 = writeFrozen(apiDir, V1_FILES);
    ageTree(v1);
    return { root, dirs: { outDir: join(root, 'data'), apiDir, publicDir }, v1 };
  }

  // One whole parse, run once at collection like generate-data.test.ts's, since the per-test
  // budget is sized for tests far cheaper than a parse.
  const good = dirsWithFrozenV1();
  const before = snapshot(good.v1);
  const result = writeParseOutputs(CORPUS_DATE, good.dirs);
  const topLevel = readdirSync(good.dirs.apiDir).sort();
  const index = JSON.parse(readFileSync(join(good.dirs.apiDir, 'index.json'), 'utf-8')) as {
    endpoints: Array<{ path: string }>;
  };
  const openapi = JSON.parse(readFileSync(join(good.dirs.apiDir, 'openapi.json'), 'utf-8')) as {
    paths: Record<string, unknown>;
  };

  it('verifies v1/ and leaves it byte-identical, mtimes included', () => {
    expect(result.frozenApi).toEqual({ status: 'verified', tag: FAKE_TAG, removeOn: FAKE_REMOVE_ON, files: 4 });
    expect(snapshot(good.v1)).toEqual(before);
  });

  it('writes the v2 files beside v1/, never into it', () => {
    const written = topLevel.filter((n) => n !== 'v1');
    expect(written.sort()).toEqual([...V2_FILES].sort());
    for (const name of written) expect(lstatSync(join(good.dirs.apiDir, name)).isFile()).toBe(true);
  });

  it('lists no v1 file in index.json: its endpoints are exactly the top-level files it wrote', () => {
    const paths = index.endpoints.map((e) => e.path);
    expect(paths.filter((p) => p.includes('/') || p === 'v1' || p === 'FROZEN.json')).toEqual([]);
    expect([...paths].sort()).toEqual(topLevel.filter((n) => n !== 'v1'));
  });

  it('describes no v1 path in openapi.json', () => {
    const paths = Object.keys(openapi.paths);
    expect(paths.length).toBeGreaterThan(0);
    for (const p of paths) {
      expect(p.startsWith(PATH_PREFIX), p).toBe(true);
      expect(p.slice(PATH_PREFIX.length), p).not.toMatch(/\/|^v1$|^FROZEN\.json$/);
    }
  });

  it('refuses a changed v1/ before writing anything, naming the file', () => {
    const bad = dirsWithFrozenV1();
    writeFileSync(join(bad.v1, 'index.json'), '{"fixture":"edited by hand"}\n');
    utimesSync(join(bad.v1, 'index.json'), OLD_TIME, OLD_TIME);
    const badBefore = snapshot(bad.v1);
    expect(() => writeParseOutputs(CORPUS_DATE, bad.dirs)).toThrow(/api\/v1\/index\.json: its bytes differ/);
    expect(readdirSync(bad.root)).toEqual(['public']);
    expect(readdirSync(bad.dirs.publicDir).sort()).toEqual(['api', 'llms.txt']);
    expect(readdirSync(bad.dirs.apiDir)).toEqual(['v1']);
    expect(snapshot(bad.v1)).toEqual(badBefore);
  });
});

describe('writeAgentApi() writes only top-level files', () => {
  it.each([['v1/index.json'], ['v1'], ['V1'], ['nested/papers.json'], ['../setup.md']])(
    'refuses %s before writing anything',
    (name) => {
      const apiDir = join(tempRoot(), 'api');
      mkdirSync(apiDir);
      expect(() =>
        writeAgentApi(
          [
            { name: 'index.json', body: { ok: true } },
            { name, body: { ok: false } },
          ],
          apiDir,
        ),
      ).toThrow(/writeAgentApi: .* is not a top-level file name/);
      expect(readdirSync(join(apiDir, '..'))).toEqual(['api']);
      expect(readdirSync(apiDir)).toEqual([]);
    },
  );
});

describe('the ask Worker takes in no v1 file', () => {
  const API_PREFIX = 'site/public/api/';
  const ENDPOINT_FILES = new Set(V2_FILES);
  /** A path under site/public/api/ that is not a top-level v2 endpoint file. */
  const notV2Endpoint = (repoRel: string) => {
    const rest = repoRel.slice(API_PREFIX.length);
    return rest.includes('/') || !ENDPOINT_FILES.has(rest);
  };

  it('bundles only top-level v2 endpoint files from site/public/api/', async () => {
    // esbuild is what wrangler bundles with. It is not a dependency of site/, so it is loaded
    // through tsx, which is a thin layer over it; the metafile lists every file the bundle took in.
    const fromSite = createRequire(join(REPO_ROOT, 'site', 'package.json'));
    const esbuild = createRequire(realpathSync(fromSite.resolve('tsx/package.json')))('esbuild') as {
      build(options: Record<string, unknown>): Promise<{ metafile: { inputs: Record<string, unknown> } }>;
    };
    const built = await esbuild.build({
      entryPoints: [join(REPO_ROOT, 'workers', 'ask', 'src', 'index.ts')],
      absWorkingDir: REPO_ROOT,
      bundle: true,
      write: false,
      metafile: true,
      format: 'esm',
      platform: 'neutral',
      external: ['cloudflare:*', 'node:*'],
      logLevel: 'silent',
    });
    const fromApi = Object.keys(built.metafile.inputs).filter((p) => p.startsWith(API_PREFIX));
    expect(fromApi.length).toBeGreaterThan(0);
    expect(fromApi.filter(notV2Endpoint)).toEqual([]);
  });

  it.each([['build-index.ts'], ['score-questions.ts']])(
    'builds from top-level v2 endpoint files only (scripts/%s)',
    (script) => {
      const text = readFileSync(join(REPO_ROOT, 'workers', 'ask', 'scripts', script), 'utf-8');
      // The lines of code: a comment line may name anything, so it is not read.
      const lines = text.split('\n').filter((line) => !/^\s*(\/\/|\/?\*)/.test(line));
      const code = lines.join('\n');
      const count = (s: string) => code.split(s).length - 1;
      const DECLARATION = "const API_DIR = new URL('../../../site/public/api/', import.meta.url);";
      const HELPER = "const read = (file: string) => JSON.parse(readFileSync(new URL(file, API_DIR), 'utf8'));";
      // The API directory is reached only through the read helper: declared once and used once,
      // inside it. A second use, such as `readFileSync(new URL('v1/x.json', API_DIR))`, fails here.
      expect(count(DECLARATION), 'the API_DIR declaration').toBe(1);
      expect(count(HELPER), 'the read helper').toBe(1);
      expect(count('API_DIR'), 'API_DIR is used outside the read helper').toBe(2);
      // No other line of code names the directory, as a path of its own.
      expect(lines.filter((line) => line.includes('public/api') && !line.includes(DECLARATION))).toEqual([]);
      // Each file it reads through the helper, by name: a bare `read(`, not a method such as `reader.read(`.
      const args = [...code.matchAll(/(?<![.\w])read\(([^)]*)\)/g)].map((m) => m[1]!);
      expect(args.length).toBeGreaterThan(0);
      const names = args.map((a) => /^'([^'/]+)'$/.exec(a)?.[1] ?? `<not a plain file name: ${a}>`);
      expect(names.map((n) => API_PREFIX + n).filter(notV2Endpoint)).toEqual([]);
    },
  );
});
