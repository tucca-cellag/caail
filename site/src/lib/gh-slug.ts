/**
 * GitHub's heading slug, which is also what Starlight generates for the rendered
 * Taxonomy.md page: lowercase, drop everything that isn't word/space/hyphen, then
 * spaces to hyphens. Dropping a character between two spaces collapses to a double
 * hyphen, which is why "AI Tooling / Methodology" becomes `ai-tooling--methodology`
 * and "Bioprocess & Scale-Up" becomes `bioprocess--scale-up`.
 *
 * It lives in a module of its own because the ask Worker needs it, to anchor a
 * taxonomy term in an answer's link, and could not reach it: it used to sit in
 * axis-links.ts, which evaluates `import.meta.env` at module scope, so a Worker
 * importing it would throw on load. The Worker carried a copy named
 * `taxonomySlug`, held to this one by a parity test, until
 * tucca-cellag/caail-planning#157.
 *
 * Pure: no imports. The ask Worker bundles this file, so it must stay that way.
 * `pnpm --dir workers/ask run typecheck` is what holds it to that: the Worker's tsconfig
 * carries no Vite client types, so an `import.meta.env` read or a DOM-only global
 * added here is a type error in this file, in CI's `worker` job. What that does
 * NOT catch is an import of a package that happens to resolve from the site's
 * node_modules, which would bundle into the Worker and work; nothing checks for
 * that.
 */
export const ghSlug = (s: string): string =>
  s.toLowerCase().replace(/[^\w\s-]/g, '').replace(/ /g, '-');
