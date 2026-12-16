/**
 * seed.ts — canonical Markdown -> SQLite, reusing the real parser as the ETL.
 *
 * Seeds content only (raw citation md, cell membership, entry body md, inventory
 * cells); everything derived (APA fields, summaries, slugs) is recomputed by the
 * parser at parse time. Frozen namespaced ids are assigned once here and stored.
 *
 * Topic seeding is the ETL's deterministic auto-tag pass: a small set of recurring
 * cross-cutting subjects (the "Media / Bioprocess / Sensory recur" observation in
 * #78) plus a per-group topic for full catalog coverage. Manual per-item curation
 * and vocabulary reconciliation are a later pass — this is the seed, not the finish.
 */

import { join } from 'node:path';
import { existsSync, readFileSync } from 'node:fs';
import type { PapersData } from '../parser/types.js';
import { INVENTORY_PAGES, REFERENCE_PAGES, BENCHMARKS_PAGE } from '../parser/datasets.js';
import { REPO_ROOT, SITE_ROOT, assignId, frozenSlug, type Db } from './lib.js';
import {
  extractCatalogEntries, extractInventory, extractMatrixHeaders, extractPaperBlockquotes,
  extractDatasetEntries, extractReports, readPagesOnRequest, refuseStrayInventory, type CatalogRaw, type ReportRaw,
} from './extract.js';

// --- papers ----------------------------------------------------------------

export function seedPapers(db: Db, model: PapersData, papersPath: string): void {
  const insItem = db.prepare('INSERT OR IGNORE INTO items(id,type,slug) VALUES(?,?,?)');
  const insPaper = db.prepare(
    'INSERT INTO papers(item_id,ref_id,section,raw,blockquotes_md,ordinal) VALUES(?,?,?,?,?,?)',
  );
  const insArea = db.prepare('INSERT INTO areas(key,label,header_md,ordinal) VALUES(?,?,?,?)');
  const insMethod = db.prepare('INSERT INTO methods(label,header_md,ordinal) VALUES(?,?,?)');
  const insCell = db.prepare(
    'INSERT INTO matrix_cells(method,area_key,ref_id,label,ordinal) VALUES(?,?,?,?,?)',
  );

  const headers = extractMatrixHeaders(papersPath);
  if (headers.areas.length !== model.areas.length || headers.methods.length !== model.methods.length) {
    throw new Error('seedPapers: matrix header/model axis count mismatch');
  }
  model.areas.forEach((a, i) => insArea.run(a.key, a.label, headers.areas[i], i));
  model.methods.forEach((m, i) => insMethod.run(m, headers.methods[i], i));
  // Verbatim trailing blockquote run per reference (Code/Data/Models/any label), so the
  // emit reproduces them attached to their own citation — not just the typed two.
  const bqByRef = extractPaperBlockquotes(papersPath);
  model.references.forEach((r, i) => {
    const id = `paper:${r.id}`;
    insItem.run(id, 'paper', String(r.id));
    insPaper.run(id, r.id, r.section, r.raw, bqByRef.get(r.id) ?? null, i);
  });

  let ord = 0;
  for (const cell of model.cells) {
    const seenRefs = new Set<number>();
    cell.refIds.forEach((refId, k) => {
      // matrix_cells PK is (method, area_key, ref_id); a ref cited twice in one cell would
      // hit a UNIQUE constraint mid-insert. Fail with a clear, actionable message instead.
      if (seenRefs.has(refId)) {
        throw new Error(
          `seedPapers: reference #${refId} is cited twice in the ${cell.method} × ${cell.area} ` +
            `matrix cell — remove the duplicate citation in Papers.md.`,
        );
      }
      seenRefs.add(refId);
      insCell.run(cell.method, cell.area, refId, cell.labels[k], ord++);
    });
  }
}

// --- catalog (software + databases) ----------------------------------------

/**
 * Seed the catalog entries of one type. `reserved` holds the id map's v1 ids (`reservedV1Ids`),
 * which no id may take: the seed skips the same reserved ids db:add's minter skips. That is what
 * the reservation promises. A bootstrap does not yet reproduce every id db:add mints in every
 * file order: with `sw:foo` reserved and `sw:foo-2` held by an entry named "Foo 2", db:add gives
 * a new "Foo" `sw:foo-3`, but if "Foo" is written above "Foo 2" the seed, minting in file order,
 * gives it `sw:foo-2` and its neighbour `sw:foo-2-2`. It has no default, so each caller says
 * which map it means: db:bootstrap passes the one it read, and a test passes an empty set or its
 * own fixture's map. A default would read this checkout's map whatever the caller seeds.
 */
export function seedCatalog(
  db: Db, entries: CatalogRaw[], type: 'software' | 'database', reserved: ReadonlySet<string>,
): void {
  const insItem = db.prepare('INSERT OR IGNORE INTO items(id,type,slug) VALUES(?,?,?)');
  const insCat = db.prepare(
    'INSERT INTO catalog(item_id,name,url,grp,heading_md,body_md,ordinal) VALUES(?,?,?,?,?,?,?)',
  );
  const prefix = type === 'software' ? 'sw' : 'db';
  const seen = new Set<string>(reserved);
  entries.forEach((e, i) => {
    const id = assignId(seen, frozenSlug(e.name, prefix));
    insItem.run(id, type, id.slice(prefix.length + 1));
    insCat.run(id, e.name, e.url, e.group, e.headingMd, e.bodyMd, i);
  });
}

// --- field reports ---------------------------------------------------------

/**
 * Seed the `FieldReports.md` H3 entries as first-class `report:` records (tucca-cellag/caail-planning#331).
 * Modeled on `seedCatalog`: assign a collision-free frozen `report:` slug once, register
 * the item, store the verbatim `heading_md` + `body_md` in document order. The `report:`
 * namespace is exclusive to reports, so a local `seen` set is enough (no cross-table
 * sharing as the `ds:` namespace needs). The skeleton stores content only — no topic tag,
 * no series/license/doi, matching the T1 scope. Returns the entry count. `reserved` is the
 * id map's v1 ids, which no id may take, and has no default, both as in `seedCatalog`.
 */
export function seedReports(db: Db, entries: ReportRaw[], reserved: ReadonlySet<string>): number {
  const insItem = db.prepare('INSERT OR IGNORE INTO items(id,type,slug) VALUES(?,?,?)');
  const insReport = db.prepare(
    'INSERT INTO reports(item_id,title,url,series_slug,edition_label,edition_sort,heading_md,body_md,ordinal) VALUES(?,?,?,?,?,?,?,?,?)',
  );
  const seen = new Set<string>(reserved);
  entries.forEach((e, i) => {
    const id = assignId(seen, frozenSlug(e.name, 'report'));
    insItem.run(id, 'report', id.slice('report:'.length));
    insReport.run(id, e.name, e.url, e.seriesSlug, e.editionLabel, e.editionSort, e.headingMd, e.bodyMd, i);
  });
  return entries.length;
}

// --- dataset inventory rows ------------------------------------------------

const ACCESSION = /GSE\d+|PRJ[A-Z]+\d+|PXD\d+|CRA\d+|E-MTAB-\d+|SRP\d+|GSM\d+/;

/** Seed one page's `## Complete data inventory` rows as first-class ds: records. */
export function seedDatasetPage(db: Db, page: string, seen: Set<string>): number {
  const path = join(REPO_ROOT, 'Datasets', `${page}.md`);
  if (!existsSync(path)) return 0;
  const inv = extractInventory(path);
  if (!inv) return 0;
  const insItem = db.prepare('INSERT OR IGNORE INTO items(id,type,slug) VALUES(?,?,?)');
  const insRow = db.prepare(
    'INSERT INTO dataset_rows(item_id,page,cells_json,ordinal) VALUES(?,?,?,?)',
  );
  inv.rows.forEach((cells, i) => {
    const joined = cells.join(' ');
    const acc = joined.match(ACCESSION)?.[0];
    const seed = acc ?? cells[0].replace(/[[\]`*]/g, '').split(/\s+/).slice(0, 3).join('-');
    const id = assignId(seen, frozenSlug(seed, 'ds'));
    insItem.run(id, 'dataset', id.slice(3));
    insRow.run(id, page, JSON.stringify(cells), i);
  });
  return inv.rows.length;
}

/** Dataset pages that may carry curated `### …` entries (species + reference + benchmarks). */
const ENTRY_PAGES: readonly string[] = [...INVENTORY_PAGES, ...REFERENCE_PAGES, BENCHMARKS_PAGE];

/**
 * Seed the curated `### …` dataset entries (featured atlases, GEMs, reference
 * entries) as first-class ds: records. Shares the `seen` id set with the inventory
 * rows so an entry and an inventory row can never collide in the ds: namespace.
 * Returns the entry count.
 */
export function seedDatasetEntries(db: Db, seen: Set<string>): number {
  const insItem = db.prepare('INSERT OR IGNORE INTO items(id,type,slug) VALUES(?,?,?)');
  const insEntry = db.prepare(
    'INSERT INTO dataset_entries(item_id,name,url,page,section,kind,heading_md,body_md,ordinal) VALUES(?,?,?,?,?,?,?,?,?)',
  );
  let ordinal = 0;
  for (const page of ENTRY_PAGES) {
    const path = join(REPO_ROOT, 'Datasets', `${page}.md`);
    if (!existsSync(path)) continue;
    for (const e of extractDatasetEntries(path)) {
      const id = assignId(seen, frozenSlug(e.name, 'ds'));
      insItem.run(id, 'dataset', id.slice(3));
      insEntry.run(id, e.name, e.url, page, e.section, e.kind, e.headingMd, e.bodyMd, ordinal++);
    }
  }
  return ordinal;
}

/**
 * Seed every DB-owned dataset record: inventory rows first (frozen-id stable), then
 * the curated `### …` entries, sharing one `seen` set so the ds: namespace stays
 * collision-free across both tables. The set starts as `reserved`, the id map's v1 ids, which
 * no id may take, and which has no default, both as in `seedCatalog`.
 */
export function seedDatasets(db: Db, reserved: ReadonlySet<string>): { rows: Record<string, number>; entries: number } {
  // An inventory table on a page outside INVENTORY_PAGES would be seeded by nothing.
  refuseStrayInventory(REPO_ROOT, 'db:bootstrap');
  const seen = new Set<string>(reserved);
  const rows: Record<string, number> = {};
  for (const page of INVENTORY_PAGES) {
    const n = seedDatasetPage(db, page, seen);
    if (n) rows[page] = n;
  }
  const entries = seedDatasetEntries(db, seen);
  return { rows, entries };
}

/**
 * The Data on request ordinal for each of `pages` in order: its place in its own page's list,
 * counting from 0. db:bootstrap assigns these and db:check holds the stored ones to them, so
 * the rule is written once.
 */
export function pageOrdinals(pages: readonly string[]): number[] {
  const next = new Map<string, number>();
  return pages.map((page) => {
    const n = next.get(page) ?? 0;
    next.set(page, n + 1);
    return n;
  });
}

/**
 * Seed the studies whose data are shared only on request (tucca-cellag/caail-planning#750) from
 * each page's `## Data on request` table. They are not items, so they take no ds: id and
 * share nothing with the `seen` set. Returns the row count.
 *
 * The table is keyed by DOI, so a study goes on one page. One listed on two throws naming
 * both, rather than dying on the table's UNIQUE constraint. Each page's rows are numbered
 * from 0 in table order (`pageOrdinals`), so a row added to one page renumbers no other.
 */
export function seedOnRequest(db: Db, repoRoot: string = REPO_ROOT): number {
  const ins = db.prepare('INSERT INTO datasets_on_request(doi,page,study,statement,ordinal) VALUES(?,?,?,?,?)');
  const pageOf = new Map<string, string>();
  const rows = readPagesOnRequest(repoRoot);
  const ordinals = pageOrdinals(rows.map((r) => r.page));
  rows.forEach((r, i) => {
    const first = pageOf.get(r.doi);
    if (first) throw new Error(`seedOnRequest: ${r.doi} is listed on ${first} and ${r.page}; a study goes on one page`);
    pageOf.set(r.doi, r.page);
    ins.run(r.doi, r.page, r.study, r.statement, ordinals[i]);
  });
  return pageOf.size;
}

// --- topics (deterministic two-tier auto-tag seed) -------------------------

interface Theme { slug: string; label: string; area?: string; kw: RegExp; }
interface FineTag { slug: string; label: string; theme: string; kw: RegExp; sections?: RegExp; }

/** The fixed 7-theme backbone (curator-designed). `area` links to a matrix column. */
export const THEMES: Theme[] = [
  { slug: 'media-growth-factors', label: 'Media & Growth Factors', area: 'Media Optimization', kw: /media|serum|growth[- ]?factor|formulation|cytokine/i },
  { slug: 'cell-lines-engineering', label: 'Cell Lines & Engineering', area: 'Cellular Engineering', kw: /cell[- ]?line|engineering|crispr|perturbation|differentiation|stem|senescen|immortal|atlas|single[- ]?cell|muscle|adipo/i },
  { slug: 'bioprocess-scale-up', label: 'Bioprocess & Manufacturing', area: 'Bioprocess & Scale-Up', kw: /bioprocess|bioreactor|scal(e|ing)|fermentation|perfusion|process/i },
  { slug: 'scaffolding-biomaterials', label: 'Scaffolding & Biomaterials', area: 'Scaffolding', kw: /scaffold|biomaterial|bioprint|3d[- ]?print|hydrogel|texture/i },
  { slug: 'sensory-flavor', label: 'Sensory & Flavor', area: 'Sensory Prediction', kw: /sensor|flavou?r|taste|aroma|mass[- ]?spec|chemometr|spectr|metabolomic/i },
  { slug: 'metabolism-modeling', label: 'Metabolism & Modeling', area: 'Metabolic Modeling', kw: /metabol|flux|genome[- ]?scale|pathway|\bgem\b|sbml|strain/i },
  { slug: 'food-safety', label: 'Food Safety', area: 'Food Safety Prediction', kw: /allergen|allergenic|immunogenic|food safety/i },
  { slug: 'ai-methods-tooling', label: 'AI Methods & Tooling', area: 'AI Tooling / Methodology', kw: /agent|foundation[- ]?model|\bllm\b|benchmark|framework|ontolog|database|repositor|\btool/i },
];

/** Earned fine tags (initial seed; slugs are DISJOINT from every theme slug). */
export const FINE_TAGS: FineTag[] = [
  { slug: 'serum-free-media', label: 'Serum-free media', theme: 'media-growth-factors', kw: /serum[- ]?free|serum/i },
  { slug: 'media-optimization', label: 'Media optimization', theme: 'media-growth-factors', kw: /media optim|formulation|design of experiment|\bdoe\b/i },
  { slug: 'growth-factors', label: 'Growth factors', theme: 'media-growth-factors', kw: /growth[- ]?factor|cytokine|recombinant protein/i },
  { slug: 'cell-line-engineering', label: 'Cell-line engineering', theme: 'cell-lines-engineering', kw: /cell[- ]?line|crispr|perturbation|gene[- ]?edit/i },
  // `cell atlas`, not a bare `atlas`: the bare word tagged bulk resources named or grouped as atlases.
  { slug: 'single-cell-atlases', label: 'Single-cell atlases', theme: 'cell-lines-engineering', kw: /single[- ]?cell|single[- ]?nucle(?:us|i)\b|\bsc-?(?:rna|atac)|\bsn-?(?:rna|atac)-?seq|\bscmultiome|smart-?seq|perturb-seq|\bcell[- ]?atlas|cite-seq|drop-seq|sci-rna/i },
  { slug: 'bioreactor-scale-up', label: 'Bioreactor & scale-up', theme: 'bioprocess-scale-up', kw: /bioreactor|scal(e|ing)|\bcfd\b|perfusion|fermentation/i },
  { slug: 'scaffolds-biomaterials', label: 'Scaffolds & biomaterials', theme: 'scaffolding-biomaterials', kw: /scaffold|biomaterial|bioprint|hydrogel/i },
  { slug: 'flavor-sensory', label: 'Flavor & sensory prediction', theme: 'sensory-flavor', kw: /flavou?r|taste|aroma|sensory/i, sections: /Sensory & Flavor Reference Work/ },
  { slug: 'mass-spectrometry', label: 'Mass spectrometry & metabolomics', theme: 'sensory-flavor', kw: /mass[- ]?spec|chemometr|metabolomic|spectr/i },
  { slug: 'metabolic-modeling', label: 'Metabolic modeling', theme: 'metabolism-modeling', kw: /metabol|flux|genome[- ]?scale|\bgem\b|sbml|strain[- ]?design/i, sections: /Metabolic Reference Work/ },
  { slug: 'ai-agents', label: 'AI agents & foundation models', theme: 'ai-methods-tooling', kw: /agent|foundation[- ]?model|\bllm\b/i },
  { slug: 'benchmarks-evaluation', label: 'Benchmarks & evaluation', theme: 'ai-methods-tooling', kw: /benchmark|evaluation/i },
  { slug: 'allergenicity', label: 'Allergenicity', theme: 'food-safety', kw: /allergen|allergenic|\bige\b|epitope/i },
  { slug: 'techno-economic-lca', label: 'Techno-Economic & LCA', theme: 'bioprocess-scale-up', kw: /techno[- ]?economic|life[- ]?cycle|\blca\b/i },
];

export const THEME_SLUGS = THEMES.map((t) => t.slug).sort();

/**
 * Tag curated dataset entries from their own text (name + section + body) with the matching
 * themes and fine tags. This is a keyword SEED, not an oracle — it matches substrings, so it
 * mislabels text that merely contains a keyword ("Scale AI" → bioprocess, "software
 * engineering" → cell lines). Curator corrections live in the committed `item_topics` NDJSON
 * and win over this on re-import, via bootstrap's `preserveCuratedItemTopics`.
 * Insert is `OR IGNORE`, so re-running is idempotent. Returns the number of entries tagged.
 */
export function tagDatasetEntries(db: Db): number {
  const tag = db.prepare('INSERT OR IGNORE INTO item_topics(item_id,topic_id) VALUES(?,?)');
  const rows = db
    .prepare('SELECT item_id, name, section, body_md FROM dataset_entries')
    .all() as { item_id: string; name: string; section: string; body_md: string }[];

  for (const d of rows) {
    const text = `${d.name} ${d.section} ${d.body_md}`;
    for (const t of THEMES) if (t.kw.test(text)) tag.run(d.item_id, `topic:${t.slug}`);
    for (const f of FINE_TAGS) if (f.kw.test(text)) tag.run(d.item_id, `topic:${f.slug}`);
  }
  return rows.length;
}

export function seedTopics(db: Db): { topics: number; tags: number } {
  // Guard the shared slug namespace at seed time (schema UNIQUE would otherwise throw).
  const themeSet = new Set(THEMES.map((t) => t.slug));
  for (const f of FINE_TAGS) if (themeSet.has(f.slug)) throw new Error(`seedTopics: fine-tag slug '${f.slug}' collides with a theme slug`);

  const insItem = db.prepare('INSERT OR IGNORE INTO items(id,type,slug) VALUES(?,?,?)');
  const insTopic = db.prepare('INSERT INTO topics(item_id,slug,label,tier,theme_slug,area_key) VALUES(?,?,?,?,?,?)');
  const insAlias = db.prepare('INSERT OR IGNORE INTO aliases(alias,topic_id) VALUES(?,?)');
  const tag = db.prepare('INSERT OR IGNORE INTO item_topics(item_id,topic_id) VALUES(?,?)');
  const areaKey = (label: string) =>
    (db.prepare('SELECT key FROM areas WHERE label=?').get(label) as { key: string } | undefined)?.key ?? null;
  const topicId = (slug: string) => `topic:${slug}`;

  // 1. Themes, then fine tags.
  for (const t of THEMES) {
    insItem.run(topicId(t.slug), 'topic', t.slug);
    insTopic.run(topicId(t.slug), t.slug, t.label, 'theme', null, t.area ? areaKey(t.area) : null);
  }
  for (const f of FINE_TAGS) {
    insItem.run(topicId(f.slug), 'topic', f.slug);
    insTopic.run(topicId(f.slug), f.slug, f.label, 'tag', f.theme, null);
  }

  // 2. Aliases: every catalog group string -> a theme (kw match, fallback ai-methods-tooling).
  const groupTheme = (grp: string) => (THEMES.find((t) => t.kw.test(grp)) ?? THEMES.find((t) => t.slug === 'ai-methods-tooling')!).slug;
  for (const { grp } of db.prepare('SELECT DISTINCT grp FROM catalog').all() as { grp: string }[]) {
    insAlias.run(grp, topicId(groupTheme(grp)));
  }

  // 3. Papers: matrix area -> its theme; Reference-Work section + raw citation -> fine tags.
  const areaToTheme = new Map<string, string>();
  for (const t of THEMES) if (t.area) { const k = areaKey(t.area); if (k) areaToTheme.set(k, topicId(t.slug)); }
  for (const c of db.prepare('SELECT DISTINCT area_key, ref_id FROM matrix_cells').all() as any[]) {
    const tid = areaToTheme.get(c.area_key);
    if (tid) tag.run(`paper:${c.ref_id}`, tid);
  }
  for (const p of db.prepare('SELECT item_id, section, raw FROM papers').all() as any[]) {
    for (const f of FINE_TAGS) if (f.sections?.test(p.section) || f.kw.test(p.raw)) tag.run(p.item_id, topicId(f.slug));
  }

  // 4. Catalog: group -> theme (via alias); group+name -> fine tags.
  for (const c of db.prepare('SELECT item_id, grp, name FROM catalog').all() as any[]) {
    tag.run(c.item_id, topicId(groupTheme(c.grp)));
    const text = `${c.grp} ${c.name}`;
    for (const f of FINE_TAGS) if (f.kw.test(text)) tag.run(c.item_id, topicId(f.slug));
  }

  // 5. Dataset inventory rows: cell text -> theme + fine tags.
  for (const d of db.prepare('SELECT item_id, cells_json FROM dataset_rows').all() as any[]) {
    const text = (JSON.parse(d.cells_json) as string[]).join(' ');
    for (const t of THEMES) if (t.kw.test(text)) tag.run(d.item_id, topicId(t.slug));
    for (const f of FINE_TAGS) if (f.kw.test(text)) tag.run(d.item_id, topicId(f.slug));
  }

  // 6. Curated dataset entries: name + section + body -> theme + fine tags.
  tagDatasetEntries(db);

  const topics = (db.prepare('SELECT COUNT(*) c FROM topics').get() as any).c;
  const tags = (db.prepare('SELECT COUNT(*) c FROM item_topics').get() as any).c;
  return { topics, tags };
}

// --- licenses (folded from two committed inputs; the DB is the site's source) --

/** GitHub `owner/repo` (lowercased) from a URL, else null (for the auto cache key). */
export function repoFromUrl(url: string): string | null {
  const m = /github\.com\/([^/#?]+)\/([^/#?]+)/i.exec(url);
  if (!m) return null;
  return `${m[1]}/${m[2].replace(/\.git$/, '')}`.toLowerCase();
}

interface LicenseCache { repos: Record<string, { spdx?: string | null }>; }
interface ManualLicenses { catalog: Record<string, string>; datasets: Record<string, string>; }

/**
 * A committed side file's JSON object, or `fallback` when the file is absent. Every side file is one
 * object, so a file that is not JSON, or is JSON but not an object (`null`, a list), fails naming
 * itself: `db:reseed-axes` and `db:bootstrap` read several, and a bare SyntaxError or TypeError names
 * none.
 */
const readJson = <T>(path: string, fallback: T): T => {
  if (!existsSync(path)) return fallback;
  let parsed: unknown;
  try {
    parsed = JSON.parse(readFileSync(path, 'utf-8'));
  } catch (err) {
    throw new Error(`${path} is not JSON: ${(err as Error).message}`);
  }
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
    throw new Error(`${path} is not a JSON object`);
  }
  return parsed as T;
};

/**
 * Seed license + license_source onto catalog + dataset_entries from two committed,
 * offline inputs (bootstrap stays network-free and reproducible):
 *   - `scripts/parser/license-cache.json` — GitHub SPDX by repo slug (auto), refreshed
 *     by `db:fetch-licenses`;
 *   - `scripts/db/licenses-manual.json` — curator overrides (catalog by url, datasets by
 *     ds: id, all `manual`).
 * Precedence: a manual value wins over the auto cache. The resolved value lands in the
 * DB/NDJSON and is folded into the site JSON like topics; the coarse tier is derived at
 * parse (not stored). Returns per-source counts.
 */
export function seedLicenses(db: Db): { auto: number; manual: number } {
  const cache = readJson<LicenseCache>(join(SITE_ROOT, 'scripts', 'parser', 'license-cache.json'), { repos: {} });
  const manual = readJson<ManualLicenses>(join(SITE_ROOT, 'scripts', 'db', 'licenses-manual.json'), { catalog: {}, datasets: {} });
  // Tolerate a partial/`{}` file (a curator emptying the overrides): missing keys -> {}.
  const manCatalog = manual.catalog ?? {};
  const manDatasets = manual.datasets ?? {};
  const setCat = db.prepare('UPDATE catalog SET license=?, license_source=? WHERE item_id=?');
  const setDs = db.prepare('UPDATE dataset_entries SET license=?, license_source=? WHERE item_id=?');
  let auto = 0, manualN = 0;

  for (const c of db.prepare('SELECT item_id, url FROM catalog').all() as { item_id: string; url: string }[]) {
    const man = manCatalog[c.url];
    const repo = repoFromUrl(c.url);
    const aut = repo ? cache.repos[repo]?.spdx ?? null : null;
    if (man) { setCat.run(man, 'manual', c.item_id); manualN++; }
    else if (aut) { setCat.run(aut, 'auto', c.item_id); auto++; }
  }
  for (const [id, val] of Object.entries(manDatasets)) {
    const res = setDs.run(val, 'manual', id);
    if (res.changes) manualN++;
  }
  return { auto, manual: manualN };
}

interface ManualDois { catalog: Record<string, string>; datasets: Record<string, string>; }

/** Normalize a DOI to a bare lowercase key (strip scheme/host + `doi:`); '' -> null. */
export function bareDoi(doi: string): string | null {
  const d = doi.trim().toLowerCase()
    .replace(/^https?:\/\/(dx\.)?doi\.org\//, '')
    .replace(/^doi:/, '');
  return d || null;
}

/**
 * Seed doi + doi_source onto catalog + dataset_entries from the committed, offline
 * `scripts/db/dois-manual.json` (curator-supplied associated-publication DOIs; catalog
 * by url, datasets by ds: id; all `manual`). Mirrors seedLicenses — DOI is DB-only and
 * folds into the site JSON at parse, where the OpenAlex citation count is joined onto it.
 * Unlike licenses there is no auto cache yet (no reliable url->DOI resolver), so every
 * value is `manual`. DOIs are stored bare + lowercase (same key space as the citation
 * cache). Returns the number seeded.
 */
export function seedDois(db: Db): { manual: number } {
  const manual = readJson<ManualDois>(join(SITE_ROOT, 'scripts', 'db', 'dois-manual.json'), { catalog: {}, datasets: {} });
  // Tolerate a partial/`{}` file (a curator emptying the overrides): missing keys -> {}.
  const manCatalog = manual.catalog ?? {};
  const manDatasets = manual.datasets ?? {};
  const setCat = db.prepare('UPDATE catalog SET doi=?, doi_source=? WHERE url=?');
  const setDs = db.prepare('UPDATE dataset_entries SET doi=?, doi_source=? WHERE item_id=?');
  let manualN = 0;

  for (const [url, raw] of Object.entries(manCatalog)) {
    const doi = bareDoi(raw);
    if (!doi) continue;
    const res = setCat.run(doi, 'manual', url);
    if (res.changes) manualN++;
  }
  for (const [id, raw] of Object.entries(manDatasets)) {
    const doi = bareDoi(raw);
    if (!doi) continue;
    const res = setDs.run(doi, 'manual', id);
    if (res.changes) manualN++;
  }
  return { manual: manualN };
}

interface ManualRelatedDois { catalog: Record<string, string[]>; datasets: Record<string, string[]>; }

/**
 * Seed `related_dois` onto catalog + dataset_entries from the committed
 * `scripts/db/dois-related.json` — the SIBLING VERSION DOIs of a multi-release resource
 * (e.g. "STRING in 2017/2021/2023") whose OpenAlex `cited_by_count` is summed into the
 * resource's "cited by N" badge (#102). Catalog by url, datasets by `ds:` id. Each value
 * is a JSON array of bare lowercase DOIs; the primary `doi` is NOT repeated here (parse
 * unions the two). Stored as a JSON string in `related_dois`; empty/absent -> left NULL.
 * DB-only, like the DOI axis. Folded by `db:reseed-axes`; validated by `db:check`.
 */
export function seedRelatedDois(db: Db): { rows: number } {
  const manual = readJson<ManualRelatedDois>(join(SITE_ROOT, 'scripts', 'db', 'dois-related.json'), { catalog: {}, datasets: {} });
  const manCatalog = manual.catalog ?? {};
  const manDatasets = manual.datasets ?? {};
  const setCat = db.prepare('UPDATE catalog SET related_dois=? WHERE url=?');
  const setDs = db.prepare('UPDATE dataset_entries SET related_dois=? WHERE item_id=?');
  const norm = (list: string[]): string | null => {
    const bare = [...new Set((list ?? []).map(bareDoi).filter((d): d is string => !!d))];
    return bare.length ? JSON.stringify(bare) : null;
  };
  let rows = 0;
  for (const [url, list] of Object.entries(manCatalog)) {
    const json = norm(list);
    if (json && setCat.run(json, url).changes) rows++;
  }
  for (const [id, list] of Object.entries(manDatasets)) {
    const json = norm(list);
    if (json && setDs.run(json, id).changes) rows++;
  }
  return { rows };
}

interface ManualAccessions { datasets: Record<string, string[]> }

/** The committed file a curated dataset entry's own repository accessions are read from. */
export const DATASET_ACCESSIONS_PATH = join(SITE_ROOT, 'scripts', 'db', 'dataset-accessions.json');

/**
 * Seed `accessions` onto dataset_entries from the committed `scripts/db/dataset-accessions.json`:
 * the entry's OWN repository deposits, by `ds:` id, primary first (tucca-cellag/caail-planning#752).
 * An inventory row names its deposit in its Data cell, but a curated entry has no such cell, so
 * without this an entry whose data sit at ENA or GEO cannot be matched by accession. Reused
 * third-party data is not listed, as for a row. Values are stored as written (trimmed), so a
 * malformed one reaches `db:check`, which names it, rather than being quietly repaired here.
 * Stored as a JSON string; an empty or absent list leaves NULL. DB-only, like the DOI axis.
 * Folded by `db:reseed-axes` and `db:bootstrap`; validated by `checkAccessions`.
 */
export function seedAccessions(db: Db, path: string = DATASET_ACCESSIONS_PATH): { rows: number } {
  return seedEntryList(db, path, 'accessions');
}

/** The committed file a curated dataset entry's own deposit links are read from. */
export const DATASET_DATA_LINKS_PATH = join(SITE_ROOT, 'scripts', 'db', 'dataset-data-links.json');

/**
 * Seed `data_links` onto dataset_entries from the committed `scripts/db/dataset-data-links.json`:
 * the http(s) links of the entry's OWN deposits, by `ds:` id, primary first, a deposit DOI written
 * as its `https://doi.org/` link (tucca-cellag/caail-planning#752). The companion of
 * `seedAccessions` for a deposit no accession names, such as a Zenodo record or a code repository
 * holding the data: an inventory row serves such a deposit from its Data cell, and without this an
 * entry could name it only in prose. Same contract as the accessions: stored as written (trimmed),
 * an empty or absent list leaves NULL, folded by `db:reseed-axes` and `db:bootstrap`, validated by
 * `checkDataLinks`.
 */
export function seedDataLinks(db: Db, path: string = DATASET_DATA_LINKS_PATH): { rows: number } {
  return seedEntryList(db, path, 'data_links');
}

/** Fold one `{ "datasets": { "ds:…": [...] } }` file into a JSON-array column of dataset_entries. */
function seedEntryList(db: Db, path: string, column: 'accessions' | 'data_links'): { rows: number } {
  const manual = readJson<ManualAccessions>(path, { datasets: {} });
  const set = db.prepare(`UPDATE dataset_entries SET ${column}=? WHERE item_id=?`);
  let rows = 0;
  for (const [id, list] of Object.entries(manual.datasets ?? {})) {
    const trimmed = (Array.isArray(list) ? list : []).map((a) => String(a).trim());
    if (trimmed.length && set.run(JSON.stringify(trimmed), id).changes) rows++;
  }
  return { rows };
}

/** The committed file each dataset's species are read from. */
export const DATASET_SPECIES_PATH = join(SITE_ROOT, 'scripts', 'db', 'dataset-species.json');

/**
 * Seed `species` onto dataset_rows and dataset_entries from the committed `scripts/db/dataset-species.json`:
 * the species values a dataset concerns, as keys of the species vocabulary (`parser/species.ts`), by `ds:` id,
 * a group before the species within it (tucca-cellag/caail-planning#907). Stored as a JSON string; a key listing
 * none is left NULL, which `checkSpecies` refuses for a row. DB-only, like the other side axes, so no Markdown
 * round trip carries it: folded by `db:reseed-axes` and `db:bootstrap`, validated by `checkSpecies`.
 */
export function seedSpecies(db: Db, path: string = DATASET_SPECIES_PATH): { rows: number } {
  const manual = readJson<{ datasets: Record<string, string[]> }>(path, { datasets: {} });
  let rows = 0;
  for (const table of ['dataset_rows', 'dataset_entries']) {
    const set = db.prepare(`UPDATE ${table} SET species=? WHERE item_id=?`);
    for (const [id, list] of Object.entries(manual.datasets ?? {})) {
      if (Array.isArray(list) && list.length > 0 && set.run(JSON.stringify(list), id).changes) rows++;
    }
  }
  return { rows };
}

interface ManualSubseries { datasets: Record<string, string[]> }

/**
 * Seed `subseries` onto dataset_rows from the committed `scripts/db/subseries.json` —
 * the MEMBER ACCESSIONS of a repository SuperSeries whose inventory row names only the
 * parent (tucca-cellag/caail-planning#226).
 *
 * The defect this closes: a GEO SuperSeries accession resolves to no analysable data, so
 * indexing only the parent hides every member from anyone querying the endpoint. Four
 * parents in the corpus hid fifteen subseries and 408 samples, including the bulk n=4
 * differentiation timecourse a homepage example asserted did not exist.
 *
 * Keyed by `ds:` id (dataset_rows, not dataset_entries — accessions live on the inventory
 * rows). Values are bare uppercase accessions, deduped and stored as a JSON string;
 * empty/absent -> left NULL. DB-only like the license and DOI axes, so it never reaches
 * canonical Markdown. Folded by `db:reseed-axes` and `db:bootstrap`; validated by `db:check`.
 *
 * Deliberately NOT derived from the parent accession at parse time: membership is a fact
 * about the repository, not about CAAIL, and the only way to learn it is to ask GEO. A
 * checker that inferred it from our own data would have the same blind spot that produced
 * the defect.
 */
export function seedSubseries(
  db: Db,
  subseriesPath: string = join(SITE_ROOT, 'scripts', 'db', 'subseries.json'),
): { rows: number } {
  const manual = readJson<ManualSubseries>(subseriesPath, { datasets: {} });
  const set = db.prepare('UPDATE dataset_rows SET subseries=? WHERE item_id=?');
  let rows = 0;
  for (const [id, list] of Object.entries(manual.datasets ?? {})) {
    const members = [...new Set((list ?? []).map((a) => a.trim().toUpperCase()).filter(Boolean))];
    // An empty list is a half-finished edit, not a statement that the row has no members —
    // that is what omitting the key means. Silently skipping it would leave the column NULL,
    // and `db:check` only inspects rows WHERE subseries IS NOT NULL, so the one shape the
    // guard explicitly rejects would be the one shape nothing could see.
    if (!members.length) {
      throw new Error(
        `seedSubseries: '${id}' in subseries.json has no members. Remove the key, or list ` +
          `the member accessions; an empty array records nothing and cannot be validated.`,
      );
    }
    if (set.run(JSON.stringify(members), id).changes) rows++;
  }
  return { rows };
}
