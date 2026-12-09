/**
 * extract.ts — pull the DB-owned structured content out of the canonical
 * Markdown, reusing the real parser's mdast helpers. Used by both the bootstrap
 * ETL (canonical MD -> DB) and the emitter's fidelity checks. Promoted from the
 * sqlite-replatform extractGroupEntries / extractInventory / inlineMd.
 */

import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { isPublishedMarkdown } from '../../src/lib/canonical-files.js';
import { parseMarkdown, sectionsAfter } from '../parser/markdown.js';
import {
  BENCHMARKS_PAGE, entryHeadingDepth, INVENTORY_PAGES, isEntryHeading, isOnRequestHeading, ON_REQUEST_HEADING, ON_REQUEST_PAGES,
  pageFromPath, REFERENCE_PAGES,
} from '../parser/datasets.js';
import { isEditionSort, invalidEditionSort } from '../parser/reports.js';
import { slugify } from './lib.js';
import type { Root, Table, TableRow, TableCell } from 'mdast';

/**
 * Per-reference trailing blockquote run: the verbatim `> …` blockquote block(s)
 * immediately following each `<a id="N">` citation paragraph — Code, Data, Models, or
 * any label — keyed by ref id. Stored whole on the paper so the emitter reproduces them
 * in place; the DB's old typed code_url/data_url modelled only two labels, so an
 * unmodelled `> **Models**:` survived emit only by adjacency and floated onto the wrong
 * paper when a reference was added. The anchor match mirrors the parser's
 * whitespace-tolerant ANCHOR_OPEN_RE.
 */
export function extractPaperBlockquotes(path: string): Map<number, string> {
  const src = readFileSync(path, 'utf-8');
  const kids = parseMarkdown(src).children as any[];
  const out = new Map<number, string>();
  for (let i = 0; i < kids.length; i++) {
    const n = kids[i];
    if (n.type !== 'paragraph') continue;
    const head = src.slice(n.position.start.offset, n.position.start.offset + 48);
    const m = /^<a\s+id="(\d+)">/.exec(head);
    if (!m) continue;
    const parts: string[] = [];
    for (let j = i + 1; j < kids.length; j++) {
      if (kids[j].type !== 'blockquote') break;
      parts.push(src.slice(kids[j].position.start.offset, kids[j].position.end.offset));
    }
    if (parts.length) out.set(Number(m[1]), parts.join('\n\n'));
  }
  return out;
}

/** Minimal mdast text flatten (avoids importing mdast-util-to-string at runtime). */
export function flat(node: any): string {
  if (node == null) return '';
  if (typeof node.value === 'string') return node.value;
  if (Array.isArray(node.children)) return node.children.map(flat).join('');
  return '';
}

/**
 * Serialize an inline mdast node back to markdown (text/link/code/emphasis/…).
 * Table cell byte-offsets include the `|` delimiters, so offset-slicing is wrong;
 * child-serialization is a clean fixed point (re-parse -> re-serialize is stable).
 */
export function inlineMd(node: any): string {
  switch (node.type) {
    case 'text': return node.value;
    case 'inlineCode': return '`' + node.value + '`';
    case 'link': return `[${(node.children ?? []).map(inlineMd).join('')}](${node.url})`;
    case 'image': return `![${node.alt ?? ''}](${node.url})`;
    case 'emphasis': return `*${(node.children ?? []).map(inlineMd).join('')}*`;
    case 'strong': return `**${(node.children ?? []).map(inlineMd).join('')}**`;
    case 'delete': return `~~${(node.children ?? []).map(inlineMd).join('')}~~`;
    case 'break': return ' ';
    case 'html': return node.value;
    default: return node.children ? node.children.map(inlineMd).join('') : (node.value ?? '');
  }
}

export interface CatalogRaw {
  name: string;      // inline markdown of the H3 link text
  url: string;
  group: string;     // enclosing H2 label
  headingMd: string; // full H3 heading source after '### ' (preserves trailing annotations)
  bodyMd: string;    // raw body markdown after the H3, up to the next heading
}

/**
 * Every H3 catalog entry in a Software.md / Databases.md file, in document order,
 * WITH its raw body markdown (offset-sliced). Generalizes the sqlite-replatform
 * extractGroupEntries across all H2 groups.
 */
export function extractCatalogEntries(path: string): CatalogRaw[] {
  const src = readFileSync(path, 'utf-8');
  const kids = parseMarkdown(src).children as any[];
  const out: CatalogRaw[] = [];
  let group = '';
  for (let i = 0; i < kids.length; i++) {
    const n = kids[i];
    if (n.type !== 'heading') continue;
    if (n.depth === 2) { group = inlineMd(n).trim(); continue; }
    if (n.depth !== 3) continue;
    const link = (n.children as any[]).find((c) => c.type === 'link');
    if (!link) continue;
    let s: number | null = null, e = 0;
    for (let j = i + 1; j < kids.length; j++) {
      // An entry ends at the next H2/H3 (group or sibling entry); a deeper H4+ is body
      // content, so don't truncate the body there.
      if (kids[j].type === 'heading' && (kids[j] as any).depth <= 3) break;
      if (s === null) s = kids[j].position.start.offset;
      e = kids[j].position.end.offset;
    }
    out.push({
      name: (link.children ?? []).map(inlineMd).join('').trim(),
      url: link.url,
      group,
      headingMd: (n.children as any[]).map(inlineMd).join('').trim(),
      bodyMd: s === null ? '' : src.slice(s, e),
    });
  }
  return out;
}

/**
 * The matrix table's raw header markdown per axis: column headers (areas, skipping
 * the empty corner cell) and row labels (methods, first cell of each body row),
 * each as linked markdown. Keyed by the flattened label so seed can match them to
 * the parser model's plain labels.
 */
export function extractMatrixHeaders(path: string): { areas: string[]; methods: string[] } {
  const src = readFileSync(path, 'utf-8');
  const table = (parseMarkdown(src).children as any[]).find((n) => n.type === 'table') as Table | undefined;
  if (!table) throw new Error(`extractMatrixHeaders: no matrix table in ${path}`);
  const rows = table.children as TableRow[];
  const cellMd = (c: TableCell) => (c.children as any[]).map(inlineMd).join('').trim();
  const areas = (rows[0].children as TableCell[]).slice(1).map(cellMd); // drop empty corner
  const methods = rows.slice(1).map((r) => cellMd((r.children as TableCell[])[0]));
  return { areas, methods };
}

export interface DatasetEntryRaw {
  name: string;              // inline text of the H3 link, or the heading text when unlinked
  url: string | null;        // H3 link target; null for unlinked GEM/reference headings
  section: string;           // enclosing H2 label
  kind: 'atlas' | 'gem' | 'other';
  headingMd: string;         // full H3 heading source after '### '
  bodyMd: string;            // raw body markdown after the H3, up to the next heading
}

/** kind heuristic from the enclosing H2 section label (soft; refined per curator). */
function entryKind(section: string): 'atlas' | 'gem' | 'other' {
  if (/metabolic|genome[- ]?scale|\bgem\b/i.test(section)) return 'gem';
  if (/atlas|corpora|single[- ]?cell|perturbation/i.test(section)) return 'atlas';
  return 'other';
}

/**
 * Every curated dataset entry on a `Datasets/<page>.md` page — the featured atlases +
 * GEMs (species pages), the reference-page entries, and the benchmark datasets. Unlike
 * catalog entries the heading link is OPTIONAL: a bare `### iES1300 — *Gallus gallus*`
 * GEM heading, or `## BioMysteryBench`, yields `url: null`.
 *
 * The entry depth is per-page (`entryHeadingDepth`), not a constant: every page marks an
 * entry with `###` under an `##` section, except Benchmarks, which uses one `##` per
 * dataset and has no enclosing section (its entries therefore carry `section: ''`).
 * Hardcoding depth 3 here is what left the 17 benchmarks out of the DB entirely (#156).
 */
export function extractDatasetEntries(path: string): DatasetEntryRaw[] {
  const src = readFileSync(path, 'utf-8');
  const kids = parseMarkdown(src).children as any[];
  const page = pageFromPath(path);
  const depth = entryHeadingDepth(page);
  const out: DatasetEntryRaw[] = [];
  let section = '';
  for (let i = 0; i < kids.length; i++) {
    const n = kids[i];
    // Only an H3-entry page has enclosing H2 sections to track; on an H2-entry page the
    // H2 *is* the entry, so consuming it as a section label here would swallow every one.
    // `flat`, not `inlineMd`: isEntryHeading compares exact strings, so it must see the
    // heading's plain text. (No section in the corpus carries markdown, so this also leaves
    // the stored `section` byte-identical.)
    if (depth === 3 && n.type === 'heading' && n.depth === 2) { section = flat(n).trim(); continue; }
    if (n.type !== 'heading' || n.depth !== depth) continue;
    if (!isEntryHeading(page, flat(n).trim(), section)) continue;
    const link = (n.children as any[]).find((c) => c.type === 'link');
    let s: number | null = null, e = 0;
    // Break only at a heading at or above the entry depth — nested sub-sections (e.g. the
    // Arc Virtual Cell Atlas umbrella's `#### Tahoe-100M` / `#### scBaseCount`) belong to
    // THIS entry's body, not a separate entry (the depth filter above already excludes
    // them) and not the next one. Mirrors extractCatalogEntries' body boundary.
    for (let j = i + 1; j < kids.length; j++) {
      if (kids[j].type === 'heading' && kids[j].depth <= depth) break;
      if (s === null) s = kids[j].position.start.offset;
      e = kids[j].position.end.offset;
    }
    out.push({
      name: (link ? (link.children ?? []).map(inlineMd).join('') : inlineMd(n)).trim(),
      url: link ? link.url : null,
      section,
      kind: entryKind(section),
      headingMd: (n.children as any[]).map(inlineMd).join('').trim(),
      bodyMd: s === null ? '' : src.slice(s, e),
    });
  }
  return out;
}

export interface ReportRaw {
  name: string;               // inline text of the H3 link, or the heading text when unlinked
  url: string | null;         // H3 link target; null for an unlinked heading
  seriesSlug: string | null;  // slug of the enclosing H2 series section; null for a top-level one-off
  editionLabel: string;       // human edition label, e.g. '2026' (from the italic edition line)
  editionSort: string;        // sortable latest-key; max wins in a series (rules: parser/reports.ts seriesRecency)
  headingMd: string;          // full H3 heading source after '### '
  bodyMd: string;             // raw body markdown after the H3 (INCLUDES the italic edition line)
}

/**
 * The italic edition line every report body leads with (tucca-cellag/caail-planning#332): `*Edition <label>,
 * published <sort>.*`. It is INTRINSIC CONTENT — stored and re-emitted verbatim as part of
 * `body_md`, so a verbatim reader of llms-full.txt sees the edition too (a DB-only side
 * axis would reach reports.json but be invisible there). `<sort>` is the sortable latest-key and
 * `<label>` the human label. This regex only finds the line; `extractReports` then requires the
 * sort to pass `isEditionSort`, so a missing line or an unusable sort fails loudly at seed time
 * rather than minting a report with no usable edition. The cross-edition rules (nesting,
 * duplicates) need the whole series, so they live in `seriesRecency` and run at db:check and parse.
 */
export const EDITION_LINE_RE = /\*Edition\s+(?<label>.+?),\s+published\s+(?<sort>.+?)\.\*/;

/**
 * Every H3 field-report entry in `FieldReports.md`, in document order, with its series and
 * edition (tucca-cellag/caail-planning#332). A recurring report line is one SERIES (an `## H2` section) with many
 * EDITIONS (the `### H3`s under it); a top-level H3 with no enclosing H2 is a one-off
 * (`seriesSlug: null`). The heading link is OPTIONAL (`url: null`), matching
 * `extractDatasetEntries`. Every H3 is an entry — `emitReportsFile` passes H2 headings
 * through and re-emits each H3's `body_md` (which carries the edition line), so the extract
 * and emit notions of "an entry" cannot drift apart.
 */
export function extractReports(path: string): ReportRaw[] {
  const src = readFileSync(path, 'utf-8');
  const kids = parseMarkdown(src).children as any[];
  const out: ReportRaw[] = [];
  let seriesSlug: string | null = null;
  for (let i = 0; i < kids.length; i++) {
    const n = kids[i];
    // An H2 opens a series section; `flat` (plain text) because the slug is derived from it.
    if (n.type === 'heading' && n.depth === 2) { seriesSlug = slugify(flat(n).trim()) || null; continue; }
    if (n.type !== 'heading' || n.depth !== 3) continue;
    const link = (n.children as any[]).find((c) => c.type === 'link');
    let s: number | null = null, e = 0;
    // An entry ends at the next H2/H3; a deeper H4+ is body content (mirrors extractCatalogEntries).
    for (let j = i + 1; j < kids.length; j++) {
      if (kids[j].type === 'heading' && (kids[j] as any).depth <= 3) break;
      if (s === null) s = kids[j].position.start.offset;
      e = kids[j].position.end.offset;
    }
    const bodyMd = s === null ? '' : src.slice(s, e);
    const name = (link ? (link.children ?? []).map(inlineMd).join('') : inlineMd(n)).trim();
    const m = EDITION_LINE_RE.exec(bodyMd);
    if (!m?.groups) {
      throw new Error(
        `extractReports: the report "${name}" in ${path} has no "*Edition <label>, published <sort>.*" line. ` +
          'Every report entry must lead its body with one.',
      );
    }
    // The single-row halves of the validity rule, checked here so a bad line fails at seed time and
    // names its report. No fix instruction is printed, because this has two callers whose correct
    // fix is opposite: at db:bootstrap `path` is the source to edit, while under db:verify it may be
    // an emitted copy whose value came from a reports.ndjson row. Stating neither beats misleading one.
    const editionLabel = m.groups.label.trim();
    const editionSort = m.groups.sort.trim();
    const problems = [
      ...(editionLabel ? [] : ['missing or empty edition_label']),
      ...(isEditionSort(editionSort) ? [] : [invalidEditionSort(editionSort)]),
    ];
    if (problems.length > 0) {
      throw new Error(`extractReports: the report "${name}" in ${path}: ${problems.join(', and ')}. ` +
        'Rules: seriesRecency in site/scripts/parser/reports.ts.');
    }
    out.push({
      name,
      url: link ? link.url : null,
      seriesSlug,
      editionLabel,
      editionSort,
      headingMd: (n.children as any[]).map(inlineMd).join('').trim(),
      bodyMd,
    });
  }
  return out;
}

/** The heading of a page's list of studies whose data are shared only on request (tucca-cellag/caail-planning#750). */
export { ON_REQUEST_HEADING };
/** That list's columns, in the order db:emit writes them. */
export const ON_REQUEST_COLUMNS: readonly string[] = ['Study', 'Paper', 'Data availability statement'];

/** One study as a page's `## Data on request` table holds it. */
export interface OnRequestTableRow { study: string; doi: string; statement: string; }

const ON_REQUEST_PAPER = /^\[DOI\]\(https:\/\/doi\.org\/(\S+)\)$/;

/** The Paper cell db:emit writes for a DOI. */
export const onRequestPaperCell = (doi: string): string => `[DOI](https://doi.org/${doi})`;

/**
 * A page's `## Data on request` table, read back into rows; null when the page has no such
 * section. The section is DB-owned, so its table must be in the form db:emit writes: the
 * three ON_REQUEST_COLUMNS and exactly three cells a row, a Paper cell
 * `[DOI](https://doi.org/<doi>)`, and a non-empty statement, read as written. Anything else
 * throws naming the page, and db:emit reads an existing section through this before
 * replacing it, so a hand edit that changed the shape stops the emit instead of vanishing.
 * A well-formed row added by hand is a different case: emit overwrites it from the DB, as it
 * does an inventory row, and the CI sync guard (db:emit, then `git diff`) is what flags it.
 *
 * Cells are read as their raw source text, not re-rendered through `inlineMd`: a statement
 * is stored as written, and rendering would turn an email address or URL in it into link
 * syntax and `_x_` into `*x*`, so a bootstrap would quietly rewrite the stored words. A
 * statement the page wraps in quote marks is read with them, and `db:check` then refuses it
 * (`WRAPPED_IN_QUOTES`), since the list states each one in CAAIL's own words and quotes none.
 *
 * A second section, a second table in the section, or a DOI listed twice in the table, throws
 * too: each would pass a round trip that compared one table's rows, while the page showed a
 * list the DB, db:check and the API know nothing about.
 */
export function extractOnRequest(path: string): OnRequestTableRow[] | null {
  const src = readFileSync(path, 'utf-8');
  return readOnRequestSection(src, parseMarkdown(src), pageFromPath(path));
}

/** extractOnRequest on a page already read and parsed, so db:emit checks the tree it has. */
export function readOnRequestSection(src: string, tree: Root, page: string): OnRequestTableRow[] | null {
  const secs = sectionsAfter(tree, 2).filter((s) => isOnRequestHeading(s.heading));
  if (secs.length > 1) throw new Error(`${page}.md: ${secs.length} "## ${ON_REQUEST_HEADING}" sections; a page holds one, so merge them`);
  const sec = secs[0];
  if (!sec) return null;
  const tables = sec.nodes.filter((n: any) => n.type === 'table') as Table[];
  if (tables.length > 1) throw new Error(`${page}.md: "## ${ON_REQUEST_HEADING}" holds ${tables.length} tables; it holds one`);
  const table = tables[0];
  if (!table) throw new Error(`${page}.md: "## ${ON_REQUEST_HEADING}" has no table`);
  // A cell's source span includes its bounding pipes; the guard keeps `|` out of the text itself.
  const rawCell = (c: TableCell) =>
    src.slice(c.position!.start.offset, c.position!.end.offset).replace(/^\|/, '').replace(/\|$/, '').trim();
  const [header, ...rows] = (table.children as TableRow[]).map((r) => (r.children as TableCell[]).map(rawCell));
  if (header!.join(' | ') !== ON_REQUEST_COLUMNS.join(' | ')) {
    throw new Error(`${page}.md: columns are "${header!.join(' | ')}", expected "${ON_REQUEST_COLUMNS.join(' | ')}"`);
  }
  const seen = new Set<string>();
  return rows.map((cells, i) => {
    // The parser keeps a cell beyond the header's width, so a fourth cell is seen here.
    if (cells.length !== ON_REQUEST_COLUMNS.length) {
      throw new Error(`${page}.md: row ${i + 1} has ${cells.length} cells, expected ${ON_REQUEST_COLUMNS.length}`);
    }
    const [study, paper, statement] = cells;
    const doi = paper?.match(ON_REQUEST_PAPER)?.[1];
    if (!study || !doi || !statement) {
      throw new Error(`${page}.md: row ${i + 1} is not "| study | [DOI](https://doi.org/…) | statement |"`);
    }
    if (seen.has(doi)) throw new Error(`${page}.md: ${doi} is listed twice`);
    seen.add(doi);
    return { study, doi, statement };
  });
}

/**
 * The published pages in `Datasets/` outside `listed` for which `has` holds, sorted. The
 * directory is listed rather than the page lists, so a page no list names yet is read too: that
 * is the case the guards built on this exist to catch.
 */
function unlistedPagesWith(repoRoot: string, listed: readonly string[], has: (path: string) => boolean): string[] {
  const dir = join(repoRoot, 'Datasets');
  return existsSync(dir)
    ? readdirSync(dir).sort()
      .filter((f) => isPublishedMarkdown(f) && !listed.includes(f.replace(/\.md$/, '')) && has(join(dir, f)))
    : [];
}

/**
 * Throw if any published page in `Datasets/` outside ON_REQUEST_PAGES has a `## Data on
 * request` section. Benchmarks and the README carry none, and a new page that no page list
 * names yet is read by no gate, so bootstrap would drop its section unseen and db:emit would
 * delete it from Benchmarks. `who` names the caller in the message.
 */
export function refuseUnlistedOnRequest(repoRoot: string, who: string): void {
  for (const file of unlistedPagesWith(repoRoot, ON_REQUEST_PAGES, (p) => extractOnRequest(p) !== null)) {
    const why = file === `${BENCHMARKS_PAGE}.md` || file === 'README.md'
      ? 'and that page carries none'
      : 'and only a page in ON_REQUEST_PAGES carries one. That list is built in site/scripts/parser/datasets.ts from SPECIES_PAGES (a species page), INVENTORY_PAGES (any other page with an inventory table) and REFERENCE_PAGES (a page of curated entries only), so add the page to the one that fits first';
    throw new Error(`${who}: ${file} has a "## ${ON_REQUEST_HEADING}" section, ${why}`);
  }
}

/**
 * Why each published page in `Datasets/` outside INVENTORY_PAGES that carries a `## Complete
 * data inventory` table is refused, one message per page (tucca-cellag/caail-planning#752).
 * `db:bootstrap` seeds rows only from INVENTORY_PAGES, so such rows are counted nowhere. On a
 * page of entries (REFERENCE_PAGES or the benchmarks page), `db:emit`, which treats any page with
 * an inventory table as DB-owned (`isDbOwnedDatasetPage`), would also regenerate the table from
 * the page's DB rows, of which it has none. A page in no list is never emitted or counted, and
 * the README is no dataset page. `db:check` reports these (`checkInventoryPages`); `db:emit`
 * and `db:bootstrap` refuse them (`refuseStrayInventory`), so no emit runs over the rows, and so
 * does `pnpm parse` (`buildDatasetInventory`), so no build ships rows that nothing counts.
 */
export function strayInventoryTables(repoRoot: string): string[] {
  return unlistedPagesWith(repoRoot, INVENTORY_PAGES, (p) => extractInventory(p) !== null).map((f) => {
    const page = f.replace(/\.md$/, '');
    const head = `Datasets/${f} has a "## Complete data inventory" table, but`;
    if (f === 'README.md') return `${head} the directory's README lists no datasets: move the rows to a dataset page`;
    return REFERENCE_PAGES.includes(page) || page === BENCHMARKS_PAGE
      ? `${head} ${page} is not in INVENTORY_PAGES (site/scripts/parser/datasets.ts), so its rows are never seeded or ` +
        'counted and db:emit would regenerate the table empty: add the page to INVENTORY_PAGES, or record its datasets ' +
        'as curated entries'
      : `${head} ${page} is in no page list (site/scripts/parser/datasets.ts), so nothing seeds, counts or emits it: ` +
        'add the page to INVENTORY_PAGES';
  });
}

/** Throw before any write if a page carries an inventory table it cannot (`strayInventoryTables`). */
export function refuseStrayInventory(repoRoot: string, who: string): void {
  const stray = strayInventoryTables(repoRoot);
  if (stray.length > 0) throw new Error(`${who}: ${stray.join('; ')}`);
}

/**
 * Every Data on request row the dataset pages hold, each tagged with its page, in
 * ON_REQUEST_PAGES order then table order: the population db:bootstrap seeds and `pnpm parse`
 * checks the DB against. A section on any other published page throws rather than being
 * skipped (`refuseUnlistedOnRequest`).
 */
export function readPagesOnRequest(repoRoot: string): (OnRequestTableRow & { page: string })[] {
  refuseUnlistedOnRequest(repoRoot, 'readPagesOnRequest');
  return ON_REQUEST_PAGES.flatMap((page) => {
    const path = join(repoRoot, 'Datasets', `${page}.md`);
    return (existsSync(path) ? extractOnRequest(path) ?? [] : []).map((r) => ({ ...r, page }));
  });
}

export interface Inventory { header: string[]; rows: string[][]; }

/** A page's `## Complete data inventory` GFM table as markdown cell rows. */
export function extractInventory(path: string): Inventory | null {
  const src = readFileSync(path, 'utf-8');
  const root = parseMarkdown(src);
  const sec = sectionsAfter(root, 2).find((s) => s.heading.trim() === 'Complete data inventory');
  const table = sec?.nodes.find((n: any) => n.type === 'table') as Table | undefined;
  if (!table) return null;
  const cellMd = (c: TableCell) => (c.children as any[]).map(inlineMd).join('').trim();
  const all = (table.children as TableRow[]).map((r) => (r.children as TableCell[]).map(cellMd));
  return { header: all[0], rows: all.slice(1) };
}
