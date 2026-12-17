/**
 * Where the site deploys, where its repository lives, and the addresses it used to
 * deploy at. `astro.config.mjs` reads `site` and `base` from here, and so does
 * anything else that needs an absolute URL (the agent API), so the two cannot
 * disagree. Also the Google Search Console verification tokens the page head
 * carries. Pure: no imports, safe for the parser and the config.
 */

/** The deployed origin (no trailing slash). */
export const SITE_ORIGIN = 'https://caail.tufts.edu';

/**
 * The path the site is served under (no trailing slash). Empty at a domain root:
 * `'/'` would break the contract, since code builds `${SITE_BASE}/favicon.ico`.
 */
export const SITE_BASE = '';

/** Origin + base, with a trailing slash: the site root as an absolute URL. */
export const SITE_URL = `${SITE_ORIGIN}${SITE_BASE}/`;

// ---------------------------------------------------------------------------
// The repository's coordinates
// ---------------------------------------------------------------------------

/**
 * The GitHub repository, as `owner/name`. Every other coordinate below is built
 * from it, so a rename or a transfer is one edit here.
 *
 * These were hand-typed in a dozen places until
 * tucca-cellag/caail-planning#373: the blob base, the raw mirror in the OpenAPI
 * description, the setup tabs' raw base, and the repository links in the hero,
 * the footer and the changelog link. A rename would have updated some and left
 * the rest stale with nothing failing, which is what the site-config sweep in
 * `site-config.test.ts` now refuses.
 */
export const REPO_SLUG = 'tucca-cellag/caail';

/**
 * The branch the repository serves files from. `blob/`, `tree/`, `commits/` and
 * the raw mirror all name it, so it is one value rather than four spellings of
 * "main".
 */
export const REPO_BRANCH = 'main';

/** The repository's canonical home (no trailing slash). */
export const REPO_URL = `https://github.com/${REPO_SLUG}`;

/** Where a repository FILE is shown, as `${REPO_BLOB_BASE}/<repo-relative-path>`. */
export const REPO_BLOB_BASE = `${REPO_URL}/blob/${REPO_BRANCH}`;

/** Where a repository DIRECTORY is shown, the `tree/` sibling of the blob base. */
export const REPO_TREE_BASE = `${REPO_URL}/tree/${REPO_BRANCH}`;

/** The repository's commit history, which the homepage links as a changelog. */
export const REPO_COMMITS_URL = `${REPO_URL}/commits/${REPO_BRANCH}`;

/** The repository's issue tracker, where the footer sends a reader for help. */
export const REPO_ISSUES_URL = `${REPO_URL}/issues`;

/**
 * The repository on GitHub's REST API, a third host that names the slug. The
 * agent API points at its `commits` collection as the source of the momentum
 * figures, so a reader can recompute them.
 */
export const REPO_API_URL = `https://api.github.com/repos/${REPO_SLUG}`;

/**
 * Where a repository's files are served as bytes rather than as pages, for any
 * `owner/name`. It takes a slug because one caller does not know it at build
 * time: `rawApiBase` in `src/lib/agent-api-guide.ts` derives the mirror from the
 * repository URL the served manifest states, so that an agent reading the API
 * gets a base built from what the API says rather than from this file. It takes
 * a ref for the same kind of reason: `frozenOpenApi` in
 * `scripts/parser/frozen-api.ts` builds the mirror of a frozen **tag**, which is
 * by definition not this branch. The host is written once, here, and the branch
 * is the default.
 */
export function repoRawBase(slug: string, ref: string = REPO_BRANCH): string {
  return `https://raw.githubusercontent.com/${slug}/${ref}`;
}

/**
 * This repository's raw base, which is how the agent API's mirror and the install
 * instructions fetch committed files. No trailing slash: a caller appends
 * `/<repo-relative-path>`.
 */
export const REPO_RAW_BASE = repoRawBase(REPO_SLUG);

/**
 * A User-Agent for a script that calls an outside API on the corpus' behalf,
 * naming the client and the repository and nothing else. **Never add a contact
 * address here**: `.claude/rules/request-identity.md` keeps Benji's address out
 * of every request but the services approved for it, and those take it as a
 * parameter (`mailto=`, `email=`) rather than in the User-Agent.
 */
export function repoUserAgent(client: string): string {
  return `${client} (${REPO_URL})`;
}

/**
 * Where the site used to deploy. After a move, a leftover copy of a retired value
 * is the thing to catch, and a check against the current value alone cannot see
 * it: at a domain root the current base is empty, so every root-relative path is
 * "inside" it and a stale `/caail/` link would pass. Read by the site-config sweep
 * and by the agent API's href guard. Append on every move; never remove an entry.
 */
export const RETIRED_ORIGINS: readonly string[] = ['https://tucca-cellag.github.io'];
export const RETIRED_BASES: readonly string[] = ['/caail'];

/**
 * Whether a root-relative path lies under `base`: the base itself, or the base
 * followed by `/`, `?` or `#`. A bare prefix test would also accept `/caailx`, and
 * testing for `${base}/` alone misses `/caail?t=x` and `/caail#matrix`.
 */
export function isUnderBase(path: string, base: string): boolean {
  return path.startsWith(base) && (path.length === base.length || '/?#'.includes(path[base.length]));
}

/**
 * Google Search Console verification tokens, one meta tag each (astro.config.mjs
 * emits them). Each entry's comment says which account it belongs to.
 *
 * For the tag method Search Console reads "the page to which a non-logged-in user is
 * redirected when visiting the URL that defines your property". Google states its
 * rule against following redirects to another domain for the HTML-file method, and
 * recommends the tag method for a site that redirects all its traffic elsewhere. So
 * the old address's property is probably still verified through the redirect to this
 * site; that is inferred, not stated, so confirm it in Search Console before relying
 * on it.
 *
 * Google documents a tag only as tied to its user, so for a new property or account
 * use the token Search Console shows rather than assuming an existing one carries over.
 *
 * Before removing the setup account's entry, check that account's properties in
 * Search Console: it verified the old address and may verify others.
 */
export const SEARCH_CONSOLE_TOKENS: readonly string[] = [
  'EfjIjiDvU1wMiT-AY61WMslZGzJz5ey4xNqy1ihVgO0', // the account that holds the https://caail.tufts.edu/ URL-prefix property
  'p-AzN61G83Y9JI-9Y_7EmzsfcXDpNbnQto3Wmc3w0NQ', // the setup account, which verified the old address
];
