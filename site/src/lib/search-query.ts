/**
 * The search-query redaction rule: what a recorded search term may be, and what
 * is dropped instead of recorded.
 *
 * A search box is the one place a visitor types free text, so this is the only
 * user-authored data CAAIL collects, and it gets the tightest handling in the
 * codebase. The rule has to hold on BOTH sides of a trust boundary: the site
 * applies it before sending (src/components/Analytics.astro), and the events
 * collector applies it again on arrival, because anyone can post to that
 * endpoint directly and the client is not a trust boundary.
 *
 * It lives here, in its own module, so there is one implementation rather than
 * two held together by a test. Until tucca-cellag/caail-planning#157 the Worker
 * carried a copy of this function and of both constants, and a differential
 * test over a shared corpus was what kept them equal. That corpus is now the
 * unit test beside this module (search-query.test.ts), where it still pins each
 * constant at its boundary; what it no longer has to do is compare two copies.
 *
 * Pure: no imports. The events Worker (workers/events/src/index.ts) bundles this
 * file, so it must stay that way.
 * `pnpm --dir workers/events run typecheck` is what holds it to that: the Worker's tsconfig
 * carries no Vite client types, so an `import.meta.env` read or a DOM-only global
 * added here is a type error in this file, in CI's `worker` job. What that does
 * NOT catch is an import of a package that happens to resolve from the site's
 * node_modules, which would bundle into the Worker and work; nothing checks for
 * that.
 */

/** Longest search query we will record. Long strings are pasted text, not queries. */
export const MAX_QUERY_LEN = 80;

/** Digits in a letterless query before we treat it as an identifier and drop it. */
export const MIN_BARE_ID_DIGITS = 7;

/**
 * Normalise a search query for recording, or null when it should not be
 * recorded at all.
 *
 * We drop anything holding an `@` (pasted addresses), anything long enough to be
 * pasted prose rather than a query, and anything mostly digits (an ID or phone
 * number). Callers additionally record a term once, on settle, rather than per
 * keystroke.
 */
export function normalizeQuery(raw: string): string | null {
  const q = raw.trim().replace(/\s+/g, ' ').toLowerCase();
  if (q.length < 2) return null;
  if (q.length > MAX_QUERY_LEN) return null;
  if (q.includes('@')) return null;
  // Reject identifier-shaped input: digits with no letters anywhere, long
  // enough to be a phone number or an SSN. An earlier "mostly digits" rule
  // dropped `gse123456` and `10.1038/s41586` too, which are precisely the
  // queries this corpus most needs to hear about. Accessions and DOIs carry
  // letters; phone numbers do not.
  const alnum = q.replace(/[^a-z0-9]/g, '');
  if (!/[a-z]/.test(alnum) && (alnum.match(/\d/g) ?? []).length >= MIN_BARE_ID_DIGITS) return null;
  return q;
}
