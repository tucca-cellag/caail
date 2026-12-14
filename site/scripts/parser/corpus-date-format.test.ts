/**
 * What a corpus date dates, checked against what the corpus stamp actually hashes
 * (tucca-cellag/caail-planning#153). The stamp hashes every table in `TABLES_PK`, and each file of
 * `STAMPED_BESIDE` that exists, so the served wording has to cover each one, or say why it needs no
 * word of its own. Each text that composes the two constants is checked too, for how it joins them.
 */

import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

import { TABLES_PK } from '../db/lib.js';
import { STAMPED_BESIDE } from '../db/corpus-stamp.js';
import { VERSION_NOTE } from './agent-api.js';
import { CORPUS_DATE_COVERS, CORPUS_DATE_EXCLUDES } from './corpus-date-format.js';
import { corpusDateNote } from './llms-corpus-date.js';
import { buildOpenApiDocument } from './openapi.js';

/**
 * Each stamped table and the words in `CORPUS_DATE_COVERS` that cover it, or null with the reason
 * it needs none. A table added to `TABLES_PK` fails the first test until it is placed here, which is
 * the moment to decide whether the served wording still says what the date covers.
 */
const COVERAGE: Record<string, readonly string[] | { none: string }> = {
  items: { none: 'the id registry behind every record below' },
  papers: ['papers'],
  retired_paper_ids: { none: 'tombstones for retired paper ids, part of the papers' },
  areas: ['matrix axes'],
  methods: ['matrix axes'],
  matrix_cells: ['matrix axes'],
  catalog: ['software', 'databases'],
  dataset_rows: ['datasets'],
  dataset_entries: ['datasets'],
  // Not 'datasets': the API says on-request studies are not datasets, so they get words of their own.
  datasets_on_request: ['shared only on request'],
  reports: ['field reports'],
  topics: ['topics'],
  item_topics: ['topics'],
  aliases: { none: 'alternative ids for the records above' },
  // The stamp hashes it when it exists, so a change to it alone moves the date, and the wording
  // has to say so.
  'id-map.json': ['id map'],
};

describe('CORPUS_DATE_COVERS', () => {
  it('places every table the corpus stamp hashes, and each file beside them it hashes, and no other', () => {
    expect(Object.keys(COVERAGE).sort()).toEqual([...Object.keys(TABLES_PK), ...STAMPED_BESIDE].sort());
  });

  it('names a word for every table that needs one', () => {
    for (const [table, words] of Object.entries(COVERAGE)) {
      if (!Array.isArray(words)) continue;
      for (const word of words) expect(CORPUS_DATE_COVERS, `${table}: "${word}"`).toContain(word);
    }
  });

  it('names what it does not date', () => {
    expect(CORPUS_DATE_EXCLUDES).toMatch(/citation counts/);
    expect(CORPUS_DATE_EXCLUDES).toMatch(/taxonomy definitions/);
  });
});

/** The agent API page, whose line on the corpus date names the two constants as MDX expressions. */
const AGENT_API_PAGE = fileURLToPath(new URL('../../src/content/docs/agent-api.mdx', import.meta.url));

/** Each text that says what a corpus date dates, with the constants in place as its reader sees them. */
const COMPOSED: ReadonlyArray<readonly [string, string]> = [
  ["index.json's versionNote", VERSION_NOTE],
  ["openapi.json's info.description", (buildOpenApiDocument('2026-01-15', 1) as { info: { description: string } }).info.description],
  [
    'the agent API page',
    readFileSync(AGENT_API_PAGE, 'utf-8')
      .replaceAll('{CORPUS_DATE_COVERS}', CORPUS_DATE_COVERS)
      .replaceAll('{CORPUS_DATE_EXCLUDES}', CORPUS_DATE_EXCLUDES),
  ],
  ["llms.txt's corpus-date line", corpusDateNote('2026-01-15', 'llms.txt')],
];

describe('the texts that compose CORPUS_DATE_COVERS and CORPUS_DATE_EXCLUDES', () => {
  // CORPUS_DATE_COVERS ends on "the version 1 ids that no longer name a current item", so an
  // exclusion run on after it in the same sentence (", not other served data, ...") reads as one
  // more thing those ids no longer name. Each text ends that sentence first, as
  // llms-corpus-date.ts does.
  it.each(COMPOSED)('%s says what the date does not date in a sentence of its own', (_name, text) => {
    expect(text.split(CORPUS_DATE_COVERS)).toHaveLength(2);
    expect(text).toContain(CORPUS_DATE_EXCLUDES);
    const after = text.slice(text.indexOf(CORPUS_DATE_COVERS) + CORPUS_DATE_COVERS.length);
    const stop = after.indexOf('.');
    expect(stop === -1 ? after : after.slice(0, stop)).not.toContain(CORPUS_DATE_EXCLUDES);
  });
});
