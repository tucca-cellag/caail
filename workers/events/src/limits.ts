/**
 * Constants the handler enforces and its tests need to read.
 *
 * They live here rather than as exports of index.ts because workerd treats
 * every named export of a Worker's main module as a handler or entrypoint
 * class, and refuses to load a module that exports anything else: a number
 * exported from index.ts fails with "Incorrect type for map entry ... not of
 * type 'function or ExportedHandler'". The vitest suite runs the module in
 * Node, which has no such rule, so it would pass there and fail where the
 * Worker is loaded. index.test.ts holds the main module to the rule.
 *
 * What is NOT here: how much of a link an event carries. Both ends cut a click's
 * URL and domain to one pair of lengths, so that pair is one module both import
 * (site/src/lib/link-limits.ts) rather than a copy on each side.
 */

/**
 * Largest request body read, in bytes: over three times the largest event
 * stored whole (an outbound click at MAX_LINK_URL_CHARS and
 * MAX_LINK_DOMAIN_CHARS), which index.test.ts checks against the client's own
 * envelope. The site cuts a click's URL and domain to those lengths before
 * sending, so a real click always fits; only a post built by hand can pass this,
 * and it is refused with 413.
 */
export const MAX_BODY_BYTES = 8 * 1024;

/**
 * Most chunks a body may arrive in. A body inside MAX_BODY_BYTES reaches it
 * only by averaging 8 bytes a chunk or less; a beacon is sent in one write, so
 * only a caller padding with empty or tiny chunks gets near it.
 */
export const MAX_BODY_CHUNKS = MAX_BODY_BYTES / 8;

/**
 * How long a body may take to arrive in full. A beacon body is a few kilobytes
 * sent in one write, so 10 s is ample even on a slow mobile link.
 */
export const BODY_READ_DEADLINE_MS = 10_000;
