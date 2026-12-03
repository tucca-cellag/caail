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

/** Longest outbound-click URL stored; a longer one is truncated to this. */
export const MAX_LINK_URL_CHARS = 2048;

/** Longest outbound-click domain stored: the longest a DNS name can be written. */
export const MAX_LINK_DOMAIN_CHARS = 253;

/**
 * Largest request body read, in bytes: over three times the largest event
 * stored whole (an outbound click at both lengths above), which index.test.ts
 * checks against the client's own envelope. A click whose URL pushes its body
 * past this is refused with 413 rather than stored truncated; the outbound
 * links the site publishes come from the curated Markdown and are far shorter.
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
