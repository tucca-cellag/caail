/**
 * How much of an outbound link an event carries.
 *
 * One pair of lengths, read by both ends of the outbound-click event: the site
 * cuts a click's URL and domain to these before sending (analytics.ts), and the
 * events collector cuts again on arrival, because a post built by hand need not
 * have been cut at all (workers/events/src/index.ts). The collector's body
 * ceiling (MAX_BODY_BYTES in workers/events/src/limits.ts) is sized for an event
 * at these two lengths, which is why cutting here is what lets a real click on a
 * long link (a prefilled issue link can run to kilobytes) be recorded truncated
 * rather than refused.
 *
 * Until tucca-cellag/caail-planning#157 each side had its own pair and an
 * equality assertion held them together, on the stated ground that the site
 * could not import the Worker's copy "without pulling Worker code into the site
 * bundle". That is answered by a module neither side owns: this one is pure
 * site-side configuration, and the Worker reads it.
 *
 * Pure: no imports. The events Worker bundles this file, so it must stay that way.
 * `pnpm --dir workers/events run typecheck` is what holds it to that: the Worker's tsconfig
 * carries no Vite client types, so an `import.meta.env` read or a DOM-only global
 * added here is a type error in this file, in CI's `worker` job. What that does
 * NOT catch is an import of a package that happens to resolve from the site's
 * node_modules, which would bundle into the Worker and work; nothing checks for
 * that.
 */

/** Longest outbound-click URL stored; a longer one is truncated to this. */
export const MAX_LINK_URL_CHARS = 2048;

/** Longest outbound-click domain stored: the longest a DNS name can be written. */
export const MAX_LINK_DOMAIN_CHARS = 253;
