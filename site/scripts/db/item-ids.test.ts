/**
 * item-ids.test.ts: the one map from item type to id prefix agrees with schema.sql's `items.type`
 * CHECK, in both directions, and the other forms of it are derived from it.
 */

import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';

import { SCHEMA_PATH } from './lib.js';
import { ITEM_PREFIX, TYPE_OF_PREFIX, isItemId, itemIdOf, itemTypeOf } from './item-ids.js';
import { V1_ID } from './id-map.js';

/** The types `items.type`'s CHECK admits in a schema's text; throws when it has none to read. */
function checkedItemTypes(sql: string): string[] {
  const table = sql.match(/CREATE TABLE items \(([\s\S]*?)\n\);/);
  const list = table?.[1].match(/CHECK \(type IN \(([^)]*)\)\)/);
  if (!list) throw new Error('no CHECK (type IN (...)) on the items table');
  return list[1].split(',').map((t) => t.trim().replace(/^'|'$/g, ''));
}

describe('checkedItemTypes, the test\'s reader of the schema', () => {
  it('reads the list from the items table only', () => {
    const sql = "CREATE TABLE items (\n  type TEXT CHECK (type IN ('a','b'))\n);\nCREATE TABLE other (\n  type TEXT CHECK (type IN ('c'))\n);";
    expect(checkedItemTypes(sql)).toEqual(['a', 'b']);
  });

  it('throws rather than reading an empty list when the CHECK is missing', () => {
    expect(() => checkedItemTypes('CREATE TABLE items (\n  type TEXT\n);')).toThrow('no CHECK');
  });
});

describe('ITEM_PREFIX', () => {
  it('names exactly the types schema.sql\'s items.type CHECK admits, in both directions', () => {
    const checked = checkedItemTypes(readFileSync(SCHEMA_PATH, 'utf-8'));
    expect(checked.length).toBeGreaterThan(0);
    expect(Object.keys(ITEM_PREFIX).sort()).toEqual([...checked].sort());
  });

  it('gives each type its own prefix of lowercase letters, so a prefix names one type', () => {
    const prefixes = Object.values(ITEM_PREFIX);
    for (const p of prefixes) expect(p).toMatch(/^[a-z]+$/);
    expect(new Set(prefixes).size).toBe(prefixes.length);
    for (const [type, prefix] of Object.entries(ITEM_PREFIX)) expect(TYPE_OF_PREFIX.get(prefix)).toBe(type);
    expect([...TYPE_OF_PREFIX.keys()].sort()).toEqual([...prefixes].sort());
  });
});

describe('itemIdOf and isItemId, the id-format rule db:check holds every live id to', () => {
  it('writes an id from every type and its slug', () => {
    for (const [type, prefix] of Object.entries(ITEM_PREFIX)) expect(itemIdOf(type, 'fixture')).toBe(`${prefix}:fixture`);
  });

  it('writes no id for a type the schema does not have, including a name every object carries', () => {
    for (const type of ['sw', 'Software', 'constructor', '__proto__', 'toString']) expect(itemIdOf(type, 'fixture'), type).toBeUndefined();
  });

  it('accepts an id with a type\'s prefix whatever its slug, and refuses any other', () => {
    for (const id of ['sw:fixture', 'ds:fixture.new', 'ds:Fixture-New', 'paper:1', 'topic:fixture', 'sw:a:b']) expect(isItemId(id), id).toBe(true);
    for (const id of ['fixture', 'xx:fixture', 'software:fixture', 'constructor:fixture', ':fixture']) expect(isItemId(id), id).toBe(false);
  });
});

describe('itemTypeOf', () => {
  it('reads the type from every prefix', () => {
    for (const [type, prefix] of Object.entries(ITEM_PREFIX)) expect(itemTypeOf(`${prefix}:fixture`)).toBe(type);
  });

  it('names no type for an id with no colon, an unknown prefix, or a name every object carries', () => {
    for (const id of ['fixture', 'xx:fixture', 'software:fixture', 'constructor:fixture', '__proto__:fixture', 'toString:fixture']) {
      expect(itemTypeOf(id), id).toBeUndefined();
    }
  });

  it('is what V1_ID admits: every prefix but topic', () => {
    for (const [type, prefix] of Object.entries(ITEM_PREFIX)) {
      const id = prefix === 'paper' ? 'paper:1' : `${prefix}:fixture`;
      expect(V1_ID.test(id), id).toBe(type !== 'topic');
    }
  });
});
