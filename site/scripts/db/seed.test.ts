/**
 * seed.test.ts — the topic auto-tag seed (the #78 cross-content payoff). Freshly
 * seeds the real corpus and asserts the shared subject axis it produces: canonical
 * topics span multiple content types, area topics tag their papers, every catalog
 * item is covered, and the alias map is consistent.
 */

import { describe, it, expect, beforeAll } from 'vitest';
import { join } from 'node:path';
import { buildPapersModel } from '../parser/papers.js';
import { openDb, REPO_ROOT, type Db } from './lib.js';
import { extractCatalogEntries } from './extract.js';
import { seedPapers, seedCatalog, seedDatasets, seedTopics } from './seed.js';

let db: Db;
let summary: { topics: number; tags: number };

beforeAll(() => {
  db = openDb();
  const papersPath = join(REPO_ROOT, 'Papers.md');
  seedPapers(db, buildPapersModel(papersPath), papersPath);
  seedCatalog(db, extractCatalogEntries(join(REPO_ROOT, 'Software.md')), 'software', new Set<string>());
  seedCatalog(db, extractCatalogEntries(join(REPO_ROOT, 'Databases.md')), 'database', new Set<string>());
  seedDatasets(db, new Set<string>());
  summary = seedTopics(db);
});

const count = (sql: string, ...args: unknown[]) =>
  (db.prepare(sql).get(...(args as never[])) as { n: number }).n;

describe('seedTopics', () => {
  it('produces topics and tags', () => {
    expect(summary.topics).toBeGreaterThan(0);
    expect(summary.tags).toBeGreaterThan(0);
  });

  it('seeds exactly 8 themes and every fine tag has a valid theme (disjoint slugs)', () => {
    const themes = (db.prepare("SELECT slug FROM topics WHERE tier='theme'").all() as {slug:string}[]).map(r=>r.slug).sort();
    expect(themes).toEqual([
      'ai-methods-tooling','bioprocess-scale-up','cell-lines-engineering','food-safety',
      'media-growth-factors','metabolism-modeling','scaffolding-biomaterials','sensory-flavor',
    ]);
    expect(count("SELECT COUNT(*) n FROM topics WHERE tier='tag' AND theme_slug NOT IN (SELECT slug FROM topics WHERE tier='theme')")).toBe(0);
    expect(count("SELECT COUNT(*) n FROM topics t1 JOIN topics t2 ON t1.slug=t2.slug WHERE t1.tier<>t2.tier")).toBe(0);
  });

  it('the metabolic-modeling fine tag spans >=3 content types (the cross-content hub)', () => {
    const types = count(
      "SELECT COUNT(DISTINCT i.type) n FROM item_topics it JOIN items i ON i.id=it.item_id WHERE it.topic_id='topic:metabolic-modeling'",
    );
    expect(types).toBeGreaterThanOrEqual(3);
  });

  it('a theme links to its matrix area and tags papers in that area', () => {
    const area = db.prepare("SELECT area_key FROM topics WHERE item_id='topic:media-growth-factors'").get() as { area_key: string | null };
    expect(area?.area_key).toBeTruthy();
    const papers = count(
      "SELECT COUNT(*) n FROM item_topics it JOIN items i ON i.id=it.item_id WHERE it.topic_id='topic:media-growth-factors' AND i.type='paper'",
    );
    expect(papers).toBeGreaterThan(0);
  });

  it('every catalog item is tagged with >=1 topic (full coverage)', () => {
    const untagged = count(
      'SELECT COUNT(*) n FROM catalog c WHERE NOT EXISTS (SELECT 1 FROM item_topics it WHERE it.item_id=c.item_id)',
    );
    expect(untagged).toBe(0);
  });

  it('every alias resolves to an existing topic', () => {
    const dangling = count(
      'SELECT COUNT(*) n FROM aliases a WHERE NOT EXISTS (SELECT 1 FROM topics t WHERE t.item_id=a.topic_id)',
    );
    expect(dangling).toBe(0);
  });

  it('supports multi-tagging (some item carries >1 topic)', () => {
    const maxTags = count('SELECT MAX(c) n FROM (SELECT COUNT(*) c FROM item_topics GROUP BY item_id)');
    expect(maxTags).toBeGreaterThan(1);
  });

  it('does not seed the single-cell-atlases tag from the word "atlas" alone', () => {
    // A bare `atlas` keyword tagged every database under the "Livestock Multi-Tissue
    // Atlases" group, and any bulk deposit described as an atlas, as single-cell.
    // This covers the SEED rule only: the served tags are the committed, curated rows in
    // item_topics.ndjson, which override the seed on re-import.
    const hasTag = (id: string) =>
      count("SELECT COUNT(*) n FROM item_topics WHERE item_id=? AND topic_id='topic:single-cell-atlases'", id) > 0;
    expect(hasTag('db:farmgtex'), 'bulk resource tagged via its group name').toBe(false);
    expect(hasTag('ds:cra019589'), 'bulk epigenome row tagged because its text says atlas').toBe(false);
    expect(hasTag('paper:238'), 'bulk RNA-seq paper tagged because its title says atlas').toBe(false);
    expect(hasTag('db:human-cell-atlas-hca'), 'a cell atlas must still be tagged').toBe(true);
    expect(hasTag('ds:gse184128'), 'an scRNA-seq inventory row must still be tagged').toBe(true);
  });
});
