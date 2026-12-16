/** inventory-species.test.ts: each class page's inventory rows carry the species their records hold. */
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { describe, expect, it, onTestFinished } from 'vitest';
import type { Root, Table } from 'mdast';
import { toString as mdastToString } from 'mdast-util-to-string';

import { SPECIES_ATTRIBUTE, parseSpecies } from '../../src/lib/species-filter';
import { SPECIES_PAGES } from '../parser/datasets';
import { buildDatasetInventory, cellText } from '../parser/dataset-inventory';
import { parseFile, parseMarkdown } from '../parser/markdown';
import { inventorySpecies, loadInventoryRecordsByPage, type InventoryRecord } from './inventory-species';

const REPO_ROOT = fileURLToPath(new URL('../../../', import.meta.url));
const MD = '# Mammals\n\n| A | B | C |\n|---|---|---|\n| not | an | inventory |\n\n## Complete data inventory\n\n' +
  '| Study | Species | Data |\n|---|---|---|\n| One | *Bos taurus* | x |\n| Two | *Sus scrofa* | x |\n\n## Data on request\n\n' +
  '| Study | Paper | Data availability statement |\n|---|---|---|\n| Three | x | x |\n| Four | x | x |\n';

/** Every table row's tag, table by table, header rows included. */
const tags = (root: Root): (string | undefined)[][] =>
  root.children.filter((n): n is Table => n.type === 'table')
    .map((t) => t.children.map((r) => (r.data as { hProperties?: Record<string, string> } | undefined)?.hProperties?.[SPECIES_ATTRIBUTE]));
/** Records for MD's inventory, its rows named in order ("One", "Two"), unless `names` says otherwise. */
const records = (species: string[][], names = ['One', 'Two', 'Three']): InventoryRecord[] =>
  species.map((s, i) => ({ name: names[i]!, species: s }));
const run = (md: string, species: string[][], sourcePath = 'Datasets/Mammals.md', page = 'Mammals', names?: string[]) => {
  const root = parseMarkdown(md);
  inventorySpecies({ sourcePath, recordsByPage: new Map([[page, records(species, names)]]) })(root);
  return tags(root);
};

/**
 * Astro's own Markdown processor, the one the canonical pages render through, resolved through `astro` since the site
 * does not depend on it by name. The content layer hands it `markdown.gfm` (true in astro.config.mjs) and
 * `markdown.smartypants` (unset, which it reads as remark-smartypants' defaults), and runs the site's remark plugins
 * after smartypants; this does the same, without syntax highlighting, which acts after every remark plugin.
 */
const fromAstro = createRequire(createRequire(import.meta.url).resolve('astro/package.json'));
const { createMarkdownProcessor } = (await import(pathToFileURL(fromAstro.resolve('@astrojs/markdown-remark')).href)) as {
  createMarkdownProcessor: (options: object) => Promise<{ render: (md: string) => Promise<unknown> }>;
};
/** The tree after `inventorySpecies` has run in Astro's pipeline. */
async function astroRender(md: string, sourcePath: string, recordsByPage: Map<string, InventoryRecord[]>): Promise<Root> {
  let tree: Root | undefined;
  const processor = await createMarkdownProcessor({
    gfm: true,
    syntaxHighlight: false,
    remarkPlugins: [() => inventorySpecies({ sourcePath, recordsByPage }), () => (t: Root) => { tree = t; }],
  });
  await processor.render(md);
  return tree!;
}

describe('inventorySpecies', () => {
  it('tags the inventory\'s rows in order, its header and every other table left alone', () => {
    expect(run(MD, [['cow'], ['pig']])).toEqual([[undefined, undefined], [undefined, 'cow', 'pig'], [undefined, undefined, undefined]]);
  });
  it('joins a row\'s several species', () => {
    expect(run(MD, [['fish', 'atlantic salmon'], ['fish']])[1]).toEqual([undefined, 'fish|atlantic salmon', 'fish']);
  });
  it('tags nothing when the row count and the records disagree, rather than the wrong rows', () => {
    const none = [[undefined, undefined], [undefined, undefined, undefined], [undefined, undefined, undefined]];
    expect(run(MD, [['cow']])).toEqual(none);
    expect(run(MD, [['cow'], ['pig'], ['goat']])).toEqual(none);
  });
  // Round 2 of the review: the count alone let a stale file of the same length tag rows with other rows' species.
  it('tags nothing when a row\'s Study text is not its record\'s name, though the count agrees', () => {
    const none = [[undefined, undefined], [undefined, undefined, undefined], [undefined, undefined, undefined]];
    expect(run(MD, [['cow'], ['pig']], undefined, undefined, ['Two', 'One'])).toEqual(none);
    expect(run(MD, [['cow'], ['pig']], undefined, undefined, ['One', 'Two '])).toEqual(none);
  });
  // Round 12: a file written before records carried species matched on count and names, then threw in `tag`.
  it('tags nothing, and does not throw, when a record has no species list though its name and the count agree', () => {
    const none = [[undefined, undefined], [undefined, undefined, undefined], [undefined, undefined, undefined]];
    for (const missing of [undefined, null, 'cow']) {
      const root = parseMarkdown(MD);
      const stale = [{ name: 'One', species: ['cow'] }, { name: 'Two', species: missing }] as unknown as InventoryRecord[];
      inventorySpecies({ sourcePath: 'Datasets/Mammals.md', recordsByPage: new Map([['Mammals', stale]]) })(root);
      expect(tags(root)).toEqual(none);
    }
  });
  // Round 5 of the review: Astro curls quotes and dashes before the site's remark plugins run, so the rendered Study
  // text of a title with an apostrophe no longer equalled its record's name, and the page lost its filter. Round 8: the
  // fold was then held to a hand-curled cell, which assumed `--` becomes an en dash, where Astro's settings make it an
  // em dash. So each case is rendered by Astro's own processor, and the record's name is the cell's own plain text.
  it.each([
    ['two hyphens, which Astro makes an em dash', 'Pig -- muscle'],
    ['three hyphens', 'Pig---muscle'],
    ['an em dash as written', 'Pig \u2014 muscle'],
    ['an en dash as written', 'Pig \u2013 muscle'],
    ['straight quotes and an apostrophe', 'Pigs\' "muscle" and \'fat\''],
    ['three dots', 'Pig muscle...'],
    ['curly quotes as written', 'Pigs\u2019 \u201Cmuscle\u201D'],
    // Round 10: two more forms smartypants rewrites, backtick quotes and a spaced ellipsis.
    ['backtick quotes', 'The ``ideal\'\' steak'],
    ['a spaced ellipsis', 'Pig muscle. . .'],
  ])('tags a row whose Study cell holds %s, as Astro renders it', async (_, study) => {
    const md = MD.replace('| One |', `| ${study} |`);
    const root = await astroRender(md, 'Datasets/Mammals.md', new Map([['Mammals', records([['cow'], ['pig']], [cellText(study), 'Two'])]]));
    expect(tags(root)[1]).toEqual([undefined, 'cow', 'pig']);
  });
  it('still tags nothing, as Astro renders it, when a curled Study cell is another name', async () => {
    const md = MD.replace('| One |', '| Pigs\' "muscle" -- fat |');
    const root = await astroRender(md, 'Datasets/Mammals.md', new Map([['Mammals', records([['cow'], ['pig']], ['Pigs\' muscle -- fat', 'Two'])]]));
    expect(tags(root)[1]).toEqual([undefined, undefined, undefined]);
  });
  it('leaves a page with no records, and a page outside Datasets/, alone', () => {
    for (const got of [run(MD, [['cow'], ['pig']], 'Datasets/Birds.md'), run(MD, [['cow'], ['pig']], 'Methods/Mammals.md')]) {
      expect(got.flat().every((t) => t === undefined)).toBe(true);
    }
  });
});

describe('loadInventoryRecordsByPage', () => {
  it('is empty before parse has written the file', () => {
    expect(loadInventoryRecordsByPage(join(tmpdir(), 'no-such-datasets.json')).size).toBe(0);
  });
  it('keeps each page\'s rows in order', () => {
    const dir = mkdtempSync(join(tmpdir(), 'inventory-species-'));
    onTestFinished(() => rmSync(dir, { recursive: true, force: true }));
    const path = join(dir, 'datasets.json');
    writeFileSync(path, JSON.stringify({ inventory: [
      { page: 'A', name: 'a1', species: ['x'] }, { page: 'B', name: 'b1', species: [] }, { page: 'A', name: 'a2', species: ['y', 'z'] },
    ] }));
    expect([...loadInventoryRecordsByPage(path)]).toEqual([
      ['A', [{ name: 'a1', species: ['x'] }, { name: 'a2', species: ['y', 'z'] }]], ['B', [{ name: 'b1', species: [] }]],
    ]);
  });
});

// The committed pages against the committed records: a row tagged with another row's species would filter wrongly
// and nothing else would show it, so each tagged row's Study cell is matched to its record's.
describe('the committed class pages', () => {
  const inventory = buildDatasetInventory().inventory;
  const byPage = loadInventoryRecordsByPage();
  it.each(SPECIES_PAGES.filter((p) => inventory.some((r) => r.page === p)))('%s tags every row with its own record\'s species', (page) => {
    const root = parseFile(join(REPO_ROOT, 'Datasets', `${page}.md`));
    inventorySpecies({ sourcePath: `Datasets/${page}.md`, recordsByPage: byPage })(root);
    const at = root.children.findIndex((n) => n.type === 'heading' && n.depth === 2 && mdastToString(n) === 'Complete data inventory');
    const table = root.children.slice(at).find((n): n is Table => n.type === 'table')!;
    const records = inventory.filter((r) => r.page === page);
    const rows = table.children.slice(1);
    expect(rows).toHaveLength(records.length);
    rows.forEach((row, i) => {
      const record = records[i]!;
      const tag = (row.data as { hProperties?: Record<string, string> } | undefined)?.hProperties?.[SPECIES_ATTRIBUTE];
      expect(mdastToString(row.children[0]!), record.id).toBe(mdastToString(parseMarkdown(record.columns.Study!)));
      expect(parseSpecies(tag), record.id).toEqual(record.species);
      expect(record.species.length, record.id).toBeGreaterThan(0);
    });
  });
  // The same pages as Astro renders them, quotes and dashes curled before the transform runs: a page whose Study text
  // the fold cannot match to its records loses its whole filter, and nothing else on the page shows it.
  it.each(SPECIES_PAGES.filter((p) => inventory.some((r) => r.page === p)))('%s keeps every row\'s species as Astro renders it', async (page) => {
    const md = readFileSync(join(REPO_ROOT, 'Datasets', `${page}.md`), 'utf-8');
    const root = await astroRender(md, `Datasets/${page}.md`, byPage);
    const at = root.children.findIndex((n) => n.type === 'heading' && n.depth === 2 && mdastToString(n) === 'Complete data inventory');
    const rows = root.children.slice(at).find((n): n is Table => n.type === 'table')!.children.slice(1);
    const records = inventory.filter((r) => r.page === page);
    expect(rows.map((row) => parseSpecies((row.data as { hProperties?: Record<string, string> } | undefined)?.hProperties?.[SPECIES_ATTRIBUTE])))
      .toEqual(records.map((r) => r.species));
  });
});
