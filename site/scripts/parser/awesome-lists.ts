/**
 * awesome-lists.ts — parses AwesomeLists.md into awesome-lists.json and folds in
 * GitHub repo metrics from a committed cache.
 *
 * AwesomeLists.md follows the media/Talks authoring shape: an H1 title, a lede
 * paragraph, then `##` groups whose bullet lists hold one curated "awesome list"
 * per item (`* [owner/repo](github-url) — description`). The description may
 * itself contain repo-relative `.md` links (e.g. to Papers.md / Software.md),
 * which are rewritten to site routes exactly as the catalog summaries are.
 *
 * The note separator and the page-shape guard come from media.ts, shared with
 * talks.ts and primers.ts: this module carried its own copy of each until tucca-cellag/caail-planning#643,
 * and the copies had drifted (its separator rule ate a leading minus sign and
 * missed a `: ` separator, and it had no shape guard at all).
 *
 * Live metrics (stars / last-push / archived) come from awesome-cache.json,
 * refreshed by hand via `pnpm fetch:awesome-lists` (the ONLY networked script).
 * This module reads that cache OFFLINE and folds it in, so `pnpm parse` /
 * `pnpm build` stay deterministic and network-free — mirroring citations.ts.
 * With no cache (or a repo missing from it) the metrics fields are simply null
 * and the card renders without them.
 *
 * The parser READS AwesomeLists.md and never mutates it.
 */

import { existsSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { basename } from 'node:path';
import { z } from 'zod';
import { toString as mdastToString } from 'mdast-util-to-string';
import { toHast } from 'mdast-util-to-hast';
import { toHtml } from 'hast-util-to-html';
import { visit } from 'unist-util-visit';
import type { Root, ListItem, Link, Paragraph, PhrasingContent } from 'mdast';

import { parseFile, sectionsAfter } from './markdown.js';
import { assertRenderableShape, stripNoteSeparatorFromNodes, titleAndLead } from './media.js';
import { rewriteCaailLinks } from '../remark/rewrite-caail-links.js';
import { SITE_BASE } from '../../src/content/site-config.ts';
import {
  AwesomeListsSchema,
  type AwesomeLists,
  type AwesomeListItem,
} from './types.js';

// ---------------------------------------------------------------------------
// Canonical paths (three levels up: parser → scripts → site → repo root)
// ---------------------------------------------------------------------------

const AWESOME_PATH: string = fileURLToPath(
  new URL('../../../AwesomeLists.md', import.meta.url),
);

/** Absolute path to the committed GitHub-metrics cache (parser input). */
export const AWESOME_CACHE_PATH: string = fileURLToPath(
  new URL('./awesome-cache.json', import.meta.url),
);


// ---------------------------------------------------------------------------
// Metrics cache schema (input — committed awesome-cache.json)
// ---------------------------------------------------------------------------

export const AwesomeCacheRepoSchema = z.object({
  /** GitHub stargazer count */
  stars: z.number().int().nonnegative(),
  /** ISO timestamp of the repo's last push (`pushed_at`) */
  pushedAt: z.string(),
  /** whether GitHub marks the repo archived */
  archived: z.boolean(),
});

export const AwesomeCacheSchema = z.object({
  /** ISO timestamp of the fetch run that produced this cache */
  generatedAt: z.string(),
  /** keyed by lowercase `owner/repo` (see repoFromUrl) */
  repos: z.record(z.string(), AwesomeCacheRepoSchema),
});

export type AwesomeCacheRepo = z.infer<typeof AwesomeCacheRepoSchema>;
export type AwesomeCache = z.infer<typeof AwesomeCacheSchema>;

/**
 * Read + validate the metrics cache if present, else null so the page is built
 * with no metrics. Keeps the parse step network-free.
 */
export function loadAwesomeCache(
  path: string = AWESOME_CACHE_PATH,
): AwesomeCache | null {
  if (!existsSync(path)) return null;
  return AwesomeCacheSchema.parse(JSON.parse(readFileSync(path, 'utf-8')));
}

// ---------------------------------------------------------------------------
// URL → owner/repo key
// ---------------------------------------------------------------------------

const GITHUB_REPO_RE = /github\.com\/([^/]+)\/([^/#?]+)/i;

/**
 * Parse a GitHub repo URL into a lowercase `owner/repo` key (the metrics-cache
 * key), or null when the URL isn't a GitHub repo. A trailing `.git` is stripped.
 */
export function repoFromUrl(url: string): string | null {
  const m = GITHUB_REPO_RE.exec(url);
  if (!m) return null;
  const owner = m[1];
  const repo = m[2].replace(/\.git$/i, '');
  return `${owner}/${repo}`.toLowerCase();
}

// ---------------------------------------------------------------------------
// Per-item parse
// ---------------------------------------------------------------------------

/**
 * Build one awesome-list item from a bullet whose first link is the repo. The
 * inline nodes AFTER that link become the description (rendered to HTML with
 * internal `.md` links rewritten, plus a flattened plain-text form for search).
 * Metrics are folded in from the cache when the repo is present.
 */
function itemFromListItem(
  li: ListItem,
  cache: AwesomeCache | null,
): AwesomeListItem | null {
  const para = li.children.find((n): n is Paragraph => n.type === 'paragraph');
  if (!para) return null;

  const linkIdx = para.children.findIndex((c) => c.type === 'link');
  if (linkIdx === -1) return null;
  const link = para.children[linkIdx] as Link;

  const name = mdastToString(link).trim();
  const url = link.url;
  const repo = repoFromUrl(url);

  // Description = inline nodes after the link, minus the one leading separator.
  // NOTE_SEPARATOR_RE in media.ts owns that rule for every link-list parser.
  const rest = para.children.slice(linkIdx + 1) as PhrasingContent[];
  stripNoteSeparatorFromNodes(rest);
  const descPara: Paragraph = { type: 'paragraph', children: rest };
  const summary = mdastToString(descPara).trim();

  const descRoot: Root = { type: 'root', children: [descPara] };
  rewriteCaailLinks({ base: SITE_BASE, sourcePath: 'AwesomeLists.md' })(descRoot);
  // mdast → hast → html; raw HTML escaped (none here). Unwrap the <p> wrapper so
  // the description is inline text + links, not a block paragraph.
  const summaryHtml = toHtml(toHast(descRoot))
    .replace(/^<p>/, '')
    .replace(/<\/p>\s*$/, '');

  const metrics = repo && cache ? cache.repos[repo] : undefined;

  return {
    name,
    url,
    repo,
    summary,
    summaryHtml,
    stars: metrics?.stars ?? null,
    pushedAt: metrics?.pushedAt ?? null,
    archived: metrics?.archived ?? null,
  };
}

// ---------------------------------------------------------------------------
// Main export
// ---------------------------------------------------------------------------

/**
 * Build the awesome-lists.json model from AwesomeLists.md and an optional
 * GitHub-metrics cache. Groups follow the `##` headings (in document order);
 * each group's bullet list becomes its items.
 */
export function buildAwesomeListsModel(
  path: string = AWESOME_PATH,
  cache: AwesomeCache | null = loadAwesomeCache(),
): AwesomeLists {
  const root: Root = parseFile(path);
  // `/awesome-lists/` renders the card groups only: its own page shell writes
  // the intro prose, and nothing reads the title/lede this parser extracts, so
  // prose before the first `##` is deliberate GitHub-only content.
  assertRenderableShape(root, basename(path), { rendersLede: false });
  const { title, lead } = titleAndLead(root);

  const groups = sectionsAfter(root, 2).map((section) => {
    const items: AwesomeListItem[] = [];
    for (const node of section.nodes) {
      if (node.type !== 'list') continue;
      visit(node, 'listItem', (li: ListItem) => {
        const item = itemFromListItem(li, cache);
        if (item) items.push(item);
      });
    }
    return { label: section.heading.trim(), items };
  });

  return AwesomeListsSchema.parse({
    title,
    lead,
    groups,
    generatedAt: cache?.generatedAt ?? null,
  });
}
