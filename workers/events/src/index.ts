/**
 * CAAIL events collector.
 *
 * Receives the two usage events the site emits (site searches and outbound
 * resource clicks) and writes them to Workers Analytics Engine. It exists so
 * those events can collect without a cookie: the alternatives we would otherwise
 * reach for, GA4 and GTM, both set first-party cookies, which under ePrivacy
 * requires consent, and a consent banner is a high price for two counters on a
 * reference library.
 *
 * Deliberately minimal. It stores no identifier, sets no cookie, and writes no
 * part of the client IP address to the dataset. The address is read once per
 * request, as the rate limiter's counter key, and is neither stored nor
 * recoverable from what the dataset holds. Analytics Engine's own sampling is
 * the only aggregation applied.
 *
 * What it accepts is documented for readers in site/src/content/docs/privacy.mdx.
 * Keep the two in step: a field added here that is not described there is an
 * undisclosed collection.
 */

import { BODY_READ_DEADLINE_MS, MAX_BODY_BYTES, MAX_BODY_CHUNKS } from './limits.ts';
// The site's own rules, imported rather than copied, so each has one
// implementation across the trust boundary rather than two held equal by a test
// (tucca-cellag/caail-planning#157). Each is a pure module with no imports of its
// own, and `pnpm run typecheck` is what keeps it so: see each module's header.
import { MAX_LINK_DOMAIN_CHARS, MAX_LINK_URL_CHARS } from '../../../site/src/lib/link-limits.ts';
import { normalizeQuery } from '../../../site/src/lib/search-query.ts';
// The Workers' own rule, shared with workers/ask: one key means one cap.
import { limitKey } from '../../shared/src/rate-limit.ts';

export interface Env {
  /** Workers Analytics Engine dataset binding. */
  EVENTS: { writeDataPoint: (point: AnalyticsEnginePoint) => void };
  /** Exact origin allowed to post, e.g. https://caail.tufts.edu */
  ALLOWED_ORIGIN: string;
  /**
   * Cloudflare rate limiting binding, configured in wrangler.toml. Typed
   * structurally rather than with the `RateLimit` type from
   * @cloudflare/workers-types, for the same reason as {@link AnalyticsEnginePoint}:
   * this module needs no ambient platform types, and the surface it uses is one
   * method.
   */
  RATE_LIMITER: { limit: (options: { key: string }) => Promise<{ success: boolean }> };
}

interface AnalyticsEnginePoint {
  blobs?: string[];
  doubles?: number[];
  indexes?: string[];
}

/** The only event names we store. Anything else is dropped without comment. */
const ALLOWED_EVENTS = new Set(['search', 'outbound_click']);

/** A body read to the end, or why it was not. */
type BodyRead = { text: string } | { refused: 'too_large' | 'timed_out' };

/**
 * The reader's next chunk, or 'timed_out' if `signal` aborts first.
 *
 * The abort listener is removed as soon as the read settles, so a read loop
 * holds one listener at a time however many chunks it takes. A read still
 * pending when the signal aborts is left to the caller to cancel; whatever it
 * settles to afterwards is ignored.
 */
function nextChunk(
  reader: ReadableStreamDefaultReader<Uint8Array>,
  signal: AbortSignal,
): Promise<ReadableStreamReadResult<Uint8Array> | 'timed_out'> {
  return new Promise((resolve, reject) => {
    if (signal.aborted) return resolve('timed_out');
    const onAbort = () => resolve('timed_out');
    signal.addEventListener('abort', onAbort, { once: true });
    reader
      .read()
      .then(resolve, reject)
      .finally(() => signal.removeEventListener('abort', onAbort));
  });
}

/**
 * The request body as text, or why it was refused: past MAX_BODY_BYTES, past
 * MAX_BODY_CHUNKS, or not finished within BODY_READ_DEADLINE_MS.
 *
 * Counted as it arrives rather than buffered and measured afterwards, because
 * buffering it is the cost the limit exists to bound. The caller has already
 * refused a declared `Content-Length` over the limit, but that header is absent
 * on a chunked request and nothing obliges a caller to state it truthfully, so
 * this count is the bound that holds; the header check only saves reading a
 * body that admits up front it is too large.
 *
 * Bytes alone do not bound the loop: an empty chunk adds none, so a stream of
 * them would be read until the deadline. The chunk count bounds that.
 *
 * The deadline covers the whole read, not each chunk, so a caller trickling a
 * byte at a time cannot hold the request open by staying just inside it.
 *
 * Every refusal, and a read that fails, cancels the rest of the body without
 * awaiting the cancel: the rest is unwanted, and a cancel that stalls or
 * rejects must not hold back or change the answer.
 */
async function readBodyCapped(request: Request): Promise<BodyRead> {
  if (!request.body) return { text: '' };
  const reader = request.body.getReader();
  const cancelRest = () => void reader.cancel().catch(() => {});
  const deadline = new AbortController();
  const timer = setTimeout(() => deadline.abort(), BODY_READ_DEADLINE_MS);
  try {
    const decoder = new TextDecoder();
    let text = '';
    let bytes = 0;
    for (let chunks = 1; ; chunks++) {
      const next = await nextChunk(reader, deadline.signal);
      if (next === 'timed_out') {
        cancelRest();
        return { refused: 'timed_out' };
      }
      if (next.done) return { text: text + decoder.decode() };
      bytes += next.value.byteLength;
      if (bytes > MAX_BODY_BYTES || chunks > MAX_BODY_CHUNKS) {
        cancelRest();
        return { refused: 'too_large' };
      }
      text += decoder.decode(next.value, { stream: true });
    }
  } catch (error) {
    // The read itself failed: the client went away mid-upload, or sent a
    // broken one. Release the rest as a refusal does, then let the caller
    // answer it.
    cancelRest();
    throw error;
  } finally {
    clearTimeout(timer);
  }
}

const corsHeaders = (origin: string) => ({
  'Access-Control-Allow-Origin': origin,
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type',
  'Access-Control-Max-Age': '86400',
});

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const cors = corsHeaders(env.ALLOWED_ORIGIN);

    if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers: cors });
    if (request.method !== 'POST') return new Response('method not allowed', { status: 405, headers: cors });

    // Bound the volume one caller can contribute.
    //
    // Everything below this line bounds the *content* of a data point: the event
    // name must be in an enum, the resource kind must be in an enum, the search
    // term is re-redacted, the strings are truncated. None of that bounds how
    // many points a caller can add, and an aggregate anyone can move at will
    // measures nothing, which would defeat the only reason this endpoint exists
    // in place of a cookie-setting vendor tag.
    //
    // First of the POST checks, so every path that gets this far is charged: the
    // body is not read yet (a refused caller cannot make us buffer a megabyte of
    // JSON), a rejected Origin is charged, and so is an unrecognised event name.
    // A dropped event still consumed a request, and any path left uncharged is a
    // free channel.
    //
    // No try/catch. If the binding is missing or the limiter throws, this
    // handler 500s and writes nothing, which is the correct direction to fail:
    // a lost data point is recoverable, a polluted dataset is not.
    const { success } = await env.RATE_LIMITER.limit({ key: limitKey(request) });
    if (!success) {
      return new Response('too many requests', { status: 429, headers: cors });
    }

    // Reject cross-site posts. Not a security boundary (Origin is spoofable off
    // a browser) but it keeps casual noise out of the dataset.
    const origin = request.headers.get('Origin');
    if (origin && origin !== env.ALLOWED_ORIGIN) {
      return new Response('forbidden', { status: 403, headers: cors });
    }

    // Bound what one request can make this isolate hold. The rate limit above
    // admits a caller's first requests whatever their size, so without this a
    // single large post is read whole into memory before anything looks at it.
    // Only a plain run of digits counts as a declared length: `Number` would
    // also read '1e5', '0x3000' and 'Infinity'. Anything else is ignored and
    // the count in readBodyCapped, which does not depend on it, applies.
    const declared = request.headers.get('Content-Length');
    if (declared !== null && /^\d+$/.test(declared) && Number(declared) > MAX_BODY_BYTES) {
      return new Response('payload too large', { status: 413, headers: cors });
    }

    let body: { name?: unknown; props?: unknown };
    try {
      const read = await readBodyCapped(request);
      if ('refused' in read) {
        // A body that never finished is the caller's failure, so not a 5xx,
        // which would read in metrics as the collector failing. Nor a 408:
        // Chromium may resend a request answered 408 on a reused keep-alive
        // connection, which would charge a slow beacon twice.
        return read.refused === 'too_large'
          ? new Response('payload too large', { status: 413, headers: cors })
          : new Response('request body timed out', { status: 400, headers: cors });
      }
      const parsed: unknown = JSON.parse(read.text);
      // `JSON.parse` accepts bare literals, so a body of `null` parses fine and
      // then throws on the first property access — outside this catch. Reject
      // anything that is not an object here rather than downstream.
      if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
        return new Response('bad request', { status: 400, headers: cors });
      }
      body = parsed as { name?: unknown; props?: unknown };
    } catch {
      return new Response('bad request', { status: 400, headers: cors });
    }

    const name = typeof body.name === 'string' ? body.name : '';
    if (!ALLOWED_EVENTS.has(name)) {
      // 204 rather than 400: a rejected event is not the caller's problem to
      // fix, and the client is fire-and-forget so it will never read this.
      return new Response(null, { status: 204, headers: cors });
    }

    const props = (body.props ?? {}) as Record<string, unknown>;

    if (name === 'search') {
      const term = typeof props.search_term === 'string' ? normalizeQuery(props.search_term) : null;
      if (!term) return new Response(null, { status: 204, headers: cors });
      const count = Number(props.result_count);
      env.EVENTS.writeDataPoint({
        indexes: ['search'],
        blobs: ['search', term],
        doubles: [Number.isFinite(count) ? count : -1],
      });
    } else {
      // Constrained to the enum for the same reason the search term is
      // re-redacted here: anyone can post directly, and an unbounded string
      // would let a caller write arbitrary values into the dataset.
      const raw = props.resource_kind;
      const kind = raw === 'doi' || raw === 'repo' ? raw : 'external';
      const domain = typeof props.link_domain === 'string' ? props.link_domain.slice(0, MAX_LINK_DOMAIN_CHARS) : '';
      const url = typeof props.link_url === 'string' ? props.link_url.slice(0, MAX_LINK_URL_CHARS) : '';
      env.EVENTS.writeDataPoint({
        indexes: ['outbound_click'],
        blobs: ['outbound_click', kind, domain, url],
        doubles: [1],
      });
    }

    return new Response(null, { status: 204, headers: cors });
  },
};
