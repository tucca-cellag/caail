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
 * MDX evaluates before any import, and the plugin skill and the two definition files
 * (Taxonomy.md, GLOSSARY.md), which are read as plain Markdown. Each is typed by hand, so
 * each is checked against the list here.
 *
 * `anchor` matches the start of exactly one line in the file, and only that line is read,
 * with the indented lines that continue it when the anchor opens a list item. So a type
 * named somewhere else in the file cannot stand in for one this copy leaves out.
 *
 * An entry marked `sentence` is wrapped prose instead, where the list runs across a line
 * break: `anchor` matches exactly once in the file, read with each paragraph's line breaks
 * as spaces, and only the sentence it begins inside is read, from the match to its end.
 * With `until` as well, the read stops where `until` first matches in that sentence, and
 * fails when it matches nowhere there.
 */
const HAND_TYPED_COPIES: {
  file: string;
  path: string;
  anchor: RegExp;
  what: string;
  sentence?: true;
  until?: RegExp;
}[] = [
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
  {
    // The sentence goes on to name four of the types again (what never enters the matrix),
    // which would stand in for any of them the list itself dropped, so read only the list.
    file: 'Taxonomy.md',
    path: '../../../Taxonomy.md',
    anchor: /They tag /,
    sentence: true,
    until: /, so they reach /,
    what: 'the list in the Subject themes bullet of "Two axes, and how to tell which one you are reading"',
  },
  {
    file: 'Taxonomy.md',
    path: '../../../Taxonomy.md',
    anchor: /A separate axis from the matrix: /,
    sentence: true,
    what: 'the opening sentence of the "Subject themes (topic tags)" section',
  },
  {
    file: 'GLOSSARY.md',
    path: '../../../GLOSSARY.md',
    anchor: /One of the eight top-level browse subjects, /,
    sentence: true,
    what: 'the opening sentence of the "Subject theme" entry',
  },
  {
    file: 'GLOSSARY.md',
    path: '../../../GLOSSARY.md',
    anchor: /Distinct from a subject theme, /,
    sentence: true,
    what: 'the closing contrast of the "Research area" entry',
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

/**
 * The sentence of `text` that `anchor` begins inside, line breaks read as spaces, cut short
 * where `until` first matches when it is given. Throws unless the anchor matches exactly
 * once, the sentence ends, and `until` (if given) occurs in it.
 */
function anchoredSentence(text: string, anchor: RegExp, file: string, until?: RegExp): string {
  const everywhere = new RegExp(anchor.source, `${anchor.flags.replace('g', '')}g`);
  const hits = text
    .split(/\n\s*\n/)
    .map((p) => p.replace(/\s+/g, ' '))
    .flatMap((p) => [...p.matchAll(everywhere)].map((m) => p.slice(m.index)));
  if (hits.length !== 1) {
    throw new Error(`${file}: ${anchor} matches ${hits.length} times, expected exactly 1`);
  }
  // A stop may sit inside closing marks (`."`, `.)`, a code span, emphasis) before the space.
  const end = /[.!?]["')\]`_*]*(?=\s|$)/.exec(hits[0]);
  if (!end) throw new Error(`${file}: the sentence at ${anchor} has no end: ${hits[0]}`);
  const sentence = hits[0].slice(0, end.index + end[0].length);
  if (!until) return sentence.replace(/\*+/g, '');
  const stop = sentence.search(until);
  if (stop === -1) throw new Error(`${file}: ${until} does not occur in the sentence at ${anchor}: ${sentence}`);
  return sentence.slice(0, stop).replace(/\*+/g, '');
}

describe('hand-typed copies of the type list', () => {
  for (const copy of HAND_TYPED_COPIES) {
    it(`${copy.file}: ${copy.what} names every content type on the topic axis`, () => {
      const text = readFileSync(fileURLToPath(new URL(copy.path, import.meta.url)), 'utf8');
      if (copy.until && !copy.sentence) throw new Error(`${copy.file}: \`until\` is read only with \`sentence\``);
      const passage = copy.sentence
        ? anchoredSentence(text, copy.anchor, copy.file, copy.until)
        : anchoredText(text, copy.anchor, copy.file);
      const missing = TOPIC_CONTENT_TYPES.filter((t) => !new RegExp(`\\b${escapeRegExp(t.plural)}\\b`).test(passage));
      expect(
        missing.map((t) => t.plural),
        `${copy.file} (${copy.what}) does not name ${missing.map((t) => `"${t.plural}"`).join(', ')}: ${passage}`,
      ).toEqual([]);
    });
  }
});

describe('anchoredSentence', () => {
  const prose = 'Before it.\nThe list names papers and\nsoftware. It leaves out databases.\n\nThe next paragraph.\n';

  it('reads the one sentence across its line break, and nothing after it', () => {
    expect(anchoredSentence(prose, /The list names /, 'fixture')).toBe('The list names papers and software.');
  });

  it('ends a sentence whose stop sits inside a closing quote or bracket, and reads nothing after it', () => {
    const quoted = 'The list said "papers and\nsoftware." It leaves out databases.\n';
    expect(anchoredSentence(quoted, /The list said /, 'fixture')).toBe('The list said "papers and software."');
    const bracketed = 'The list said (papers and software.) It leaves out databases.\n';
    expect(anchoredSentence(bracketed, /The list said /, 'fixture')).toBe('The list said (papers and software.)');
  });

  it('stops at `until`, and refuses an `until` the sentence does not hold', () => {
    expect(anchoredSentence(prose, /The list names /, 'fixture', / and /)).toBe('The list names papers');
    expect(() => anchoredSentence(prose, /The list names /, 'fixture', /databases/)).toThrow(/does not occur/);
  });

  it('refuses an anchor that matches nowhere or more than once, and a sentence with no end', () => {
    expect(() => anchoredSentence(prose, /absent/, 'fixture')).toThrow(/matches 0 times/);
    expect(() => anchoredSentence(`${prose}\nThe list names x.\n`, /The list names /, 'fixture')).toThrow(/matches 2 times/);
    expect(() => anchoredSentence('The list names papers\n', /The list names /, 'fixture')).toThrow(/has no end/);
  });
});
