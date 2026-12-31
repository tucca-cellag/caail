/**
 * agent-api.ts (parser) — emit the corpus as static JSON under `site/public/api/`,
 * so an AI agent can query CAAIL without any server, package or hosting.
 *
 * Why static files rather than an MCP server: the corpus is ~1 MB and the site is
 * already a static host, so publishing the data the build already generates costs one
 * copy step and gives structured, enumerable access from any client that can fetch a
 * URL — browser assistants included, which cannot reach a locally installed server.
 *
 * Two things here are DERIVED rather than copied, because they answer questions the
 * site's own JSON cannot:
 *
 *   matrix.json  — EVERY method×area cell, including those with no indexed paper.
 *                  papers.json carries only the populated ones, so an agent could
 *                  never distinguish "no paper here" from "I didn't find one". Every
 *                  empty cell carries its own scope note (see SCOPE_NOTE) so absence in
 *                  the corpus cannot be read as absence in the literature.
 *
 *   topics.json  — an INVERTED index (topic → item ids across the tagged types). A
 *                  design question ("untargeted metabolomics on cultured bovine muscle")
 *                  does not arrive typed, so the useful answer spans all the types
 *                  TOPIC_CONTENT_TYPES names (topic-types.ts) at once.
 *
 * Everything else is copied verbatim from the models the build already validated, so
 * the API cannot drift from what the site itself renders.
 */

import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

import { API_VERSION, assertValid, buildOpenApiDocument, OPENAPI_FILE } from './openapi.js';
import { FROZEN_API_DIR } from './frozen-api.js';
import { readStampedSchemaVersion } from './schema-stamp.js';
import { CORPUS_DATE_COVERS, CORPUS_DATE_EXCLUDES } from './corpus-date-format.js';
import { MATRIX_SECTION } from './types.js';
import type { Catalog, CatalogEntry, DatasetInventory, DatasetInventoryRow, DoiRelation, Graph, OnRequestStudy, PapersData, SpeciesVocabulary } from './types.js';
import { ADDITION_VERBS, CONTENT_PATHS, MOMENTUM_PATHS, MOMENTUM_WINDOW_DAYS, SCOPE_TO_KIND } from './recent.js';
import { BAND_META, CITATION_BANDS } from '../../src/lib/citation-bands.ts';
import { LICENSE_TIERS } from '../../src/lib/licenses.ts';
import { TOPIC_CONTENT_TYPES, TOPIC_TYPES_PHRASE, type TopicIndexKey } from '../../src/lib/topic-types.ts';
import {
  isUnderBase,
  REPO_API_URL,
  REPO_BLOB_BASE,
  REPO_TREE_BASE,
  REPO_URL,
  RETIRED_BASES,
  SITE_BASE,
  SITE_URL,
} from '../../src/content/site-config.ts';
import { CATALOG_SOURCES } from './catalog.js';
import { ndjsonDirOf, readStampedDate } from '../db/corpus-stamp.js';
import { readIdMap, type IdMapEntry } from '../db/id-map.js';
import { buildIdMapApi, ID_MAP_API_FILE, ID_MAP_USE } from './id-map-api.js';
import { dedicatedLink } from '../dedicated-links.ts';
import { HAS_SCHEME, repoRelativePath, resolveCaailHref } from '../remark/rewrite-caail-links.ts';
import { htmlLinkAttrs, markdownLinkTargets, scanHtml, type LinkTarget } from './link-targets.js';

/** Where an agent-visible caveat is stated once and reused everywhere. */
export const SCOPE_NOTE =
  'CAAIL is a curated selection of the literature, not a complete record of the field. ' +
  'An empty cell means no INDEXED paper occupies it as of the corpus date (the corpusDate field). That is ' +
  'a limit of the index, not evidence that no such work exists.';

/**
 * Maturity, stated to the consumer rather than assumed.
 *
 * SCOPE_NOTE bounds what an EMPTY cell proves. This bounds what a POPULATED one proves,
 * and the two limits are NOT the same size. Absence is not evidence: CAAIL is a curated
 * selection, so an empty cell says almost nothing about the literature.
 * A placement is strong: it is a substantive claim about the paper's method and application
 * area, made from the methods section and checked before it lands. The re-verification
 * underway can move a paper to a neighbouring cell, or out of the matrix; it does not
 * establish trust that was missing.
 *
 * DO NOT WRITE "CURATOR-ASSIGNED" HERE, WHICH IS WHAT THIS SAID. A language-model agent
 * proposes the placement; a maintainer files it. The constant below was corrected to say so
 * because /curation/ discloses it publicly and the two are served to the same agent — and
 * this docstring, three lines above it, went on asserting the retracted version, where the
 * next person editing the constant would read it as the spec. The guard in
 * curation-page.test.ts bans the literal string in the CONSTANT and cannot see a paraphrase
 * in a comment, so this paragraph is the only thing standing here.
 *
 * Calibrate the caveat to the actual risk. Where a placement is off it is typically a
 * closely related cell — an adjacent method row, a neighbouring area — not a paper that
 * does not belong in CAAIL at all. Telling an agent to discount the classification would
 * be both wrong and self-defeating, since the classification is the thing CAAIL adds.
 *
 * This reaches agents more than humans. A person browsing treats the matrix as a reading
 * list; an agent answering "which method has been applied to X" reports the cell and
 * carries it into a citation chain where provenance is lost. The payload is the only
 * place that reaches them.
 */
export const STATUS = 'beta' as const;

/**
 * What each of the manifest's three version signals dates (tucca-cellag/caail-planning#153). The
 * corpus date is narrowed to what it is stamped from, the NDJSON and the id map, in the shared
 * words of corpus-date-format.ts: other served data changes without moving it and gets its own signal case
 * by case, as `searchTerms.sha256` does for the vocabulary. The schema version's coverage is said
 * here and only here, the OpenAPI description pointing at it: what `schemaHashOf` hashes, the
 * endpoint prose included, and the class of thing a consumer could mistake for shape that it
 * leaves out, the keys of every open map (a `z.record`), which the content names. An envelope note
 * is content, not shape, so rewording this moves no version.
 */
export const VERSION_NOTE =
  // The exclusion is a sentence of its own: the covered words end on "a current item", and a
  // trailing ", not ..." would read as more of what those ids no longer name.
  `corpusDate dates ${CORPUS_DATE_COVERS}. It does not date ${CORPUS_DATE_EXCLUDES}. ` +
  'apiVersion changes only at a redesign of the whole API. schemaVersion counts changes to the ' +
  "shape of these files, everything openapi.json's paths and components describe (with the OpenAPI " +
  'version and JSON Schema dialect they are read under), the endpoint ' +
  'descriptions included: treat any difference in it as a change of shape. openapi.json\'s ' +
  'info.version is the string apiVersion.schemaVersion, two whole numbers joined by a dot and not a ' +
  'decimal (1.10 follows 1.9), so compare schemaVersion itself. It does not count the keys of open ' +
  'maps, which the content names: an inventory row\'s `columns` (each page\'s own table headers), ' +
  '`counts.papersBySection` (the section names), the maps in taxonomy.json and topics.json keyed ' +
  'by label or slug, and the `species` block in datasets.json, keyed by species. Record schemaVersion with what you ' +
  'build against: if it differs on a later fetch, check openapi.json before trusting a field.';
export const PLACEMENT_NOTE =
  "Placements are proposed by a language-model agent reading the paper's methods section, " +
  'checked by a separate reviewer agent that must quote the passage it relies on, and ' +
  'entered by a human maintainer; placements made before that pipeline are being ' +
  "re-verified against full texts. Treat a cell as a substantive claim about the paper's " +
  'method and application area. Where a placement is off, it is typically a closely ' +
  'related cell rather than a paper that does not belong, though re-verification has taken ' +
  'some papers out of the matrix. Cite the paper itself. How this ' +
  'is done, and how far it reaches: ' +
  `${SITE_URL}curation/`;

/**
 * Make every root-relative `href` or `src` in rendered HTML absolute.
 *
 * The parser renders catalog summaries once, for the site, where a root-relative
 * `${SITE_BASE}/...` path is the right href. The same HTML is served here to agents that fetch the JSON off-site (or
 * from the raw.githubusercontent mirror, where it resolves to nothing), so a
 * root-relative URL is one they cannot follow. Every site link the rewriters emit
 * starts with the base; one that does not is a rewriter bug, and resolving it against
 * the origin would publish a real-looking 404, so it fails the build instead. Only
 * whole `href`/`src` attributes count (not `data-href`), and protocol-relative `//…`
 * is left alone. The base comes from site-config.ts, which astro.config.mjs also reads.
 *
 * At a domain root every root-relative path is inside the empty base, so the check
 * that can still fire there is the retired-base one: a path under a base the site has
 * left (`/caail/...`) is a stale link that would publish as a real-looking 404.
 */
export function absolutizeSiteHrefs(html: string, base: string = SITE_BASE, url: string = SITE_URL): string {
  return html.replace(/(?<=\s)(href|src)="(\/(?!\/)[^"]*)"/g, (_, attr: string, path: string) => {
    const refusal = siteBaseRefusal(path, base, url);
    if (refusal !== null) throw new Error(`agent-api: ${attr}="${path}" ${refusal}`);
    return `${attr}="${url}${path.slice(base.length + 1)}"`;
  });
}

/**
 * Why a root-relative site `path` cannot be served as a site URL, or null when it can: a
 * path under a base the site has left publishes as a real-looking 404, and so does one
 * outside the current base. One rule for the catalog HTML and the site pages' links.
 */
function siteBaseRefusal(path: string, base: string = SITE_BASE, url: string = SITE_URL): string | null {
  const retired = RETIRED_BASES.find((b) => b !== base && isUnderBase(path, b));
  if (retired !== undefined) return `is under the retired base ${retired}; the site now lives at ${url}.`;
  if (path !== base && !path.startsWith(`${base}/`)) return `is root-relative but outside the site base ${base}.`;
  return null;
}

/**
 * Resolve the fragment-only hrefs (`href="#x"`) in one catalog summary.
 *
 * On the site `#x` is an in-page jump; in the JSON it resolves against the file URL
 * and goes nowhere. It meant `#x` in the entry's canonical file, so it becomes the
 * on-site route when `dedicatedLink` can show the anchor exists there, and otherwise
 * that file's GitHub blob, which is where the fragment was written to resolve.
 */
export function absolutizeFragments(html: string, sourceFile: string): string {
  return html.replace(/(?<=\s)href="#([^"]+)"/g, (_, anchor: string) => `href="${fragmentUrl(sourceFile, anchor)}"`);
}

/** `#anchor` in `sourceFile`, as an absolute URL: its on-site route where one is known, else its GitHub blob. */
function fragmentUrl(sourceFile: string, anchor: string): string {
  const onSite = dedicatedLink(sourceFile, anchor);
  return onSite ? `${SITE_URL}${onSite.slice(1)}` : `${REPO_BLOB_BASE}/${sourceFile}#${anchor}`;
}

/**
 * Whether a URL is absolute in a form that does not depend on where the file is fetched
 * from: an http(s) or ftp(s) URL with a host, or a mailto. A URL into CAAIL's own site or
 * GitHub blob, which is what the rewrites produce, must also have no `.` or `..` path
 * segment (a `blob/main/../x.md` climbs out of the repo) and no empty fragment; another
 * site's URL is taken as written. It checks form, not that the target exists. The one
 * rule the catalog HTML check (`assertAbsoluteLinks`) and the dataset Markdown check share.
 */
const isAbsoluteLink = (url: string): boolean => {
  if (/^mailto:/i.test(url)) return true;
  const m = url.match(/^(?:https?|ftps?):\/\/[^/?#\s]+([^?#]*)/i);
  if (m === null) return false;
  const ours = url.startsWith(`${REPO_BLOB_BASE}/`) || url.startsWith(`${REPO_TREE_BASE}/`) || url.startsWith(SITE_URL);
  return !ours || (!/(?:^|\/)\.{1,2}(?:\/|$)/.test(m[1]!) && !url.endsWith('#'));
};

/**
 * A relative target's absolute URL, or undefined to leave it as written. A `.md`
 * target becomes the link the rendered page gives a reader (`resolveCaailHref`, the
 * site's own rewriter). A fragment resolves as in `absolutizeFragments`: to its card
 * route where `dedicatedLink` knows the anchor, otherwise to `sourceFile`'s GitHub blob,
 * where it was written to resolve, since a rendered page's ids can differ from GitHub's.
 */
function absoluteTarget(url: string, sourceFile: string): string | undefined {
  if (url === '#') return undefined;
  return url.startsWith('#')
    ? fragmentUrl(sourceFile, url.slice(1))
    : resolveCaailHref(url, sourceFile, SITE_URL.replace(/\/$/, ''));
}

/**
 * A table cell's Markdown, written in `sourceFile`, with its relative link targets made
 * absolute (tucca-cellag/caail-planning#348), and the targets still not absolute, from
 * one parse. An inventory row's cells are served as the page's own Markdown, where
 * `../Papers.md#193` is right; an agent reading the JSON off-site resolves it against
 * the API URL and gets a 404. See `absoluteTarget` for where each kind goes. Only
 * destination text changes, so the rest of the cell is served as written; the endpoint
 * refuses any target left in `notAbsolute`.
 */
export function absolutizeCellLinks(md: string, sourceFile: string): { md: string; notAbsolute: string[] } {
  const { md: out, refused } = rewriteTargets(md, markdownLinkTargets(md), (t) => absoluteTarget(t.url, sourceFile));
  return { md: out, notAbsolute: refused.map((t) => t.url) };
}

/**
 * A whole page of Markdown, written at `sourceFile`, with its relative link targets made
 * absolute, and the targets still not absolute (each with what wrote it), from one parse:
 * what `llms-full.txt` serves, where an agent fetching the one file off-site resolves a
 * page-relative link against the file's URL (tucca-cellag/caail-planning#810). Only
 * destination text changes. Where each target goes:
 *
 * - In a canonical page, where `absoluteTarget` sends it, which is where the site sends a
 *   reader; and a relative path to a repository file that is not a page (`./LICENSE`)
 *   becomes its GitHub blob, or its raw file for an image, and one to a directory written
 *   without its trailing slash (`./Datasets`) its GitHub tree.
 * - In a site page (`sitePage`, a Starlight page under `site/src/content/docs/`), as a
 *   browser resolves it against that page's own route: `#6-roadmap` and `../privacy/`
 *   from `curation.mdx` are `/curation/#6-roadmap` and `/privacy/`. A path under a
 *   retired base or outside the site base is refused.
 *
 * A GitHub blob must name a file git tracks (or an untracked one it does not ignore), so a
 * missing page, a wrong case and a gitignored local file are refused, not published as
 * 404s. Pages, anchors and tracked files are all read from this module's own repository.
 * The page's reference definitions are returned too, for a caller that cannot serve them
 * (`llms-full.txt` concatenates pages into one document, where a definition is shared).
 */
export function absolutizePageLinks(
  md: string,
  sourceFile: string,
  options: { sitePage: boolean; slug?: string | null },
): { md: string; notAbsolute: { url: string; kind: LinkTarget['kind'] }[]; definitions: { label: string; url: string; footnote: boolean }[] } {
  const targets = markdownLinkTargets(md, true);
  const route = options.sitePage ? sitePageRoute(sourceFile, options.slug ?? null) : undefined;
  const resolve = (t: LinkTarget) => (options.sitePage ? siteTarget(t.url, route) : canonicalTarget(t, sourceFile));
  const { md: out, refused } = rewriteTargets(md, targets, resolve);
  return {
    md: out,
    notAbsolute: refused.map((t) => ({ url: t.url, kind: t.kind })),
    definitions: targets.filter((t) => t.kind === 'definition' || t.kind === 'footnote')
      .map((t) => ({ label: t.label ?? '', url: t.url, footnote: t.kind === 'footnote' })),
  };
}

/** Where a relative target in a canonical page resolves (see `absolutizePageLinks`), or undefined. */
function canonicalTarget(t: LinkTarget, sourceFile: string): string | undefined {
  if (t.url === '' || HAS_SCHEME.test(t.url) || t.url.startsWith('//')) return undefined;
  const m = /^([^?#]*)(\?[^#]*)?(#.*)?$/.exec(t.url)!;
  // A bare `#` or `?x` names no page; its directory is no stand-in for one.
  if (m[1] === '' && t.url !== '' && !t.url.startsWith('#')) return undefined;
  const resolved = absoluteTarget(t.url, sourceFile);
  if (resolved !== undefined && blobNamesTrackedFile(resolved)) return resolved;
  if (m[1] === '') return undefined;
  let path: string;
  try {
    path = decodeURIComponent(m[1]!);
  } catch {
    return undefined;
  }
  const repoRel = repoRelativePath(path, sourceFile).replace(/\/$/, '');
  if (repoRel === '' || repoRel.startsWith('..')) return undefined;
  // A directory GitHub would show as a tree: `./Datasets`, or `./dir/` where the site's
  // README route (`absoluteTarget`) found no README to point at.
  if (resolved !== undefined || !isTracked(repoRel)) {
    return isTrackedDirectory(repoRel) ? `${REPO_TREE_BASE}/${encodeURI(repoRel)}${m[3] ?? ''}` : undefined;
  }
  // A blob URL serves GitHub's viewer page; an image needs the file itself.
  const query = t.kind === 'image' ? `${m[2] ? `${m[2]}&` : '?'}raw=true` : (m[2] ?? '');
  return `${REPO_BLOB_BASE}/${encodeURI(repoRel)}${query}${m[3] ?? ''}`;
}

/**
 * Where a relative target in a site page resolves: against the page's own route, as a
 * browser resolves it, kept on the site's own origin (a backslash, which URL parsing reads
 * as a slash, can otherwise send `/\host/p` to another host) and inside its base.
 */
function siteTarget(url: string, route: string | undefined): string | undefined {
  if (route === undefined || url === '' || HAS_SCHEME.test(url) || url.startsWith('//')) return undefined;
  const resolved = new URL(url, route);
  if (resolved.origin !== new URL(SITE_URL).origin) return undefined;
  return siteBaseRefusal(resolved.pathname) === null ? resolved.href : undefined;
}

/**
 * The route a Starlight docs page renders at: its frontmatter `slug` where it sets one,
 * otherwise its path (`site/src/content/docs/curation.mdx` is `/curation/`). A path that is
 * not already a slug Starlight would keep (lowercase letters, digits, `-`, `_`, `/`) gives
 * undefined, so its links are refused rather than resolved against a guessed route.
 */
function sitePageRoute(sourceFile: string, slug: string | null): string | undefined {
  if (slug !== null) return `${SITE_URL}${slug.replace(/^\/+|\/+$/g, '')}/`.replace(/\/\/$/, '/');
  const m = /^site\/src\/content\/docs\/(.+)\.mdx?$/.exec(sourceFile);
  if (m === null || !/^[a-z0-9][a-z0-9/_-]*$/.test(m[1]!)) return undefined;
  const path = m[1]!.replace(/(?:^|\/)index$/, '');
  return `${SITE_URL}${path === '' ? '' : `${path}/`}`;
}

/** Whether `url`, if it is a GitHub blob URL into this repository, names a file git tracks. Any other URL passes. */
function blobNamesTrackedFile(url: string): boolean {
  if (!url.startsWith(`${REPO_BLOB_BASE}/`)) return true;
  try {
    return isTracked(decodeURIComponent(url.slice(REPO_BLOB_BASE.length + 1).split(/[?#]/)[0]!));
  } catch {
    return false;
  }
}

/** The repository's files as git lists them (see `isTracked`) and the directories holding them, read once; null where git is unavailable. */
let trackedCache: { files: Set<string>; dirs: Set<string> } | null | undefined;

/**
 * `trackedCache`, read on first use. Where git is missing or the tree is no repository (a
 * tarball export), it is null and says so once, since the working tree then stands in
 * and cannot tell case or ignores; any other git failure throws rather than degrade quietly.
 */
function trackedFiles(): { files: Set<string>; dirs: Set<string> } | null {
  if (trackedCache === undefined) {
    try {
      // Tracked files, and untracked ones git does not ignore: a page written but not yet
      // committed is one the build already reads, so its links must resolve locally too.
      const listing = execFileSync('git', ['-C', REPO_ROOT, 'ls-files', '-z', '--cached', '--others', '--exclude-standard'], {
        encoding: 'utf-8', stdio: ['ignore', 'pipe', 'pipe'], maxBuffer: 64 * 1024 * 1024,
      });
      const files = new Set(listing.split('\0').filter(Boolean));
      const dirs = new Set<string>();
      for (const f of files) for (let i = f.indexOf('/'); i !== -1; i = f.indexOf('/', i + 1)) dirs.add(f.slice(0, i));
      trackedCache = { files, dirs };
    } catch (err) {
      const e = err as { code?: string; stderr?: string | Buffer };
      if (e.code !== 'ENOENT' && !/not a git repository/i.test(String(e.stderr ?? ''))) throw err;
      console.warn('agent-api: git is unavailable, so repository links are checked against the working tree, which ' +
        'cannot tell case or ignored files.');
      trackedCache = null;
    }
  }
  return trackedCache;
}

/**
 * Whether `repoRel` (a repo-relative path) is a file git tracks, or would once it is
 * committed (untracked and not ignored), compared exactly: a file that exists only locally
 * because it is gitignored or generated, or that differs in case, is not on GitHub, so a
 * blob URL for it is a 404. Where git is unavailable (a tarball export), the working tree
 * stands in.
 */
function isTracked(repoRel: string): boolean {
  const listed = trackedFiles();
  return listed === null ? existsSync(join(REPO_ROOT, repoRel)) : listed.files.has(repoRel);
}

/** Whether `repoRel` is a directory holding a file `isTracked` accepts. */
function isTrackedDirectory(repoRel: string): boolean {
  const listed = trackedFiles();
  return listed === null ? existsSync(join(REPO_ROOT, repoRel)) : listed.dirs.has(repoRel);
}

/**
 * `md` with each target's destination replaced where `resolve` gives one, in place, so
 * the rest of the text is served as written; and, as written in `md` so an author can
 * find it, every target whose served form is not `isAbsoluteLink` (`../../x.md` resolves
 * to a GitHub URL climbing out of the repo, which is refused under its written form).
 */
function rewriteTargets(
  md: string,
  targets: LinkTarget[],
  resolve: (t: LinkTarget) => string | undefined,
): { md: string; refused: LinkTarget[] } {
  const edits: { start: number; end: number; url: string }[] = [];
  const refused: LinkTarget[] = [];
  for (const t of targets) {
    if (t.kind === 'footnote') continue;
    const next = t.at ? resolve(t) : undefined;
    if (next !== undefined) edits.push({ ...t.at!, url: next });
    if (!isAbsoluteLink(next ?? t.url)) refused.push(t);
  }
  const out = edits.sort((a, b) => b.start - a.start).reduce((s, x) => s.slice(0, x.start) + x.url + s.slice(x.end), md);
  return { md: out, refused };
}

/**
 * The link targets in Markdown that are not `isAbsoluteLink`: every link and image
 * destination, and every `href`/`src` in an inline HTML tag. What the endpoint tests check
 * every served string with. `page` reads `md` as a whole page (see `markdownLinkTargets`),
 * which is how the `llms-full.txt` test checks the served file.
 */
export function nonAbsoluteMarkdownTargets(md: string, options: { page?: boolean } = {}): string[] {
  return markdownLinkTargets(md, options.page ?? false).filter((t) => t.kind !== 'footnote').map((t) => t.url)
    .filter((u) => !isAbsoluteLink(u));
}

/** The inventory rows, with each cell's Markdown links made absolute against the row's own page. */
function inventoryForApi(rows: DatasetInventoryRow[]): DatasetInventoryRow[] {
  return rows.map((r) => {
    const file = `Datasets/${r.page}.md`;
    try {
      const columns = Object.fromEntries(Object.entries(r.columns).map(([label, cell]) => {
        const { md, notAbsolute } = absolutizeCellLinks(cell, file);
        if (notAbsolute.length > 0) {
          const t = notAbsolute[0]!;
          throw new Error(t === ''
            ? `${file}: a link has an empty target; give it its URL, or write it as text.`
            : `${file}: Markdown link target "${t}" is not an absolute URL.`);
        }
        return [label, md];
      }));
      return { ...r, columns };
    } catch (err) {
      // Both sources of an error already name the file.
      throw new Error(`agent-api: inventory row ${r.id}: ${(err as Error).message}`);
    }
  });
}

/**
 * The catalog, with each summary's links made absolute: site-relative hrefs against
 * the site URL, fragment-only ones against the entry's own source file. The catalog
 * summaries are the only HTML any endpoint carries; the endpoint test fails if that
 * stops being true, rather than this walking every payload to be safe.
 */
/**
 * After both passes every href/src must be absolute. Anything else (a relative
 * `./x.sql`, which the rewriter leaves alone because it is not a `.md` link) is
 * broken on the site too, and would contradict the endpoint description, so it
 * fails the build here.
 */
export function assertAbsoluteLinks(html: string): void {
  // The tag reader, then the whole-string pattern this check used before it, over the
  // HTML without its comments: a tag the reader cannot match is still read the old way,
  // so the check never reads less than it did.
  const backstop = [...scanHtml(html).uncommented.matchAll(/(?<=\s)(href|src)="([^"]*)"/g)]
    .map((m) => ({ name: m[1]!, value: m[2]! }));
  for (const { name, value } of [...htmlLinkAttrs(html), ...backstop]) {
    if (!isAbsoluteLink(value)) {
      throw new Error(`agent-api: ${name}="${value}" is not an absolute URL.`);
    }
  }
}

function absolutizeEntry(e: CatalogEntry, file: string): CatalogEntry {
  try {
    const summaryHtml = absolutizeFragments(absolutizeSiteHrefs(e.summaryHtml), file);
    assertAbsoluteLinks(summaryHtml);
    return { ...e, summaryHtml };
  } catch (err) {
    throw new Error(`${file}, entry "${e.name}": ${(err as Error).message}`);
  }
}

function catalogForApi(catalog: unknown): unknown {
  // A malformed catalog passes through untouched so assertValid rejects it by
  // name; otherwise it is the parser's Catalog.
  const cat = catalog as Catalog | null;
  if (!cat || !Array.isArray(cat.software) || !Array.isArray(cat.databases)) return catalog;
  return {
    ...cat,
    software: cat.software.map((e) => absolutizeEntry(e, CATALOG_SOURCES.software)),
    databases: cat.databases.map((e) => absolutizeEntry(e, CATALOG_SOURCES.databases)),
  };
}

/** Repo root, two levels above this module's directory (parser/ -> scripts/ -> site/ -> root). */
const REPO_ROOT = fileURLToPath(new URL('../../../', import.meta.url));

// Re-exported so existing importers keep working; defined in types.ts, which is a zod-only
// leaf every consumer can reach. See that definition for why the literal must not be re-typed.
export { MATRIX_SECTION } from './types.js';

export interface AgentApiInputs {
  papers: PapersData;
  catalog: unknown;
  datasets: unknown;
  /**
   * The `## Complete data inventory` rows. Optional so the emitter degrades to the
   * curated entries alone rather than throwing, but generate-data always supplies them:
   * without these the endpoint contradicts its own manifest, which is what #151 was.
   */
  inventory?: DatasetInventory;
  /** Studies whose data are shared only on request (tucca-cellag/caail-planning#750): served, never counted as datasets. */
  onRequest?: OnRequestStudy[];
  /** The species vocabulary served as the `species` block (species.ts). */
  species?: SpeciesVocabulary;
  topics: unknown;
  taxonomy: unknown;
  /** The field-report records (buildReportsModel): `{ reports: Report[] }` with derived recency. */
  reports: unknown;
  /**
   * The paper-network model the Citation Network page draws (graph.ts), served as
   * network.json. generate-data passes the very object it writes as graph.json, which is
   * what makes the served edges the page's edges. Required, and refused when absent: a
   * graph rebuilt here would have no citation edges and none of the author cache's
   * different-people exclusions, and would still pass every check downstream.
   */
  graph: Graph;
  /**
   * The id map's entries (`site/db/id-map.json`), served as id-map.json. Defaults to `readIdMap()`
   * of this checkout, which reads an absent file as no entries and throws on a map with any
   * problem. generate-data reads it before writing anything and passes it in. The file is dated
   * `corpusDate`, and the corpus stamp behind that date hashes this checkout's map, so a caller
   * passing another map must pass a date stamped over it, and only tests do.
   */
  idMap?: readonly IdMapEntry[];
  /** ISO date stamped onto every response. Defaults to `readCorpusDate()`. */
  corpusDate?: string;
  /**
   * The schema version served in index.json and openapi.json. Defaults to the committed stamp,
   * read by `readStampedSchemaVersion`, which refuses a stamp that no longer matches the shape:
   * that default is how `pnpm parse` refuses a change of shape nobody counted.
   */
  schemaVersion?: number;
}

/**
 * The corpus date: the day the newest change to the catalog records or the id map was stamped,
 * read from `site/db/corpus-stamp.json` (corpus-stamp.ts, tucca-cellag/caail-planning#655), not the
 * date this build ran.
 *
 * Using `new Date()` here would be both less true and actively broken: the emitted files
 * are committed, and CI re-runs the parse to check they are in sync, so a build on any
 * later day would produce a one-line diff and fail the guard for no reason. It used to be
 * the committer date of the last commit touching the NDJSON, which made each catalog commit
 * its own input (a parse before the commit read the previous one's date) and let a rebase
 * move it. The stamp is committed with the NDJSON and id map it dates, so a parse before the
 * commit already reads the new date, and only a re-stamp moves it: after a change to the NDJSON
 * or the id map, or a deliberate `db:stamp --redate` after a revert.
 *
 * Throws when the stamp is missing, malformed or no longer matches the NDJSON and id map, naming
 * the command that stamps it, so no output can carry a date belonging to another corpus. That is
 * deliberate even where it bites hardest: `pnpm build` runs the parse, so a stale stamp that
 * got past `lint-papers.yml`'s `db:check` onto main fails the Pages deploy until it is
 * re-stamped, rather than publishing a wrong date. It reads no git history, so a shallow
 * clone or a tarball export dates its output the same way.
 */
export function readCorpusDate(repoRoot: string): string {
  return readStampedDate(ndjsonDirOf(repoRoot));
}

/** One emitted endpoint: the path under api/ and its already-serialisable body. */
export interface ApiFile {
  name: string;
  body: unknown;
}

// ---------------------------------------------------------------------------
// matrix.json — the full grid, empties included
// ---------------------------------------------------------------------------

export interface MatrixCell {
  method: string;
  area: string;
  areaLabel: string;
  refIds: number[];
  /** true when no indexed paper occupies this cell */
  emptyInCorpus: boolean;
  /** present ONLY on empty cells, so the caveat travels with the result */
  scope?: string;
  /** present ONLY on populated cells: what this placement does and does not assert */
  placement?: string;
}

/**
 * Expand the populated cells into the complete method×area grid.
 *
 * `papers.cells` holds only the cells that have references, a subset of the full grid.
 * Emitting just those
 * would make an empty cell indistinguishable from a cell the agent failed to look up,
 * which is the precise confusion this endpoint exists to remove.
 */
export function buildMatrix(papers: PapersData, corpusDate: string): {
  corpusDate: string;
  status: string;
  placementsUnderReview: boolean;
  methods: string[];
  areas: { key: string; label: string }[];
  totalCells: number;
  populatedCells: number;
  emptyCells: number;
  scopeNote: string;
  placementNote: string;
  cells: MatrixCell[];
} {
  const byKey = new Map<string, number[]>();
  for (const c of papers.cells) byKey.set(`${c.method} ${c.area}`, [...c.refIds]);

  const cells: MatrixCell[] = [];
  for (const method of papers.methods) {
    for (const area of papers.areas) {
      const refIds = byKey.get(`${method} ${area.key}`) ?? [];
      const emptyInCorpus = refIds.length === 0;
      cells.push({
        method,
        area: area.key,
        areaLabel: area.label,
        refIds,
        emptyInCorpus,
        // The caveat travels ON the cell, not only at the top level, because an agent
        // that looks up one cell and reports it will never have read the envelope. Empty
        // and populated cells need different caveats: one bounds what absence proves,
        // the other bounds what presence proves. Both are claims an agent carries into a
        // citation chain, where the provenance is gone.
        ...(emptyInCorpus ? { scope: SCOPE_NOTE } : { placement: PLACEMENT_NOTE }),
      });
    }
  }

  const populated = cells.filter((c) => !c.emptyInCorpus).length;
  return {
    corpusDate,
    status: STATUS,
    placementsUnderReview: true,
    methods: [...papers.methods],
    areas: papers.areas.map((a) => ({ key: a.key, label: a.label })),
    totalCells: cells.length,
    populatedCells: populated,
    emptyCells: cells.length - populated,
    scopeNote: SCOPE_NOTE,
    placementNote: PLACEMENT_NOTE,
    cells,
  };
}

// ---------------------------------------------------------------------------
// topics.json — inverted index across the content types on the topic axis
// ---------------------------------------------------------------------------

/**
 * What index.json's manifest says topics.json holds. The types are named from the shared
 * list (TOPIC_CONTENT_TYPES), as the OpenAPI Topics description names them, rather than
 * as "all content types": talks, primers, reference works and funding are content and
 * carry no topic tag, so that phrase overclaimed.
 */
export const TOPICS_MANIFEST_USE =
  `Subject tree plus an inverted index: topic → items across ${TOPIC_TYPES_PHRASE}. ` +
  'Start here for "what should I use for X".';

interface TopicRefLike { slug: string }
interface ItemWithTopics { topics?: TopicRefLike[] }
/** An item as the index lists it: the id it is served by, and its topic tags. */
interface IndexedItem { id: string | number; topics: TopicRefLike[] }

/**
 * Invert the per-item topic tags into `topic slug -> { papers, software, databases,
 * datasets, reports }` (one list per entry of TOPIC_CONTENT_TYPES), so one lookup answers
 * "what does CAAIL have on this subject" across content types instead of requiring a
 * separate scan of each.
 */
export function buildTopicIndex(
  papers: PapersData,
  catalog: unknown,
  datasets: unknown,
  topics: unknown,
  reports: unknown,
): { tree: unknown; index: Record<string, Record<string, (string | number)[]>> } {
  const cat = catalog as { software?: ItemWithTopics[]; databases?: ItemWithTopics[] } | null;
  // A malformed input degrades to no items rather than throwing here, so the file's own
  // schema check (assertValid) is what reports it, naming the file.
  const tagsOf = (e: ItemWithTopics | null | undefined): TopicRefLike[] =>
    Array.isArray(e?.topics) ? e.topics : [];
  const bySlug = (list: unknown): IndexedItem[] =>
    (Array.isArray(list) ? (list as ItemWithTopics[]) : []).flatMap((e) => {
      const slug = (e as { slug?: string } | null)?.slug;
      return slug ? [{ id: slug, topics: tagsOf(e) }] : [];
    });
  const byFrozenId = (list: unknown): IndexedItem[] =>
    (Array.isArray(list) ? (list as (ItemWithTopics & { id?: string })[]) : []).flatMap((e) =>
      e?.id ? [{ id: e.id, topics: tagsOf(e) }] : [],
    );

  // The items of each content type, keyed by the list they are indexed under. The loop
  // below walks TOPIC_CONTENT_TYPES and reads its source here, so a type added to that list
  // with no source fails parse at the loop (TypeError: not iterable) rather than going
  // unlisted. A type the DB holds and the list lacks is buildTopicsModel's to refuse
  // (assertItemsOnAxis), before this runs.
  const sources: Record<TopicIndexKey, IndexedItem[]> = {
    papers: papers.references.map((r) => ({ id: r.id, topics: tagsOf(r) })),
    software: bySlug(cat?.software),
    databases: bySlug(cat?.databases),
    datasets: byFrozenId((datasets as { entries?: (ItemWithTopics & { id?: string })[] } | null)?.entries),
    reports: byFrozenId((reports as { reports?: (ItemWithTopics & { id?: string })[] } | null)?.reports),
  };

  const index: Record<string, Record<string, (string | number)[]>> = {};
  for (const t of TOPIC_CONTENT_TYPES) {
    for (const item of sources[t.indexKey]) {
      for (const ref of item.topics) {
        index[ref.slug] ??= Object.fromEntries(TOPIC_CONTENT_TYPES.map((u) => [u.indexKey, []]));
        index[ref.slug][t.indexKey]!.push(item.id);
      }
    }
  }

  return { tree: topics, index };
}

// ---------------------------------------------------------------------------
// The compact indexes
// ---------------------------------------------------------------------------

/**
 * What an agent is told when the matrix is the wrong instrument.
 *
 * This is the defect the indexes were built after, and it is worth stating in the payload
 * because it has now been made three times, twice by this project's own curators with full
 * repository access, and once by an outside agent using nothing but the published API and
 * the skill. All three concluded that CAAIL indexes no paper coupling a genome-scale model
 * to media design. Reference 240 is exactly that paper. It is invisible to `matrix.json`
 * because it sits in a Reference Work section with no method and no area, and nothing in
 * the API said that such a reference could exist.
 *
 * SCOPE_NOTE bounds what an empty cell proves, which is the failure everyone anticipated.
 * This bounds what the matrix's SILENCE proves, which is the one that actually fired.
 */
/**
 * The count, and why it is stated before the rows rather than inferred from them.
 *
 * Shrinking the index from 554 KB to 110 KB took a summarising fetch from carrying ~15% of
 * the references to ~90%. Measured, not assumed — and 90% is not 100%, so the last rows can
 * still be lost, and the tool reports that inconsistently when it reports it at all. Byte
 * golf cannot close that gap: the budget belongs to someone else's tool and moves.
 *
 * What CAN be closed is the DETECTABILITY. An agent that parses N rows and can compare N
 * against a count it read at the top of the same file knows whether it has everything. That
 * converts a silent truncation into a checkable one, which is the difference between a
 * confident wrong answer and a caveated right one. It is the same move as the matrix note
 * below: state the limit in the payload, where the reader actually is.
 */
export const TRUNCATION_NOTE =
  'Compare the number of rows you parsed against `count`. If you have fewer, your fetch ' +
  'truncated this file and you are looking at part of the corpus: say so, and do not report ' +
  'an absence from it. Fetching with a tool that returns bytes rather than a summary avoids ' +
  'this entirely.';

export const MATRIX_NOTE =
  'A reference with empty `methods` and `areas` is indexed but occupies no matrix cell: ' +
  'only the References section is matrix-eligible, so reviews and reference works never ' +
  'appear in matrix.json however directly they answer a question. Searching the matrix ' +
  'alone will not find them. Before concluding that CAAIL indexes no work on something, ' +
  'search this index over every section, or the topic index in topics.json.';

/** One row per reference: enough to select, small enough to survive a summarising fetch. */
export function buildPapersIndex(papers: PapersData, corpusDate: string): unknown {
  // Same reason as buildCatalogIndex: never throw ahead of the validator. A malformed
  // `references` should be reported as papers.json failing its schema, by name.
  const refs = Array.isArray(papers?.references) ? papers.references : [];
  // Key order is the emitted order, so `count` and the notes precede the rows and survive a
  // truncation that eats the tail. A count at the bottom would be lost exactly when needed.
  return {
    corpusDate,
    count: refs.length,
    scopeNote: SCOPE_NOTE,
    truncationNote: TRUNCATION_NOTE,
    matrixNote: MATRIX_NOTE,
    references: refs.map((r) => ({
      id: r.id,
      title: r.title,
      year: r.year ?? null,
      // The first author is what an author-year citation label needs. The full list is
      // 72 KB across the corpus and is one fetch away in papers.json.
      firstAuthor: r.authors?.[0] ?? null,
      section: r.section,
      isPrimary: r.isPrimary,
      methods: r.methods ?? [],
      areas: r.areas ?? [],
      doi: r.doi ?? null,
      hasCode: Boolean(r.hasCode),
      hasData: Boolean(r.hasData),
      hasNotice: (r.notices ?? []).length > 0,
    })),
  };
}

/** The same trade for the catalogue, where the duplicated summary prose is two thirds of it. */
export function buildCatalogIndex(catalog: unknown, corpusDate: string): unknown {
  type Entry = {
    slug?: string;
    name?: string;
    group?: string;
    url?: string | null;
    doi?: string | null;
    doiRelation?: DoiRelation | null;
    tier?: string | null;
  };
  const cat = catalog as { software?: Entry[]; databases?: Entry[] } | null;
  // Tolerate a malformed input rather than throwing on it. These builders run BEFORE
  // `assertValid`, so a bare `.filter` here turns "catalog.json failed its schema" — which
  // names the file and the offending key — into `list.filter is not a function`, which
  // names neither. Degrade to empty and let the validator report it properly; the sibling
  // catalog.json in the same batch carries the same bad input and will fail on it.
  const arr = (v: unknown): Entry[] => (Array.isArray(v) ? (v as Entry[]) : []);
  const rows = ([['software', arr(cat?.software)], ['database', arr(cat?.databases)]] as const)
    .flatMap(([kind, list]) =>
      list
        .filter((e) => e && e.slug)
        .map((e) => ({
          slug: e.slug as string,
          name: e.name ?? '',
          kind,
          group: e.group ?? '',
          url: e.url ?? null,
          doi: e.doi ?? null,
          doiRelation: e.doiRelation ?? null,
          tier: e.tier ?? null,
        })),
    );
  return { corpusDate, count: rows.length, truncationNote: TRUNCATION_NOTE, entries: rows };
}

// ---------------------------------------------------------------------------
// network.json — the Citation Network page's edges (tucca-cellag/caail-planning#882)
// ---------------------------------------------------------------------------

export const NETWORK_EDGES_NOTE =
  'Every reference is a node, named by its `id` as in papers-index.json. `sharedAuthorEdges` ' +
  'are undirected: two references that share at least one author, `source` the lower id and ' +
  '`target` the higher, with the shared names as one of the two papers writes them. ' +
  '`citationEdges` are directed: `source` cites `target`, both references CAAIL holds, read ' +
  'from OpenAlex. A reference in no edge of a mode is isolated in it, and `isolatedNodes` ' +
  'counts those, so the ids that appear here are only the connected ones.';

/**
 * What the edges do not establish. Each clause is a limit of the code that builds them, said
 * so an agent does not carry more weight on an edge than it holds.
 */
export const NETWORK_LIMITS_NOTE =
  'Edges are derived, not checked. Shared-author edges come from the author lists in the ' +
  'citations themselves, matched in outline by surname and first initial, so they can join two ' +
  `people or split one (the exact rule is \`authorKeys\` in ${REPO_BLOB_BASE}/site/scripts/parser/authors.ts); ` +
  'a cache of publisher records ' +
  'removes some joins it shows are two people. Citation edges come from a ' +
  "cache of OpenAlex records, so some references have none, and a direction is OpenAlex's " +
  'reading of a reference list. Both caches are refreshed by hand, and `corpusDate` dates neither. ' +
  'An absent edge is not evidence that two papers are unrelated.';

/**
 * The served form of the network: graph.json's per-mode stats and both edge sets, without
 * the nodes, whose fields papers-index.json already serves by the same id. Built from the
 * Graph model itself rather than re-derived, so it cannot draw a different network from
 * the page's.
 */
export function buildNetwork(graph: Graph, corpusDate: string): unknown {
  // Key order is the emitted order: the stats and notes precede the edge arrays, so a fetch
  // that truncates the tail still carries the counts to check against.
  return {
    corpusDate,
    nodeCount: graph.metadata.nodes,
    sharedAuthor: graph.metadata.sharedAuthor,
    citation: graph.metadata.citation,
    edgesNote: NETWORK_EDGES_NOTE,
    limitsNote: NETWORK_LIMITS_NOTE,
    truncationNote:
      'Compare the edges you parsed against `sharedAuthor.edges` and `citation.edges`. If you ' +
      'have fewer, your fetch truncated this file: say so, and do not report a missing edge.',
    sharedAuthorEdges: graph.edges,
    citationEdges: graph.citationEdges,
  };
}

// ---------------------------------------------------------------------------
// What the hub pages filter on, stated where an agent reads the endpoints
// ---------------------------------------------------------------------------

/** The Licenses hub's one axis, from the tier list licenses.ts classifies into. */
export const LICENSES_HUB_NOTE =
  `The Licenses hub (${SITE_URL}licenses/) is a filter on \`tier\`, over catalog.json's software and ` +
  "databases (also in catalog-index.json's rows) and datasets.json's curated entries. It lists papers " +
  "apart; papers.json's note says how. " +
  `The tiers are ${LICENSE_TIERS.join(', ')}: a coarse triage signal, not verified terms.`;

/** How the Licenses hub tiers a paper, which is served its license and no tier of its own. */
export const PAPER_LICENSE_NOTE =
  '`license` is the one OpenAlex records for the best open copy, and `isOa` says only whether a paper is ' +
  'free to read, which is not permission to reuse it. The Licenses hub reads `license` as a tier: cc-by is ' +
  'permissive, cc-by-sa copyleft, one with nc or nd restricted, and unknown where none is recorded or ' +
  'the one recorded does not say what it allows (other-oa). ';

/** The Citations hub's bands, written from citation-bands.ts so a changed band changes the text. */
export const CITATIONS_HUB_NOTE =
  `The Citations hub (${SITE_URL}citations/) bands an OpenAlex citation count: papers.json's ` +
  "`citedByOpenAlex`, and `citationCount` on catalog.json's software and databases and " +
  "datasets.json's curated entries, which for a resource publishing a paper per release sums " +
  'its release DOIs (`citationSources` says how many). ' +
  `The bands are ${CITATION_BANDS.map((b) => BAND_META[b].label).join(', ')}; ` +
  'an item with no count is in no band, not in the lowest.';

/** The commit scopes recent.ts reads as one kind of addition, as the momentum account lists them. */
function scopesOf(kind: 'Paper' | 'Dataset'): string {
  return Object.keys(SCOPE_TO_KIND).filter((s) => SCOPE_TO_KIND[s] === kind).join(' or ');
}

/** The two hubs, as they apply to datasets.json's curated entries (the inventory rows carry neither field). */
export const DATASETS_HUBS_NOTE =
  "The Licenses hub filters the curated entries' `tier`, and the Citations hub bands their " +
  "`citationCount`, as papers.json's and catalog-index.json's notes say; an entry with no " +
  'count is in no band, not in the lowest.';

/**
 * By the Numbers' momentum figures, as an agent can read them. They are git history read
 * when the site is deployed, relative to that day, so a committed file carrying them would
 * be stale the next day and fail the API sync guard; GitHub serves the same history as
 * JSON (tucca-cellag/caail-planning#882). Built from recent.ts's rule and paths,
 * so the account cannot describe a different selection from the page's.
 */
export const REPOSITORY_ACTIVITY = {
  url: `${REPO_API_URL}/commits`,
  use:
    "By the Numbers' momentum figures are repository activity, read from git history when the " +
    'site is deployed, so no file here carries them. Read the same history from this GitHub ' +
    'endpoint: one request per path (it takes one), newest first, paging with `per_page` and ' +
    '`page`, and leaving out merge commits (those with more than one parent). Its ' +
    `${MOMENTUM_WINDOW_DAYS}-day commit counts are those ` +
    `commits for \`path=${MOMENTUM_PATHS.papers}\` and for \`path=${MOMENTUM_PATHS.datasets}\` whose ` +
    `\`commit.committer.date\` falls in the last ${MOMENTUM_WINDOW_DAYS} days. Its latest paper or dataset addition is ` +
    'the `commit.author.date` of the newest such commit by `commit.committer.date`, across ' +
    `${CONTENT_PATHS.join(', ')}, whose subject (git's \`%s\`: the first paragraph of \`commit.message\`, on one line) the page reads ` +
    'as an addition of that kind: in ' +
    `outline \`type(scope): verb …\`, a first scope of ${scopesOf('Paper')} for a paper and ` +
    `${scopesOf('Dataset')} for a dataset, and a lead verb of ${ADDITION_VERBS.join(', ')}. The exact ` +
    `rule is \`parseSubject\` in ${REPO_BLOB_BASE}/site/scripts/parser/recent.ts. GitHub ` +
    'rate-limits unauthenticated requests, so a refused request or an unread page leaves a figure ' +
    "incomplete, not zero. The page's figures are the same counts as of its last deploy.",
} as const;

// ---------------------------------------------------------------------------
// index.json — the manifest an agent reads first
// ---------------------------------------------------------------------------

/**
 * Counts are labelled with the POPULATION they counted. `papers.ndjson` carries six
 * sections and only `References` is matrix-eligible, so a bare "348 papers" invites an
 * agent to state a number that is true of one population and false of another.
 */
export function buildManifest(
  papers: PapersData,
  matrix: ReturnType<typeof buildMatrix>,
  corpusDate: string,
  schemaVersion: number,
  datasets: { curated: number; inventory: number; onRequest: number } = { curated: 0, inventory: 0, onRequest: 0 },
  catalog: { software: number; databases: number } = { software: 0, databases: 0 },
  reports: { count: number } = { count: 0 },
  network: { sharedAuthorEdges: number; citationEdges: number } = { sharedAuthorEdges: 0, citationEdges: 0 },
  /** A file's served size, for its note. `buildAgentApi` measures it; a bare call states none. */
  sizes: (name: string) => string = () => '~0 KB',
): unknown {
  const bySection: Record<string, number> = {};
  for (const r of papers.references) bySection[r.section] = (bySection[r.section] ?? 0) + 1;

  return {
    name: 'CAAIL: Cellular Agriculture AI Library',
    corpusDate,
    // Beside the corpus date, so the shape's version is read in the same place as the
    // content's. VERSION_NOTE says what each one dates.
    apiVersion: API_VERSION,
    schemaVersion,
    versionNote: VERSION_NOTE,
    // First thing an agent reads, so the maturity belongs here rather than three
    // fetches deep. The inventory counts are firm; it is the classification over them
    // that is still being verified.
    status: STATUS,
    placementsUnderReview: true,
    canonical: REPO_URL,
    site: SITE_URL,
    license: 'MIT (CAAIL curation). Linked third-party resources keep their own licenses.',
    scopeNote: SCOPE_NOTE,
    // The machine-readable shape of every endpoint below. Named up here rather than only
    // in the endpoint list because the point is to be found BEFORE anyone guesses a key.
    openapi: OPENAPI_FILE,
    placementNote: PLACEMENT_NOTE,
    counts: {
      papersAllSections: papers.references.length,
      papersBySection: bySection,
      papersMatrixEligible: bySection[MATRIX_SECTION] ?? 0,
      matrixTotalCells: matrix.totalCells,
      matrixPopulatedCells: matrix.populatedCells,
      matrixEmptyCells: matrix.emptyCells,
      // Two populations, like the paper sections above: the curated entries (portals,
      // atlases, GEMs, benchmarks) and the per-study deposit rows. Quoting either alone as
      // "datasets in CAAIL" is true of one and false of the other — but unlike the paper
      // sections these two are disjoint and exhaustive, so their SUM is the library total.
      // That was not true until #156 folded the benchmark datasets in; a `datasetsNote`
      // used to sit here warning a consumer not to add them.
      datasetsCurated: datasets.curated,
      datasetsInventoryRows: datasets.inventory,
      datasetsTotal: datasets.curated + datasets.inventory,
      // A third population, kept out of the total on purpose: studies whose data are shared
      // only on request have no public data to combine with, so they are listed, not counted.
      datasetsOnRequest: datasets.onRequest,
      // The catalogue, counted here for the same reason as everything above it, and added
      // after an agent pointed out it could not do the check this manifest tells it to do.
      // The skill sends a reader here to compare against the rows they actually parsed,
      // because this file is small enough to be the least likely to be cut — and papers and datasets
      // were counted while software and databases were not, so the one endpoint that was
      // measured reporting "Total database entries: 0" against 150 was also the one whose
      // real figure appeared nowhere a truncated reader could reach.
      software: catalog.software,
      databases: catalog.databases,
      catalogTotal: catalog.software + catalog.databases,
      // Field reports: one record per edition, so this counts editions across all series
      // (current + superseded), not distinct report lines. The key names that population, as
      // every count here does; the latest per series is the one to recommend, and reports.json
      // carries `current: true` to pick it (see the reports.json endpoint note).
      fieldReportEditions: reports.count,
      // network.json's two edge sets, counted here as well as in that file, for the same
      // reason as the catalogue above: this file is the least likely to be cut.
      networkSharedAuthorEdges: network.sharedAuthorEdges,
      networkCitationEdges: network.citationEdges,
    },
    endpoints: [
      { path: 'index.json', use: 'This manifest: corpus date, API and schema versions (`versionNote` says what each dates), counts by population, endpoint list.' },
      { path: 'matrix.json', use: 'All method×area cells, empties included. Use to ask what has and has not been indexed — then read `matrixNote` in papers-index.json before reading a silence as an absence.' },
      { path: 'papers-index.json', use: 'START HERE for papers. Every reference, one compact row: id, title, year, first author, section, methods, areas, DOI, code/data flags, and whether a post-publication notice is recorded (`hasNotice`). ' + `${sizes('papers-index.json')} to papers.json's ${sizes('papers.json')}, so a fetch tool that truncates is likelier to keep it whole. ` + 'Enumerate here, then fetch full records.' },
      { path: 'papers.json', use: 'Full records for the references you selected. ' + `Large (${sizes('papers.json')}): ` + 'if your fetch summarises rather than returning bytes, a "not found" from this file is not evidence of absence. ' + PAPER_LICENSE_NOTE + CITATIONS_HUB_NOTE },
      {
        path: 'network.json',
        use:
          "The Citation Network page's two edge sets between references: shared author (undirected) " +
          'and citation (directed, A cites B), with per-mode counts and connectivity. Read `edgesNote` ' +
          'and `limitsNote` before treating an edge, or its absence, as a finding.',
      },
      { path: 'catalog-index.json', use: 'START HERE for software and databases. One compact row each: slug, name, kind, group, URL, DOI, whether that DOI is the item\'s own or a paper or document about it (`doiRelation`), license tier. ' + `${sizes('catalog-index.json')} to catalog.json's ${sizes('catalog.json')}. ` + LICENSES_HUB_NOTE },
      { path: 'catalog.json', use: 'Full records with summaries. ' + `Large (${sizes('catalog.json')}), ` + 'more than half of it the same summary prose as Markdown and as HTML; same truncation caveat as papers.json.' },
      {
        path: 'datasets.json',
        use:
          'Two arrays of datasets, together the whole dataset corpus, and one of studies that are not. `entries` = curated dataset entries ' +
          '(portals, atlases, GEMs, reference corpora, and the AI/ML benchmark and evaluation ' +
          'datasets on page "Benchmarks"; kind atlas/gem/other). `inventory` = the ' +
          'inventory rows (kind "inventory") — the per-study deposits with accession, tissue, ' +
          'assay type and size, keyed by the source page\'s own column labels. Filter either by ' +
          '`species`, a list of species values ("cow", "atlantic salmon"; a group such as "fish" is on ' +
          'every dataset of it), each a key of the `species` block where it has an entry, which a value may not have yet. ' +
          'An empty list is none recorded, not no animal, so read the reference and topical pages too. A `page` is a whole class of animal ("Mammals"), a reference page or a topical one, ' +
          'so it does not say which species a dataset is about. Use the inventory rows for "what could I combine ' +
          'my own run with", and page "Benchmarks" for "what could I evaluate a model against". ' +
          'To tell whether a dataset find is already held, match the find\'s own identifier ' +
          'against the inventory rows\' `accession`, `dataDoi`, `dataUrl` and `links` (the http(s) URLs the row ' +
          'writes out in full, secondary deposits included, its relative links to CAAIL\'s own pages not; keep a URL\'s query string, many name their ' +
          'record there), and against the entries\' `url`, their `accessions` (the entry\'s own ' +
          'repository deposits, bare, primary first; `[]` when none is recorded), their ' +
          '`dataLinks` (links to the entry\'s own deposits that its `accessions` do not name, such ' +
          'as a Zenodo record, a code repository or an SRA run, a DOI as its https://doi.org/ link; `[]` when none ' +
          'is recorded; an accession outside the `accessions` families, such as an SRA run or a CNGB project, ' +
          'appears only inside one of these URLs, as a whole path segment or query value, so match it there ' +
          'too), and their `doi` ' +
          'where `doiRelation` is "own" (a data host\'s DOI, naming the item itself; a Zenodo DOI whose record is ' +
          'a document about the item, such as its software documentation, is "publication"). Compare DOIs as bare lowercase ' +
          'strings and accessions case-insensitively, ignoring a version suffix (SRA051669.1 is ' +
          'SRA051669). Some deposits have only a `dataUrl`. ' +
          'A row\'s `paperDoi` names the paper that describes the row\'s data, and an entry\'s `doi` ' +
          'where `doiRelation` is "publication" names a paper or other document about the entry (a ' +
          'Zenodo report, say); neither names the item. A match there means CAAIL holds data that ' +
          'paper or document describes, not that it holds your find: one paper can describe several ' +
          'deposits. Whether CAAIL holds a paper itself is for papers-index.json to say, and a ' +
          'document that is not a paper is not listed there. ' +
          '`links` carries the row\'s paper link too, so a URL that resolves to its `paperDoi` is ' +
          'that same paper match. Use `id` only to re-find an item you already recorded, since an ' +
          'id can be minted from data a row merely mentions. ' +
          '`accession` is the primary deposit as the Data cell\'s badge names it, served as ' +
          'written. Secondary deposits are named only in the row\'s prose (Description). ' +
          'One accession can sit on several rows, on one page or several, ' +
          'when more than one study uses a deposit. ' +
          'A third array, `onRequest`, lists studies whose own data availability statement ' +
          'says their data are shared only on request, each with its `paperDoi` and a one-line ' +
          '`statement` in CAAIL\'s own words. They are not datasets: they carry no id, are not in `datasetsTotal`, ' +
          'and a match on one means CAAIL lists the study, not that it holds any data from it. ' +
          'They record no species, and their `page` is a class or a reference page, so read the study\'s title for its animal. ' +
          DATASETS_HUBS_NOTE,
      },
      { path: 'reports.json', use: 'Field reports: recurring institutional state-of-field surveys (GFI State of the Industry and the like), one record per edition. When recommending one, use the record with `current: true` for its series and treat any record with a `supersededBy` id as historical only; `seriesEditions` walks the history. The latest edition is derived, so it stays correct as new editions land.' },
      { path: 'topics.json', use: TOPICS_MANIFEST_USE },
      { path: 'taxonomy.json', use: 'What each method, area and subject theme means in CAAIL. Each research area also says what is out of scope. Read before trusting a placement. Definitions are split by vocabulary under `axes` (`area`, `method`, `theme`) because a label may appear in more than one — "Bioprocess & Scale-Up" is both a matrix column and a theme, with different text. `definitions` is the flat lookup of every area and method (no themes: look one up under `axes.theme`); a method with no cells has no row in matrix.json. `searchTerms` is the curated search vocabulary per area and method, plus `methodGeneric` for text that applies some AI method (a generic term also listed under a method labels that method too), `fieldCore` for terms that name cellular agriculture itself, and `subAreas` and `whitespace`, the placement spec\'s own words for its sub-areas and whitespace records, each keyed by the spec\'s key with its `terms` and its `parent`, one of the spec\'s own area keys and not a label in `areas`, and `labelOnly`, the methods whose lists only label a passage; follow its `contract` when matching, which also says how the lists compose. Record `searchTerms.sha256` with each collection run; its `contract` says when it changes.' },
      { path: ID_MAP_API_FILE, use: ID_MAP_USE },
      { path: OPENAPI_FILE, use: 'OpenAPI 3.1 description of every endpoint above, generated from the schemas that validate them. Read this instead of guessing a key.' },
    ],
    repositoryActivity: REPOSITORY_ACTIVITY,
  };
}

// ---------------------------------------------------------------------------
// Assembly + write
// ---------------------------------------------------------------------------

/**
 * Build every API file. It writes nothing, so it is testable without writing files. It does read
 * two stamps when their values are not passed: the corpus stamp for `corpusDate`, and the schema
 * stamp for `schemaVersion`, refusing a schema stamp that no longer matches the shape.
 */
export function buildAgentApi(inputs: AgentApiInputs): ApiFile[] {
  const corpusDate = inputs.corpusDate ?? readCorpusDate(REPO_ROOT);
  const schemaVersion = inputs.schemaVersion ?? readStampedSchemaVersion();
  const matrix = buildMatrix(inputs.papers, corpusDate);
  const datasetCounts = {
    curated: ((inputs.datasets as { entries?: unknown[] } | null)?.entries ?? []).length,
    inventory: (inputs.inventory?.inventory ?? []).length,
    onRequest: (inputs.onRequest ?? []).length,
  };
  const cat = inputs.catalog as { software?: unknown[]; databases?: unknown[] } | null;
  const catalogCounts = {
    software: (Array.isArray(cat?.software) ? cat.software : []).length,
    databases: (Array.isArray(cat?.databases) ? cat.databases : []).length,
  };
  const reportsCount = {
    count: ((inputs.reports as { reports?: unknown[] } | null)?.reports ?? []).length,
  };
  if (!inputs.graph) {
    throw new Error(
      'agent-api: buildAgentApi needs `graph`, the model generate-data writes as graph.json, ' +
        'so network.json serves the edges the Citation Network page draws.',
    );
  }
  const graph = inputs.graph;
  const networkCounts = {
    sharedAuthorEdges: graph.edges.length,
    citationEdges: graph.citationEdges.length,
  };

  const files: ApiFile[] = [
    { name: 'matrix.json', body: matrix },
    { name: 'papers-index.json', body: buildPapersIndex(inputs.papers, corpusDate) },
    { name: 'papers.json', body: { ...inputs.papers, scopeNote: SCOPE_NOTE, corpusDate } },
    { name: 'network.json', body: buildNetwork(graph, corpusDate) },
    { name: 'catalog-index.json', body: buildCatalogIndex(inputs.catalog, corpusDate) },
    { name: 'catalog.json', body: { ...(catalogForApi(inputs.catalog) as object), corpusDate } },
    {
      name: 'datasets.json',
      body: {
        ...(inputs.datasets as object),
        inventory: inventoryForApi(inputs.inventory?.inventory ?? []),
        onRequest: inputs.onRequest ?? [],
        species: inputs.species ?? {},
        corpusDate,
      },
    },
    {
      name: 'reports.json',
      // Straight re-export of the reports model (recency already derived at parse) plus the
      // stamp. Spread like catalog/taxonomy so a shape change fails assertValid, not silently.
      body: { ...(inputs.reports as object), corpusDate },
    },
    {
      name: 'topics.json',
      body: {
        ...buildTopicIndex(inputs.papers, inputs.catalog, inputs.datasets, inputs.topics, inputs.reports),
        corpusDate,
      },
    },
    { name: 'taxonomy.json', body: { ...(inputs.taxonomy as object), corpusDate } },
    { name: ID_MAP_API_FILE, body: buildIdMapApi(inputs.idMap ?? readIdMap(), corpusDate) },
  ];

  // The manifest goes first and is built last, since its notes state the other files' sizes.
  const sizes = (name: string): string => {
    const file = files.find((f) => f.name === name);
    if (!file) throw new Error(`agent-api: the manifest states the size of ${name}, which is not built`);
    return approxSize(Buffer.byteLength(serializeApiFile(name, file.body)));
  };
  files.unshift({
    name: 'index.json',
    body: buildManifest(inputs.papers, matrix, corpusDate, schemaVersion, datasetCounts, catalogCounts, reportsCount, networkCounts, sizes),
  });

  // Every body is checked against its published schema BEFORE anything is written, so a
  // model that changed shape fails the build rather than shipping a payload the document
  // says is impossible. This is what makes the OpenAPI file a property of the output and
  // not a claim about it.
  for (const f of files) assertValid(f.name, f.body);

  // Emitted last, and in the same pass, so it cannot describe a set of files that was
  // never written. It is the description rather than a described response, so it carries
  // its corpus date as x-corpus-date rather than a bare corpusDate key, which would make the
  // document invalid against the OpenAPI 3.1 meta-schema; info.version is the shape's version.
  files.push({ name: OPENAPI_FILE, body: buildOpenApiDocument(corpusDate, schemaVersion) });
  return files;
}

/** A served file's size as the notes state it, to the nearest 10 KB so a small edit leaves it alone. */
export const approxSize = (bytes: number): string => `~${Math.round(bytes / 10_000) * 10} KB`;

/**
 * The two index files are serialised ONE ROW PER LINE rather than fully pretty-printed.
 *
 * Two-space indent puts every field of every row on its own line, which took the papers
 * index to 150 KB for 84 KB of data — 78% whitespace, in the one file whose entire purpose
 * is to be small enough to survive a fetch tool that truncates. Minifying it outright would
 * fix the size and produce a single-line diff on a committed, CI-diffed artifact, so that
 * trades one real problem for another.
 *
 * Row-per-line gets both: the payload is compact, and a reference changing shows up as one
 * changed line with the id visible at the front of it.
 */
const COMPACT_ARRAY: Record<string, readonly string[]> = {
  'papers-index.json': ['references'],
  'catalog-index.json': ['entries'],
  // One row per edge: pretty-printed, an edge of two or three fields takes up to nine lines.
  'network.json': ['sharedAuthorEdges', 'citationEdges'],
};

export function serializeApiFile(name: string, body: unknown): string {
  const keys = (COMPACT_ARRAY[name] ?? []).filter((k) =>
    Array.isArray((body as Record<string, unknown>)[k]),
  );
  if (keys.length === 0) return JSON.stringify(body, null, 2) + '\n';

  // Everything except the row arrays keeps its readable form; each array is emitted with one
  // minified object per line, which is valid JSON and stays reviewable in a diff.
  let out = JSON.stringify({ ...(body as object), ...Object.fromEntries(keys.map((k) => [k, []])) }, null, 2);
  for (const key of keys) out = compactRows(out, key, (body as Record<string, unknown[]>)[key]);
  return out + '\n';
}

/** Replace the emptied `"key": []` in `json` with `rows`, one minified row per line. */
function compactRows(json: string, key: string, rows: unknown[]): string {
  if (rows.length === 0) return json;
  const lines = rows.map((r) => '    ' + JSON.stringify(r)).join(',\n');

  // The replacement is a FUNCTION, not a string, and that is load-bearing rather than
  // stylistic. Given a string, `replace` scans it for `$$`, `$&`, "$`" and `$'` and expands
  // them (ECMA-262 GetSubstitution) — and this replacement is the stringified corpus, so a
  // dollar sign in any title, tool name or URL would be interpreted. A callable replacement
  // is never scanned, which closes the whole class rather than escaping one case.
  //
  // Never realised: no row in the corpus has ever carried a dollar sign, so nothing wrong
  // was ever served and no artifact needed repairing. Do not go looking for one.
  //
  // Worth knowing why no existing check would have caught it either, had one arrived: `$$`
  // yields VALID JSON with a silently wrong value, so it would pass the schema validation,
  // the round-trip parse and the CI sync guard alike — the last because regeneration is
  // deterministic, so the committed and regenerated copies would be corrupt identically.
  return json.replace(`"${key}": []`, () => `"${key}": [\n${lines}\n  ]`);
}

/**
 * Write the built files into `apiDir`, creating it if needed.
 *
 * Each name must be a bare file name, written straight into `apiDir`. Every name is checked
 * before the first write, so one that reaches into a subdirectory writes nothing at all: the
 * frozen copy of the v1 API lives in `apiDir/v1/` and nothing parse runs may touch it
 * (frozen-api.ts). The name `v1` is compared ignoring case, since on a case-insensitive
 * filesystem `V1` is that directory.
 */
export function writeAgentApi(files: ApiFile[], apiDir: string): void {
  for (const f of files) {
    const frozen = f.name.toLowerCase() === FROZEN_API_DIR.toLowerCase();
    if (!/^[^/\\]+$/.test(f.name) || f.name === '.' || f.name === '..' || frozen) {
      throw new Error(
        `writeAgentApi: ${JSON.stringify(f.name)} is not a top-level file name. The agent API writes ` +
          `only files directly in ${apiDir}, never into a subdirectory such as ${FROZEN_API_DIR}/.`,
      );
    }
  }
  mkdirSync(apiDir, { recursive: true });
  for (const f of files) {
    writeFileSync(join(apiDir, f.name), serializeApiFile(f.name, f.body), 'utf-8');
  }
}

/**
 * Republish the INSTALL skill at `public/setup.md`, so the install prompt can use a short
 * site URL while the repository copy stays the single source of truth.
 *
 * Copying rather than maintaining two files is deliberate: the install prompt carries a
 * raw.githubusercontent fallback for when the site 403s or is unreachable, and two
 * hand-edited copies of the same instructions would eventually disagree about which
 * endpoint answers what.
 *
 * The caller decides which skill this is, and it must be the installer rather than the
 * `caail` query skill. Pointing it at the query skill made the fallback above impossible
 * to honour: the prompt fetched a raw GitHub path directly and the short URL this
 * function exists to publish went unused.
 */
export function publishSkillDoc(skillPath: string, publicDir: string): void {
  mkdirSync(publicDir, { recursive: true });
  writeFileSync(join(publicDir, 'setup.md'), readFileSync(skillPath, 'utf-8'), 'utf-8');
}
