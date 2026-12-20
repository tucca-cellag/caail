/**
 * A stable DOM anchor for one field-report edition, derived from its frozen
 * `report:` id. The id contains a colon; sanitising it keeps the in-page
 * "superseded by" links and card ids free of CSS-selector edge cases.
 *
 * In a module of its own because the ask Worker links an edition's card and so
 * needs this rule, and could not reach it: it used to sit in report-groups.ts,
 * which imports the generated `reports.json`, and that file is gitignored, so a
 * Worker importing it would not even bundle on a clean checkout. The Worker
 * carried a copy, held to this one by a parity test, until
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
export function editionAnchor(id: string): string {
  return id.replace(/[^a-z0-9]+/gi, '-');
}
