/**
 * vendor-placement-spec.ts: copy the placement spec's sub-area and whitespace vocabulary into
 * the catalog at a pinned commit. Opt-in and networked (it reads the spec through `gh api`), like
 * fetch:citations; parse and build read the committed copy offline (placement-spec.ts).
 *
 *   pnpm --dir site spec:vendor <owner/repo> <full 40-character commit sha>
 *
 * The spec lives in a private repository, named on tucca-cellag/caail-planning#397 rather than
 * here, and this repo is public, so only what the catalog serves or checks is copied: the spec's
 * word lists and the sub-areas, whitespace records and research areas they hang from. The rest of
 * the spec stays where it is. PIN.json records the commit, the source
 * file and its sha256, and the extract's sha256; placement-spec.ts refuses an extract that no
 * longer matches it, so the copy changes only by running this again, never by hand.
 *
 * The new copy is built in a scratch directory first, so a commit whose vocabulary the build would
 * refuse leaves the committed copy as it was (installCopy).
 */

import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { copyFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import {
  PLACEMENT_SPEC_DIR,
  SPEC_SOURCE,
  VOCABULARY_FILE,
  extractVocabulary,
} from './placement-spec.js';
import { runsAsMain } from '../db/lib.js';
import { buildSearchTerms } from './search-terms.js';
import { buildTaxonomyModel } from './taxonomy.js';

const sha256 = (data: string | Buffer) => createHash('sha256').update(data).digest('hex');

/**
 * Replace the copy in `target` with this one, once the build would accept it: a scratch copy goes
 * through the same vocabulary build `pnpm parse` runs. Anything refused leaves `target` as it was.
 */
export function installCopy(text: string, pin: object, target: string = PLACEMENT_SPEC_DIR): void {
  const scratch = mkdtempSync(join(tmpdir(), 'spec-vendor-'));
  try {
    writeFileSync(join(scratch, VOCABULARY_FILE), text);
    writeFileSync(join(scratch, 'PIN.json'), `${JSON.stringify(pin, null, 2)}\n`);
    buildSearchTerms(buildTaxonomyModel(), undefined, scratch);
    mkdirSync(target, { recursive: true });
    for (const f of [VOCABULARY_FILE, 'PIN.json']) copyFileSync(join(scratch, f), join(target, f));
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
}

function main(argv: string[]): void {
  const [repo = '', sha = ''] = argv;
  if (!/^[\w.-]+\/[\w.-]+$/.test(repo) || !/^[0-9a-f]{40}$/.test(sha)) {
    throw new Error('spec:vendor: give the spec\'s <owner/repo> and the full 40-character commit sha to pin');
  }
  const source = execFileSync(
    'gh',
    ['api', `repos/${repo}/contents/${SPEC_SOURCE}?ref=${sha}`, '-H', 'Accept: application/vnd.github.raw'],
    { maxBuffer: 16 * 1024 * 1024 },
  );
  const rules = JSON.parse(source.toString('utf-8')) as Record<string, unknown>;
  if (typeof rules.spec_version !== 'string' || rules.spec_version === '') {
    throw new Error(`spec:vendor: ${SPEC_SOURCE} at ${sha} names no spec_version`);
  }
  const text = `${JSON.stringify(extractVocabulary(rules), null, 2)}\n`;
  const pin = {
    sha,
    spec_version: rules.spec_version,
    vendored_at: new Date().toISOString().slice(0, 10),
    source: { path: SPEC_SOURCE, sha256: sha256(source) },
    files: { [VOCABULARY_FILE]: sha256(text) },
  };
  installCopy(text, pin);
  console.log(`spec:vendor pinned ${sha} (spec ${rules.spec_version}): ${VOCABULARY_FILE}`);
}

if (runsAsMain(import.meta.url)) main(process.argv.slice(2));
