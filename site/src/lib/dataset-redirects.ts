/**
 * dataset-redirects.ts: the old dataset routes the class pages replaced, and the page each redirects to
 * (tucca-cellag/caail-planning#907).
 *
 * `/datasets/cow/` goes to `/datasets/mammals/?species=cow`, keeping the `#fragment` and any other
 * query parameter. Astro's own `redirects` (astro.config.mjs) cannot do that: it emits a meta refresh,
 * which drops the fragment, and old links into a section of a species page are common. So
 * `src/pages/datasets/[old]/index.html.ts` serves the document below at each old route, a script that
 * reads the address, with a meta refresh for a browser that runs none. It is an endpoint and not a page,
 * which keeps them out of the sitemap.
 *
 * Under `pnpm dev` an old route answers only at `/datasets/<old>/index.html`, and `/datasets/<old>/` is a
 * 404: the dev server does not serve an endpoint's `index.html` at its directory, as the build, `pnpm
 * preview` and GitHub Pages do (seen 2026-12-01, Astro 6.4.8). So try a redirect in a build, where the
 * e2e suite runs them, not in dev.
 *
 * `dataset-redirects.test.ts` checks each target against the pages, the species vocabulary and the
 * headings, and runs the script.
 */

import { SPECIES_PARAM } from './species-filter';

export interface DatasetRedirect {
  /** the route segment of the class page */
  page: string;
  /** the species the page opens filtered to; null where the old page was the whole class */
  species: string | null;
  /** headings whose id changed in the move, old id to new; every other fragment is kept as it is */
  fragments?: Readonly<Record<string, string>>;
}

const MEAT_QUALITY = 'postmortem-proteome--meat-quality-omics';

/** Old route segment to where it goes. */
export const DATASET_REDIRECTS: Readonly<Record<string, DatasetRedirect>> = {
  chicken: { page: 'birds', species: 'chicken' },
  cow: { page: 'mammals', species: 'cow', fragments: { [MEAT_QUALITY]: `cattle-${MEAT_QUALITY}` } },
  crustacean: { page: 'crustaceans', species: null },
  duck: { page: 'birds', species: 'duck' },
  goat: { page: 'mammals', species: 'goat' },
  mollusk: { page: 'molluscs', species: null },
  pig: { page: 'mammals', species: 'pig', fragments: { [MEAT_QUALITY]: `pig-${MEAT_QUALITY}` } },
  sheep: { page: 'mammals', species: 'sheep', fragments: { [MEAT_QUALITY]: `sheep-${MEAT_QUALITY}` } },
  turkey: { page: 'birds', species: 'turkey' },
};

/**
 * Curated entries the regroup moved to another dataset page while their old page stayed, by the old page's route
 * segment and each id a link can name the entry by, to the route segment of the page the entry is on now. An entry
 * has two such ids: its heading's, and its card's anchor (`ds-…`), which `api/datasets.json` serves and the topics
 * hub and the ask Worker link to. The old page is still served, so no route can send its links on:
 * `movedEntryTarget` does it in the browser, run by DataTableViews.astro on every page, for an address whose
 * fragment names a moved entry. A move keeps the heading and the anchor, so both ids are the same on the new page;
 * `dataset-redirects.test.ts` checks each is there and gone from the old one, and that both of an entry's are here.
 */
export const MOVED_ENTRIES: Readonly<Record<string, Readonly<Record<string, string>>>> = {
  humanreference: { 'mouse-genecorpus-20m': 'murinereference', 'ds-mouse-genecorpus-20m': 'murinereference' },
};

/**
 * Where an address goes when it is a dataset page and its fragment names an entry that moved off that page
 * (`MOVED_ENTRIES`): the entry's page now, with the query and fragment kept. Null for every other address.
 * `base` is the site's base with no trailing slash, as the old-route script takes it.
 */
export function movedEntryTarget(at: { pathname: string; search: string; hash: string }, base: string): string | null {
  const prefix = `${base}/datasets/`;
  if (!at.pathname.startsWith(prefix)) return null;
  // A page is served at its directory and at its `index.html` (Pages, `pnpm preview`), so both name it.
  const page = at.pathname.slice(prefix.length).replace(/\/(index\.html)?$/, '');
  const moved = Object.hasOwn(MOVED_ENTRIES, page) ? MOVED_ENTRIES[page]! : {};
  let id: string;
  try { id = decodeURIComponent(at.hash.slice(1)); } catch { return null; }
  return Object.hasOwn(moved, id) ? `${prefix}${moved[id]}/${at.search}${at.hash}` : null;
}

/** What the script runs on: `to` is the page's path, under the site's base. */
interface ScriptInput {
  to: string;
  param: string;
  species: string | null;
  fragments: Readonly<Record<string, string>>;
}

/** The script, a function of the address. A string and not a function, so a bundler cannot rewrite it. */
const SCRIPT = `(function (r) {
  var params = new URLSearchParams(location.search);
  if (r.species) params.set(r.param, r.species);
  var query = params.toString();
  var id = location.hash.slice(1);
  try { id = decodeURIComponent(id); } catch (e) { /* a malformed escape: match the fragment as written */ }
  var hash = Object.prototype.hasOwnProperty.call(r.fragments, id) ? '#' + r.fragments[id] : location.hash;
  location.replace(r.to + (query ? '?' + query : '') + hash);
})`;

/** The script of one redirect, with its data in place. `<` is escaped so no value can end the element. */
export function redirectScript(redirect: DatasetRedirect, base: string): string {
  const input: ScriptInput = {
    to: `${base}/datasets/${redirect.page}/`,
    param: SPECIES_PARAM,
    species: redirect.species,
    fragments: redirect.fragments ?? {},
  };
  return `${SCRIPT}(${JSON.stringify(input).replace(/</g, '\\u003c')});`;
}

/** The document served at an old route. */
export function redirectDocument(redirect: DatasetRedirect, base: string, origin: string): string {
  const path = `${base}/datasets/${redirect.page}/`;
  const target = redirect.species ? `${path}?${new URLSearchParams({ [SPECIES_PARAM]: redirect.species })}` : path;
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<title>This datasets page has moved</title>
<meta name="robots" content="noindex">
<link rel="canonical" href="${origin}${path}">
<script>${redirectScript(redirect, base)}</script>
<noscript><meta http-equiv="refresh" content="0;url=${target}"></noscript>
</head>
<body>
<p>This page has moved to <a href="${target}">${target}</a>.</p>
</body>
</html>
`;
}
