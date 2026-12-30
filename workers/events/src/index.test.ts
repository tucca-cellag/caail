/**
 * Tests for the events collector Worker.
 *
 * These run inside the site's vitest project (see site/vitest.config.ts) rather
 * than a second npm project of their own, because a second test runner and a
 * second CI job is how a suite ends up not running at all.
 *
 * The Worker is index.ts, the constants in limits.ts, and three pure modules it
 * imports rather than copies: the site's search redaction and link lengths, and
 * the rate-limit key it shares with workers/ask. No package dependencies.
 * What it uses of the platform, and so what this suite depends
 * on, is `Request`/`Response`, a body's `ReadableStream` reader and its
 * `cancel`, `TextDecoder` in streaming mode, `AbortController`, and timers, all
 * native in Node 22. The stream, cancel and deadline behaviour below is
 * therefore verified on Node's implementations of `Request` and streams, not
 * on workerd's. The checks against workerd itself (that the bundled Worker
 * loads, and how it answers a normal, an oversized and a never-finishing body)
 * are run by hand outside this suite, which has no workerd in it.
 */

import { readFileSync } from 'node:fs';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { outboundClickProps, outboundEvent, resolveSink } from '../../../site/src/lib/analytics.ts';
import { MAX_LINK_DOMAIN_CHARS, MAX_LINK_URL_CHARS } from '../../../site/src/lib/link-limits.ts';
import * as mainModule from './index.ts';
import worker, { type Env } from './index.ts';
import { BODY_READ_DEADLINE_MS, MAX_BODY_BYTES, MAX_BODY_CHUNKS } from './limits.ts';

const ORIGIN = 'https://caail.tufts.edu';

interface Recorder {
  env: Env;
  /** Points handed to Analytics Engine, in order. */
  written: { blobs?: string[]; doubles?: number[]; indexes?: string[] }[];
  /** Keys the handler passed to the rate limiter, in order. */
  limitKeys: string[];
}

/** An Env whose two bindings record what the handler did to them. */
function recorder({ allow = true }: { allow?: boolean } = {}): Recorder {
  const written: Recorder['written'] = [];
  const limitKeys: string[] = [];
  return {
    written,
    limitKeys,
    env: {
      EVENTS: { writeDataPoint: (point) => void written.push(point) },
      ALLOWED_ORIGIN: ORIGIN,
      RATE_LIMITER: {
        limit: async ({ key }) => {
          limitKeys.push(key);
          return { success: allow };
        },
      },
    },
  };
}

/** A well-formed event post, so each test varies only the thing it is about. */
function post(body: unknown, headers: Record<string, string> = {}): Request {
  return new Request('https://events.example/', {
    method: 'POST',
    headers: { Origin: ORIGIN, ...headers },
    body: typeof body === 'string' ? body : JSON.stringify(body),
  });
}

const SEARCH = { name: 'search', props: { search_term: 'scaffolding', result_count: 12 } };

/**
 * `promise`'s value, or `late` if it has not settled within `ms` of real time.
 * The timer is cleared either way, so it never outlives the test that set it.
 */
async function within<T>(promise: Promise<T>, ms: number, late: string): Promise<T | string> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const lateBy = new Promise<string>((resolve) => {
    timer = setTimeout(() => resolve(late), ms);
  });
  try {
    return await Promise.race([promise, lateBy]);
  } finally {
    clearTimeout(timer);
  }
}

describe('rate limiting', () => {
  it('writes the event when the limiter allows the request', async () => {
    const spy = recorder({ allow: true });
    const res = await worker.fetch(post(SEARCH), spy.env);

    expect(res.status).toBe(204);
    expect(spy.written).toHaveLength(1);
  });

  it('returns 429 and writes nothing when the limiter refuses', async () => {
    const spy = recorder({ allow: false });
    const res = await worker.fetch(post(SEARCH), spy.env);

    expect(res.status).toBe(429);
    expect(spy.written).toEqual([]);
  });

  it('answers a refused request with CORS headers, so the browser does not report an opaque failure', async () => {
    const spy = recorder({ allow: false });
    const res = await worker.fetch(post(SEARCH), spy.env);

    expect(res.headers.get('Access-Control-Allow-Origin')).toBe(ORIGIN);
  });

  it('keys the limit by the connecting IPv4 address, whole', async () => {
    const spy = recorder();
    await worker.fetch(post(SEARCH, { 'CF-Connecting-IP': '203.0.113.7' }), spy.env);

    expect(spy.limitKeys).toEqual(['203.0.113.7']);
  });

  it('gives two IPv4 addresses two buckets, even inside one /24', async () => {
    const spy = recorder();
    await worker.fetch(post(SEARCH, { 'CF-Connecting-IP': '203.0.113.7' }), spy.env);
    await worker.fetch(post(SEARCH, { 'CF-Connecting-IP': '203.0.113.8' }), spy.env);

    expect(new Set(spy.limitKeys).size).toBe(2);
  });

  // The finding that decides whether the cap is a control or a decoration: one
  // ordinary VM is handed a /64, so keying on the whole v6 address hands an
  // attacker 2^64 buckets for free and the limit means nothing.
  it('collapses an IPv6 /64 to one bucket', async () => {
    const spy = recorder();
    for (const ip of [
      '2001:db8:1234:5678::1',
      '2001:db8:1234:5678::2',
      '2001:db8:1234:5678:aaaa:bbbb:cccc:dddd',
    ]) {
      await worker.fetch(post(SEARCH, { 'CF-Connecting-IP': ip }), spy.env);
    }

    expect(new Set(spy.limitKeys).size).toBe(1);
  });

  it('still separates two different IPv6 /64s', async () => {
    const spy = recorder();
    await worker.fetch(post(SEARCH, { 'CF-Connecting-IP': '2001:db8:1234:5678::1' }), spy.env);
    await worker.fetch(post(SEARCH, { 'CF-Connecting-IP': '2001:db8:1234:9999::1' }), spy.env);

    expect(new Set(spy.limitKeys).size).toBe(2);
  });

  // `split(':').slice(0, 4)` passes the /64 test above and fails this one:
  // compressed and expanded spellings of one address truncate differently, so
  // an attacker gets a fresh bucket per spelling.
  it.each([
    ['2001:db8::1', '2001:0db8:0000:0000:0000:0000:0000:0001'],
    ['2001:DB8::1', '2001:db8::1'],
    ['::1', '0:0:0:0:0:0:0:1'],
    ['2001:db8:0:0::5', '2001:db8::5'],
  ])('keys %s and %s identically', async (a, b) => {
    const spy = recorder();
    await worker.fetch(post(SEARCH, { 'CF-Connecting-IP': a }), spy.env);
    await worker.fetch(post(SEARCH, { 'CF-Connecting-IP': b }), spy.env);

    expect(spy.limitKeys[0]).toBe(spy.limitKeys[1]);
  });

  // An IPv4 host written in IPv6 notation is counted as that host, which
  // tucca-cellag/caail-planning#157 fixed: its /64 is all zeros, so keyed by /64
  // alone every such caller shared ONE allowance and any one of them could spend
  // the whole cap. The edge sends IPv4 as a dotted quad, so whether this form
  // ever arrives is unverified and not verifiable from outside the edge; it is
  // fixed rather than left because a shared bucket biases the aggregate
  // downward invisibly, which is the failure the cap exists to prevent.
  it('gives two IPv4-mapped callers two buckets', async () => {
    const spy = recorder();
    await worker.fetch(post(SEARCH, { 'CF-Connecting-IP': '::ffff:203.0.113.7' }), spy.env);
    await worker.fetch(post(SEARCH, { 'CF-Connecting-IP': '::ffff:198.51.100.4' }), spy.env);

    expect(new Set(spy.limitKeys).size).toBe(2);
  });

  it('counts an IPv4 host in the same bucket however its address is spelled', async () => {
    const spy = recorder();
    for (const address of ['203.0.113.7', '::ffff:203.0.113.7', '::203.0.113.7', '0:0:0:0:0:ffff:203.0.113.7']) {
      await worker.fetch(post(SEARCH, { 'CF-Connecting-IP': address }), spy.env);
    }

    expect(spy.limitKeys).toEqual(Array(4).fill('203.0.113.7'));
  });

  // The exact key per address shape, so the doc comment on ipv6Prefix64 is
  // checked rather than asserted. A comment claiming behaviour with nothing
  // holding it to that is the defect the root CLAUDE.md ranks first, and an
  // earlier draft of that comment described an expansion step the code skips
  // for one of these inputs.
  it.each([
    // Every spelling of one /64 keys the same, which is the whole point.
    ['2001:db8:1234:5678:0000:0000:0000:0001', '2001:db8:1234:5678'],
    ['2001:db8:1234:5678::1', '2001:db8:1234:5678'],
    ['2001:0DB8:1234:5678::1', '2001:db8:1234:5678'],
    // Leading, trailing and whole-address compression.
    ['::1', '0:0:0:0'],
    ['::', '0:0:0:0'],
    ['2001:db8::', '2001:db8:0:0'],
    ['2001:db8:0:0:0:0:0:0', '2001:db8:0:0'],
    // A zone index rides in group 8 and is sliced off, so it cannot mint buckets.
    ['fe80::1%eth0', 'fe80:0:0:0'],
    ['fe80::1%eth1', 'fe80:0:0:0'],
    // Every spelling of one IPv4 host, including the uncompressed one, keys as
    // that host rather than sharing the all-zero /64 with the others.
    ['::ffff:203.0.113.7', '203.0.113.7'],
    ['::203.0.113.7', '203.0.113.7'],
    ['::ffff:0:203.0.113.7', '203.0.113.7'],
    ['0:0:0:0:0:ffff:203.0.113.7', '203.0.113.7'],
    // A genuine IPv6 address carrying an embedded quad still keys by its /64.
    // Keying it by the quad would SPLIT one /64 into a bucket per quad, which is
    // the bypass this whole function exists to close, so these two must agree.
    ['64:ff9b::203.0.113.7', '64:ff9b:0:0'],
    ['64:ff9b::198.51.100.4', '64:ff9b:0:0'],
    // A quad stands for TWO groups, so it has to be counted as two before the
    // elided zeros are filled in. Counted as one, these two spellings of the
    // same /64 keyed as 1:0:0:0 and 1:0:0:2, splitting it. Unreachable from
    // CF-Connecting-IP; pinned because the comment claims the invariant.
    ['1::2:3:4:5.6.7.8', '1:0:0:2'],
    ['1:0:0:2::5.6.7.8', '1:0:0:2'],
    // A non-canonical quad falls back to the /64: grouped with the zero prefix
    // rather than given a bucket of its own.
    ['::ffff:01.2.3.4', '0:0:0:0'],
    // Unreachable from CF-Connecting-IP. Pinned so the comment saying they key
    // oddly rather than dangerously stays honest, and so a future change to the
    // parser has to look at them.
    ['2001:db8', '2001:db8'],
    ['a::b::c', 'a::b::c'],
  ])('keys %s as %s', async (address, expected) => {
    const spy = recorder();
    await worker.fetch(post(SEARCH, { 'CF-Connecting-IP': address }), spy.env);

    expect(spy.limitKeys).toEqual([expected]);
  });

  it('puts every headerless caller in one shared bucket rather than exempting them', async () => {
    const spy = recorder();
    await worker.fetch(post(SEARCH), spy.env);
    await worker.fetch(post(SEARCH), spy.env);

    expect(spy.limitKeys).toEqual(['unknown', 'unknown']);
  });

  it('spends no budget on a preflight', async () => {
    const spy = recorder();
    const res = await worker.fetch(
      new Request('https://events.example/', { method: 'OPTIONS', headers: { Origin: ORIGIN } }),
      spy.env,
    );

    expect(res.status).toBe(204);
    expect(spy.limitKeys).toEqual([]);
  });

  it('spends no budget on a non-POST', async () => {
    const spy = recorder();
    const res = await worker.fetch(new Request('https://events.example/'), spy.env);

    expect(res.status).toBe(405);
    expect(spy.limitKeys).toEqual([]);
  });

  it('checks the limit before reading the body, so an oversized post is refused unparsed', async () => {
    const spy = recorder({ allow: false });
    const res = await worker.fetch(post('not json at all'), spy.env);

    // A 400 here would prove the body was parsed first.
    expect(res.status).toBe(429);
    expect(spy.limitKeys).toHaveLength(1);
  });

  it('charges a dropped event to the caller, so junk cannot be posted for free', async () => {
    const spy = recorder();
    const res = await worker.fetch(post({ name: 'not_an_event' }), spy.env);

    expect(res.status).toBe(204);
    expect(spy.written).toEqual([]);
    expect(spy.limitKeys).toHaveLength(1);
  });

  it('charges a post refused for its Origin too', async () => {
    const spy = recorder();
    const res = await worker.fetch(post(SEARCH, { Origin: 'https://evil.example' }), spy.env);

    expect(res.status).toBe(403);
    expect(spy.limitKeys).toHaveLength(1);
  });
});

describe('accepted events', () => {
  it('records a search', async () => {
    const spy = recorder();
    await worker.fetch(post(SEARCH), spy.env);

    expect(spy.written).toEqual([
      { indexes: ['search'], blobs: ['search', 'scaffolding'], doubles: [12] },
    ]);
  });

  it('records an outbound click, constraining the kind to the enum', async () => {
    const spy = recorder();
    await worker.fetch(
      post({
        name: 'outbound_click',
        props: { resource_kind: 'anything-i-like', link_domain: 'doi.org', link_url: 'https://doi.org/10.1/x' },
      }),
      spy.env,
    );

    expect(spy.written).toEqual([
      {
        indexes: ['outbound_click'],
        blobs: ['outbound_click', 'external', 'doi.org', 'https://doi.org/10.1/x'],
        doubles: [1],
      },
    ]);
  });

  it('rejects a post from another origin', async () => {
    const spy = recorder();
    const res = await worker.fetch(post(SEARCH, { Origin: 'https://evil.example' }), spy.env);

    expect(res.status).toBe(403);
    expect(spy.written).toEqual([]);
  });

  it('rejects a body that parses to a bare literal', async () => {
    const spy = recorder();
    const res = await worker.fetch(post('null'), spy.env);

    expect(res.status).toBe(400);
    expect(spy.written).toEqual([]);
  });
});

/**
 * The body size ceiling.
 *
 * Every oversize body below is a *valid* event, padded in a key the handler
 * ignores, so the only reason left to refuse it is its size. A malformed one
 * would be refused with a 400 by the old code too, and the test would pass for
 * the wrong reason.
 */
describe('request body size', () => {
  const byteLength = (text: string) => new TextEncoder().encode(text).byteLength;

  /** A valid search event serialised to exactly `bytes` bytes. */
  function eventOfSize(bytes: number): string {
    const bare = JSON.stringify({ ...SEARCH, pad: '' });
    const body = JSON.stringify({ ...SEARCH, pad: 'x'.repeat(bytes - byteLength(bare)) });
    expect(byteLength(body)).toBe(bytes);
    return body;
  }

  /**
   * A post whose body arrives as a stream of `chunk`-byte pieces with no
   * Content-Length, as a chunked upload does. Counts the chunks the handler
   * pulled, so a test can tell stopping at the ceiling from reading it all.
   */
  function streamed(body: string, chunk = 1024): { request: Request; pulled: () => number } {
    const bytes = new TextEncoder().encode(body);
    let offset = 0;
    let pulls = 0;
    const stream = new ReadableStream<Uint8Array>({
      pull(controller) {
        if (offset >= bytes.byteLength) return controller.close();
        pulls++;
        controller.enqueue(bytes.slice(offset, offset + chunk));
        offset += chunk;
      },
    });
    // `duplex` is required by Node for a stream body and absent from the DOM types.
    const init = { method: 'POST', headers: { Origin: ORIGIN }, body: stream, duplex: 'half' };
    return { request: new Request('https://events.example/', init as RequestInit), pulled: () => pulls };
  }

  // Each way a body can arrive, so the ceiling is held on every path to it: the
  // header check, and the count that does not depend on the header.
  const transports: [string, (body: string) => Request][] = [
    ['declared Content-Length', (body) => post(body, { 'Content-Length': String(byteLength(body)) })],
    ['no Content-Length', (body) => post(body)],
    ['chunked stream', (body) => streamed(body).request],
  ];

  it.each(transports)('accepts a body exactly at the ceiling (%s)', async (_name, make) => {
    const spy = recorder();
    const res = await worker.fetch(make(eventOfSize(MAX_BODY_BYTES)), spy.env);

    expect(res.status).toBe(204);
    expect(spy.written).toHaveLength(1);
  });

  it.each(transports)('refuses a body one byte over the ceiling with 413 (%s)', async (_name, make) => {
    const spy = recorder();
    const res = await worker.fetch(make(eventOfSize(MAX_BODY_BYTES + 1)), spy.env);

    expect(res.status).toBe(413);
    expect(spy.written).toEqual([]);
    expect(res.headers.get('Access-Control-Allow-Origin')).toBe(ORIGIN);
  });

  it('refuses a declared oversize body without reading it, and still charges the caller', async () => {
    const spy = recorder();
    const body = eventOfSize(MAX_BODY_BYTES * 4);
    const req = post(body, { 'Content-Length': String(byteLength(body)) });
    const res = await worker.fetch(req, spy.env);

    expect(res.status).toBe(413);
    expect(req.bodyUsed).toBe(false);
    expect(spy.limitKeys).toHaveLength(1);
  });

  it('stops reading a chunked body at the ceiling rather than buffering the rest', async () => {
    const spy = recorder();
    const { request, pulled } = streamed(eventOfSize(MAX_BODY_BYTES * 8), 1024);
    const res = await worker.fetch(request, spy.env);

    expect(res.status).toBe(413);
    // Enough chunks to pass the ceiling, plus one the stream may queue ahead.
    expect(pulled()).toBeLessThanOrEqual(MAX_BODY_BYTES / 1024 + 2);
  });

  it('does not trust a Content-Length that understates the body', async () => {
    const spy = recorder();
    const res = await worker.fetch(post(eventOfSize(MAX_BODY_BYTES + 1), { 'Content-Length': '100' }), spy.env);

    expect(res.status).toBe(413);
    expect(spy.written).toEqual([]);
  });

  // `Number` reads each of these as a length over the ceiling. Only a plain run
  // of digits is a declared length; anything else is ignored, and a small body
  // behind it is read and recorded like any other.
  it.each(['1e5', '0x3000', 'Infinity'])('ignores a Content-Length of %s and reads the body', async (header) => {
    const spy = recorder();
    const res = await worker.fetch(post(SEARCH, { 'Content-Length': header }), spy.env);

    expect(res.status).toBe(204);
    expect(spy.written).toHaveLength(1);
  });

  // Bytes alone never stop a stream of empty chunks, since each adds none.
  // Paced one chunk per macrotask, as a network would deliver them, so a
  // handler without the chunk cap is seen still reading rather than hanging
  // the run in a microtask loop.
  it('cuts off a stream of empty chunks at the chunk cap, promptly', async () => {
    const spy = recorder();
    let pulls = 0;
    let stopped = false;
    const body = new ReadableStream<Uint8Array>({
      pull(controller) {
        return new Promise<void>((resolve) =>
          setImmediate(() => {
            // Closed once the test is over, so a handler that never stops
            // leaves no stream running after it.
            if (stopped) controller.close();
            else {
              pulls++;
              controller.enqueue(new Uint8Array(0));
            }
            resolve();
          }),
        );
      },
    });
    const init = { method: 'POST', headers: { Origin: ORIGIN }, body, duplex: 'half' };
    try {
      const answered = worker
        .fetch(new Request('https://events.example/', init as RequestInit), spy.env)
        .then((res) => res.status);

      expect(await within(answered, 1000, 'still reading')).toBe(413);
      // The cap's worth of chunks, plus one the stream may queue ahead.
      expect(pulls).toBeLessThanOrEqual(MAX_BODY_CHUNKS + 2);
    } finally {
      stopped = true;
    }
  });

  // The cap counts chunks, not empty ones only: a body in exactly the cap's
  // worth of one-byte chunks is read, and one chunk more is refused.
  it('accepts a body in exactly the chunk cap, one byte a chunk', async () => {
    const spy = recorder();
    const res = await worker.fetch(streamed(eventOfSize(MAX_BODY_CHUNKS), 1).request, spy.env);

    expect(res.status).toBe(204);
    expect(spy.written).toHaveLength(1);
  });

  it('refuses a body one chunk over the chunk cap with 413', async () => {
    const spy = recorder();
    const res = await worker.fetch(streamed(eventOfSize(MAX_BODY_CHUNKS + 1), 1).request, spy.env);

    expect(res.status).toBe(413);
    expect(spy.written).toEqual([]);
  });

  // The headroom limits.ts claims, computed from the stored lengths and the
  // envelope the site's own beacon builds, so neither can grow past the ceiling
  // without this failing.
  it('stays at least three times the largest event stored whole', () => {
    let sent = '';
    const sink = resolveSink(
      { navigator: { sendBeacon: (_url, data) => ((sent = data ?? ''), true) } },
      'https://events.example/',
    );
    sink?.('outbound_click', {
      link_url: 'x'.repeat(MAX_LINK_URL_CHARS),
      link_domain: 'x'.repeat(MAX_LINK_DOMAIN_CHARS),
      resource_kind: 'external',
    });

    expect(byteLength(sent)).toBeGreaterThan(MAX_LINK_URL_CHARS + MAX_LINK_DOMAIN_CHARS);
    expect(MAX_BODY_BYTES).toBeGreaterThanOrEqual(3 * byteLength(sent));
  });

  /**
   * A body of endless 1 KB chunks whose source answers a cancel with
   * `onCancel`. `stop()` closes it at its next pull, for the test's `finally`,
   * so a handler that never stops reading leaves no stream running.
   */
  function endless(onCancel: () => Promise<void>): { request: Request; stop: () => void } {
    const chunk = new TextEncoder().encode('x'.repeat(1024));
    let stopped = false;
    const body = new ReadableStream<Uint8Array>({
      pull(controller) {
        if (stopped) controller.close();
        else controller.enqueue(chunk);
      },
      cancel: onCancel,
    });
    const init = { method: 'POST', headers: { Origin: ORIGIN }, body, duplex: 'half' };
    return {
      request: new Request('https://events.example/', init as RequestInit),
      stop: () => {
        stopped = true;
      },
    };
  }

  // Cancelling the rest of an oversized body is housekeeping: a cancel that
  // fails must not turn the 413 into a body-read failure.
  it('still refuses an oversized body with 413 when cancelling the rest of it fails', async () => {
    const spy = recorder();
    const { request, stop } = endless(() => Promise.reject(new Error('cancel failed')));
    try {
      const res = await worker.fetch(request, spy.env);

      expect(res.status).toBe(413);
      expect(spy.written).toEqual([]);
    } finally {
      stop();
    }
  });

  // Nor may a cancel that never settles hold the 413 back.
  it('answers 413 without waiting for a cancel that never settles', async () => {
    const spy = recorder();
    const { request, stop } = endless(() => new Promise<void>(() => {}));
    try {
      const answered = worker.fetch(request, spy.env).then((res) => res.status);

      expect(await within(answered, 200, 'still waiting')).toBe(413);
    } finally {
      stop();
    }
  });

  // A client that goes away mid-upload errors the body, and the read rejects.
  // That is still the caller's failure, a 400, and the reader still cancels the
  // rest rather than leaving the body held.
  it('answers 400 and cancels the rest when the body errors mid-read', async () => {
    const spy = recorder();
    const cancel = vi.spyOn(ReadableStreamDefaultReader.prototype, 'cancel');
    let pulls = 0;
    const body = new ReadableStream<Uint8Array>({
      pull(controller) {
        pulls++;
        if (pulls === 1) controller.enqueue(new TextEncoder().encode('{"name":"sea'));
        else controller.error(new Error('client went away'));
      },
    });
    const init = { method: 'POST', headers: { Origin: ORIGIN }, body, duplex: 'half' };
    try {
      const res = await worker.fetch(new Request('https://events.example/', init as RequestInit), spy.env);

      expect(res.status).toBe(400);
      expect(res.headers.get('Access-Control-Allow-Origin')).toBe(ORIGIN);
      expect(cancel).toHaveBeenCalledTimes(1);
      expect(spy.written).toEqual([]);
    } finally {
      cancel.mockRestore();
    }
  });

  // The client cuts a click's URL short before sending, so a real click on a
  // long link (a prefilled issue link) fits under the ceiling and is recorded,
  // rather than refused. Built with the site's own helpers end to end.
  it("accepts the client's beacon for an over-long link, its URL cut short", async () => {
    let sent = '';
    const sink = resolveSink(
      { navigator: { sendBeacon: (_url, data) => ((sent = data ?? ''), true) } },
      'https://events.example/',
    );
    const ev = outboundEvent(`https://github.com/tucca-cellag/caail/issues/new?body=${'x'.repeat(9000)}`, ORIGIN)!;
    sink?.('outbound_click', outboundClickProps(ev));

    expect(byteLength(sent)).toBeLessThan(MAX_BODY_BYTES);
    const spy = recorder();
    const res = await worker.fetch(post(sent), spy.env);
    expect(res.status).toBe(204);
    expect(spy.written[0].blobs?.[3]).toBe(ev.url.slice(0, MAX_LINK_URL_CHARS));
  });
});

/**
 * The body read deadline. A caller can hold a request open by sending its body
 * slowly or never finishing it; the deadline bounds that.
 */
describe('request body deadline', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  /**
   * A POST whose body arrives as `chunks`, each after `delayMs`, closed only if
   * `close`. Records whether the handler cancelled it.
   */
  function trickled(chunks: string[], { delayMs, close }: { delayMs: number; close: boolean }) {
    const encoder = new TextEncoder();
    let sent = 0;
    let cancelled = false;
    const body = new ReadableStream<Uint8Array>({
      pull(controller) {
        return new Promise<void>((resolve) => {
          if (sent === chunks.length) {
            if (close) controller.close();
            return; // Never settles when the body is left open: the next read waits for ever.
          }
          setTimeout(() => {
            // A drip already scheduled when the handler cancels lands on a
            // closed stream; drop it rather than fail the test on it.
            if (!cancelled) controller.enqueue(encoder.encode(chunks[sent++]));
            resolve();
          }, delayMs);
        });
      },
      cancel() {
        cancelled = true;
      },
    });
    const init = { method: 'POST', headers: { Origin: ORIGIN }, body, duplex: 'half' };
    return { request: new Request('https://events.example/', init as RequestInit), cancelled: () => cancelled };
  }

  /** Start a request, and report whether it has answered yet. */
  function startedAt(request: Request, env: Env) {
    let settled = false;
    const pending = worker.fetch(request, env).finally(() => {
      settled = true;
    });
    // Handled here too, so a handler that throws fails the test on its
    // assertion rather than as an unhandled rejection; awaiting `pending` still
    // rejects.
    pending.catch(() => {});
    return { pending, settled: () => settled };
  }

  it('cuts off a body that never finishes at the deadline, with a 400 naming the timeout, and cancels it', async () => {
    vi.useFakeTimers();
    const spy = recorder();
    const { request, cancelled } = trickled(['{"name":"search","props":{"search_te'], { delayMs: 10, close: false });
    const run = startedAt(request, spy.env);

    await vi.advanceTimersByTimeAsync(BODY_READ_DEADLINE_MS - 1);
    expect(run.settled(), 'answered before the deadline').toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    expect(run.settled(), 'still waiting at the deadline').toBe(true);

    const res = await run.pending;
    // Not 408, which Chromium may resend on a reused connection, and not a 5xx.
    expect(res.status).toBe(400);
    expect(await res.text()).toMatch(/timed out/);
    expect(res.headers.get('Access-Control-Allow-Origin')).toBe(ORIGIN);
    expect(cancelled()).toBe(true);
    expect(spy.written).toEqual([]);
  });

  // The deadline bounds the whole read, so dripping a chunk at a time just
  // inside any per-chunk timeout does not keep a request open past it.
  it('cuts off a body that keeps arriving but never finishes', async () => {
    vi.useFakeTimers();
    const spy = recorder();
    const drips = Array.from({ length: 1000 }, () => ' ');
    const { request } = trickled(drips, { delayMs: 1000, close: true });
    const run = startedAt(request, spy.env);

    await vi.advanceTimersByTimeAsync(BODY_READ_DEADLINE_MS);
    expect(run.settled(), 'still waiting at the deadline').toBe(true);
    expect((await run.pending).status).toBe(400);
  });

  it('still records a slow body that finishes inside the deadline', async () => {
    vi.useFakeTimers();
    const spy = recorder();
    const json = JSON.stringify(SEARCH);
    const half = Math.ceil(json.length / 2);
    const delayMs = Math.floor((BODY_READ_DEADLINE_MS - 1000) / 2);
    const { request } = trickled([json.slice(0, half), json.slice(half)], { delayMs, close: true });
    const run = startedAt(request, spy.env);

    await vi.advanceTimersByTimeAsync(BODY_READ_DEADLINE_MS - 1);
    expect(run.settled(), 'a finished body was still waiting').toBe(true);
    expect((await run.pending).status).toBe(204);
    expect(spy.written).toHaveLength(1);
  });
});

/**
 * The seam between the handler and its deployment config.
 *
 * Every binding below is read off `env` at runtime but declared in
 * wrangler.toml, and nothing else connects the two names. `Env` is a hand-written
 * structural type, so a rename still typechecks, and `wrangler deploy --dry-run`
 * validates the config without ever comparing it to the code. A rename therefore
 * deploys clean and then throws on the first request, which for RATE_LIMITER
 * takes the whole collector offline.
 *
 * **The two directions are caught by two different mechanisms, and only one of
 * them is here.** A reviewer read this block in isolation and concluded a
 * code-side rename slips through, so it is worth stating plainly:
 *
 *   - config-side (wrangler.toml renamed, code untouched): caught *here*. The
 *     assertions below stop matching.
 *   - code-side (`Env` and its use renamed, config untouched): caught by every
 *     behavioural test above, because `recorder()` supplies the *wrangler.toml*
 *     names. The handler then reads an absent property and every test that
 *     reaches it fails: renaming RATE_LIMITER fails every POST test with
 *     "Cannot read properties of undefined". Verified by doing it.
 *
 * These are presence assertions on literal lines, not a TOML parse. Reformatting
 * the file will fail them; that is the safe direction for a guard, since the
 * alternative is a silent pass.
 */
describe('wrangler.toml declares what the handler reads', () => {
  const config = readFileSync(new URL('../wrangler.toml', import.meta.url), 'utf8');

  it.each([
    ['RATE_LIMITER', /^\s*name\s*=\s*"RATE_LIMITER"\s*$/m],
    ['EVENTS', /^\s*binding\s*=\s*"EVENTS"\s*$/m],
    ['ALLOWED_ORIGIN', /^\s*ALLOWED_ORIGIN\s*=\s*"\S+"\s*$/m],
  ])('declares env.%s', (_name, pattern) => {
    expect(config).toMatch(pattern);
  });

  // Wrangler rejects any other value, so this only front-loads that failure into
  // the suite rather than leaving it to the deploy.
  it('sets a rate limit period the platform accepts', () => {
    expect(config).toMatch(/^\s*period\s*=\s*(10|60)\s*$/m);
  });

  // The 429s are the only record that a refusal happened: rate limiting bindings
  // are not surfaced in the dashboard, and Worker invocation status is not HTTP
  // status. Without this, a reader being suppressed looks exactly like quiet.
  it('keeps observability on, so refusals are visible at all', () => {
    expect(config).toMatch(/^\s*\[observability\]\s*$/m);
    expect(config).toMatch(/^\s*enabled\s*=\s*true\s*$/m);
  });
});

/**
 * workerd reads every named export of a Worker's main module as a handler or an
 * entrypoint class, and refuses to load the Worker over any other value
 * ("Incorrect type for map entry ... not of type 'function or ExportedHandler'",
 * seen by loading this module with a numeric export in a local workerd). The
 * rest of this suite runs the module in Node, which has no such rule, so a
 * constant exported from index.ts for a test would pass here and fail where the
 * Worker is loaded. Shared constants go in limits.ts instead.
 *
 * Stricter than workerd on purpose: it loads a plain object such as
 * `{ body: 8192 }` as a handler that handles nothing, so an object constant
 * would deploy clean. That is still a constant in the wrong module, so an
 * object export has to carry at least one handler to pass.
 */
describe('the main module loads in workerd', () => {
  const HANDLER_KEYS = ['fetch', 'scheduled', 'queue', 'tail', 'email', 'trace'];
  const isHandler = (value: unknown) =>
    typeof value === 'object' && value !== null && HANDLER_KEYS.some((key) => key in value);

  it('exports only the default handler, functions, and handler objects', () => {
    const refused = Object.entries(mainModule)
      .filter(([name, value]) => name !== 'default' && typeof value !== 'function' && !isHandler(value))
      .map(([name]) => name);

    expect(refused).toEqual([]);
  });
});
