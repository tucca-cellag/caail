/**
 * topic-types.test.ts — the one list of content types the topic axis spans.
 */

import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { TOPIC_CONTENT_TYPES, TOPIC_TYPE_KEYS, listPhrase, topicTypeOfId, TOPIC_TYPES_PHRASE } from './topic-types';
import { escapeRegExp } from './escape-regexp';

/** Item types the DB schema allows, read from the CHECK constraint on `items.type`. */
function schemaItemTypes(): string[] {
  const sql = readFileSync(fileURLToPath(new URL('../../db/schema.sql', import.meta.url)), 'utf8');
  const matches = [...sql.matchAll(/\btype\s+TEXT NOT NULL CHECK \(type IN \(([^)]*)\)\)/g)];
  expect(matches, 'expected exactly one CHECK constraint on items.type in schema.sql').toHaveLength(1);
  return [...matches[0][1].matchAll(/'([^']+)'/g)].map((m) => m[1]);
}

describe('TOPIC_CONTENT_TYPES', () => {
  it('names every content type the DB can hold, and nothing it cannot', () => {
    // The schema learned `report` before the topic axis did, and nothing compared the two.
    // `topic` rows are the topics themselves, not content.
    const content = schemaItemTypes().filter((t) => t !== 'topic');
    expect([...TOPIC_TYPE_KEYS].sort()).toEqual([...content].sort());
  });

  it('gives each type a distinct id prefix that no other prefix begins with', () => {
    // topicTypeOfId takes the first prefix that matches, so a prefix of a prefix would
    // file one type's ids under another.
    const prefixes = TOPIC_CONTENT_TYPES.map((t) => t.idPrefix);
    for (const a of prefixes) {
      expect(a.endsWith(':'), a).toBe(true);
      for (const b of prefixes) if (a !== b) expect(b.startsWith(a), `${b} begins with ${a}`).toBe(false);
    }
    expect(new Set(TOPIC_CONTENT_TYPES.map((t) => t.indexKey)).size).toBe(TOPIC_CONTENT_TYPES.length);
  });

  it('reads an id\'s type off its prefix, and names no type for an id on none', () => {
    for (const t of TOPIC_CONTENT_TYPES) expect(topicTypeOfId(`${t.idPrefix}x`)).toBe(t.type);
    expect(topicTypeOfId('report:rethink-priorities-ai-and-cultivated-meat-2026')).toBe('report');
    expect(topicTypeOfId('talk:x')).toBeNull();
    expect(topicTypeOfId('topic:ai-methods-tooling')).toBeNull();
    expect(topicTypeOfId('reports:x')).toBeNull();
  });
});

describe('listPhrase', () => {
  it('joins words as prose', () => {
    expect(listPhrase([])).toBe('');
    expect(listPhrase(['papers'])).toBe('papers');
    expect(listPhrase(['papers', 'software'])).toBe('papers and software');
    expect(listPhrase(['a', 'b', 'c'])).toBe('a, b and c');
  });

  it('names every type in TOPIC_TYPES_PHRASE', () => {
    for (const t of TOPIC_CONTENT_TYPES) expect(TOPIC_TYPES_PHRASE).toContain(t.plural);
  });
});

/**
 * The copies of the type list that cannot read TOPIC_TYPES_PHRASE: page frontmatter, which
 * MDX evaluates before any import, and the plugin skill, which an agent reads as plain
 * Markdown. Each is typed by hand, so each is checked against the list here.
 *
 * `anchor` matches the start of exactly one line in the file, and only that line is read,
 * with the indented lines that continue it when the anchor opens a list item. So a type
 * named somewhere else in the file cannot stand in for one this copy leaves out.
 */
const HAND_TYPED_COPIES: { file: string; path: string; anchor: RegExp; what: string }[] = [
  {
    file: 'site/src/content/docs/topics.mdx',
    path: '../content/docs/topics.mdx',
    anchor: /^description: /,
    what: 'the /topics/ page description',
  },
  {
    file: 'plugin/skills/caail/SKILL.md',
    path: '../../../plugin/skills/caail/SKILL.md',
    anchor: /^\| "What should I use for <cell-ag task>\?" \|/,
    what: 'the topics.json row of the "Question | Fetch" table',
  },
  {
    file: 'plugin/skills/caail/SKILL.md',
    path: '../../../plugin/skills/caail/SKILL.md',
    anchor: /^- use the subject index in `topics\.json`/,
    what: 'the "use the subject index in topics.json" bullet',
  },
];

/** The anchored line of `text`, joined with its indented continuation lines. Throws unless the anchor matches exactly one line. */
function anchoredText(text: string, anchor: RegExp, file: string): string {
  const lines = text.split('\n');
  const hits = lines.flatMap((l, i) => (anchor.test(l) ? [i] : []));
  if (hits.length !== 1) {
    throw new Error(`${file}: ${anchor} matches ${hits.length} lines, expected exactly 1`);
  }
  const block = [lines[hits[0]]];
  for (let i = hits[0] + 1; i < lines.length && /^\s+\S/.test(lines[i]); i++) block.push(lines[i]);
  // Markdown emphasis around a word (`**and**`) is not part of the word.
  return block.join(' ').replace(/\*+/g, '').replace(/\s+/g, ' ');
}

describe('hand-typed copies of the type list', () => {
  for (const copy of HAND_TYPED_COPIES) {
    it(`${copy.file}: ${copy.what} names every content type on the topic axis`, () => {
      const text = readFileSync(fileURLToPath(new URL(copy.path, import.meta.url)), 'utf8');
      const line = anchoredText(text, copy.anchor, copy.file);
      const missing = TOPIC_CONTENT_TYPES.filter((t) => !new RegExp(`\\b${escapeRegExp(t.plural)}\\b`).test(line));
      expect(
        missing.map((t) => t.plural),
        `${copy.file} (${copy.what}) does not name ${missing.map((t) => `"${t.plural}"`).join(', ')}: ${line}`,
      ).toEqual([]);
    });
  }
});
