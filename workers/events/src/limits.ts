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
 */

/** Over 3x the largest event stored whole (a 2048-char URL, a 253-char domain, ~120 bytes of envelope). */
export const MAX_BODY_BYTES = 8 * 1024;
