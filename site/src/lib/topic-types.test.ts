/**
 * topic-types.test.ts — the one list of content types the topic axis spans.
 */

import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { TOPIC_CONTENT_TYPES, TOPIC_TYPE_KEYS, listPhrase, topicTypeOfId, TOPIC_TYPES_PHRASE } from './topic-types';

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
