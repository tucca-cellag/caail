/**
 * inventory-species.ts: a remark transform that puts each data-inventory row's recorded species on
 * its `<tr>` as `data-species`, which `DataTableViews.astro` filters by
 * (tucca-cellag/caail-planning#907).
 *
 * The species come from the record (`api/datasets.json`), never from the table's Species cell. The
 * cells hold scientific names, and one species stands there under two of them (*Litopenaeus* and
 * *Penaeus vannamei*), so a filter reading cells would split it.
 *
 * The join is POSITIONAL, as dataset-cards.ts's is: the Nth row of the page's inventory table and the
 * Nth record of that page, both in `ordinal` order. Position alone would tag a stale `api/datasets.json`'s
 * species onto whichever rows now stand there, so each row's Study text must equal its record's `name`
 * (the same plain text, `cellText` in dataset-inventory.ts) before any row is tagged. Astro curls quotes and
 * dashes (remark-smartypants) before any remark plugin of the site's runs, so the two are compared after
 * `typographic` folds both the same way. A page where a count or a name disagrees, or a record holds no species list
 * (a file written before records carried one), is left untagged, so a stale file shows a table with no filter rather
 * than one that filters by another row's species, or a failed build. `inventory-species.test.ts` runs it over every class page.
 */

import { existsSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import type { Root, Table, TableRow } from 'mdast';
import { toString as mdastToString } from 'mdast-util-to-string';

import { SPECIES_ATTRIBUTE, SPECIES_SEPARATOR } from '../../src/lib/species-filter.ts';
import { INVENTORY_HEADING } from '../parser/datasets.ts';

const API_PATH = fileURLToPath(new URL('../../public/api/datasets.json', import.meta.url));

/**
 * Text with the punctuation smartypants rewrites folded back to what a source writes, under the settings Astro gives it
 * (remark-smartypants' defaults, as `markdown.smartypants` is unset): curly quotes to straight, as are the backtick
 * quotes (` ``x'' `) those settings curl too, an ellipsis and a spaced `. . .` to three dots, and an em dash to `--`,
 * which is what those settings make an em dash from. They make no en dash, so one is left alone. Applied to both sides, so a dash or quote written either way in the Markdown compares equal to its
 * curled form. `inventory-species.test.ts` renders its cases through Astro's own processor, so a change to those
 * settings fails there rather than dropping a page's filter.
 */
export const typographic = (text: string): string =>
  text.replace(/[\u2018\u2019]/g, "'").replace(/[\u201C\u201D]/g, '"').replace(/``|''/g, '"')
    .replace(/\u2026|\. \. \./g, '...').replace(/\u2014/g, '--');

/** One inventory row's record: the plain text of its Study cell, and its species. */
export interface InventoryRecord {
  name: string;
  species: string[];
}

/** Each page's inventory records, in table order. Empty when the file is absent (no parse yet). */
export function loadInventoryRecordsByPage(path: string = API_PATH): Map<string, InventoryRecord[]> {
  const out = new Map<string, InventoryRecord[]>();
  if (!existsSync(path)) return out;
  const { inventory } = JSON.parse(readFileSync(path, 'utf-8')) as { inventory: { page: string; name: string; species: string[] }[] };
  for (const { page, name, species } of inventory) (out.get(page) ?? out.set(page, []).get(page)!).push({ name, species });
  return out;
}

/** Tag the rows of a `Datasets/<page>.md` page's inventory table; any other page is left alone. */
export function inventorySpecies(options: { sourcePath: string; recordsByPage: Map<string, InventoryRecord[]> }) {
  return (tree: Root) => {
    if (!options.sourcePath.startsWith('Datasets/')) return;
    const records = options.recordsByPage.get(options.sourcePath.slice('Datasets/'.length).replace(/\.md$/i, ''));
    if (!records) return;
    let inside = false;
    for (const node of tree.children) {
      if (node.type === 'heading' && node.depth === 2) inside = mdastToString(node).trim() === INVENTORY_HEADING;
      if (!inside || node.type !== 'table') continue;
      const rows = (node as Table).children.slice(1); // the first row is the header
      const same = rows.length === records.length
        && rows.every((row, i) => row.children[0] !== undefined && Array.isArray(records[i]!.species)
          && typographic(mdastToString(row.children[0]).trim()) === typographic(records[i]!.name));
      if (same) rows.forEach((row, i) => tag(row, records[i]!.species));
      return;
    }
  };
}

function tag(row: TableRow, species: string[]): void {
  const data = (row.data ??= {}) as { hProperties?: Record<string, unknown> };
  data.hProperties = { ...data.hProperties, [SPECIES_ATTRIBUTE]: species.join(SPECIES_SEPARATOR) };
}
