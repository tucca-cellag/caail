/**
 * doi-shape.ts: the shape of a bare DOI, in a module that imports nothing.
 *
 * doi-relation.ts reads it from here and passes it on to its own importers. The agent API's
 * schemas (types.ts) read it from here too: site pages load types.ts as well as the parser does,
 * and doi-relation.ts would bring node:fs and the citation code with it for one regex.
 */

/**
 * The shape of a bare DOI: `10.`, a registrant (dotted subdivisions allowed, as in
 * `10.1000.1`), `/`, a suffix. The parser and db:check share it. `src/lib/report-compose.ts`
 * still keeps an older regex of its own, tracked in tucca-cellag/caail-planning#173.
 */
export const DOI_SHAPE = /^10\.\d{4,9}(?:\.\d+)*\/\S+$/;
