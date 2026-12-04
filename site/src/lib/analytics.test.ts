import { describe, it, expect, vi } from 'vitest';
import {
  resolveSink,
  outboundEvent,
  outboundClickProps,
  normalizeQuery,
  parseResultCount,
  MAX_LINK_DOMAIN_CHARS,
  MAX_LINK_URL_CHARS,
} from './analytics';
import { SITE_BASE, SITE_URL } from '../content/site-config';

const ORIGIN = SITE_URL;

describe('resolveSink', () => {
  it('returns null when no analytics tag is installed', () => {
    expect(resolveSink({})).toBeNull();
  });

  it('prefers gtag and forwards as a GA4 event', () => {
    const gtag = vi.fn();
    resolveSink({ gtag })!('outbound_click', { kind: 'doi' });
    expect(gtag).toHaveBeenCalledWith('event', 'outbound_click', { kind: 'doi' });
  });

  it('falls back to a dataLayer push for a GTM-only container', () => {
    const push = vi.fn();
    resolveSink({ dataLayer: { push } })!('outbound_click', { kind: 'repo' });
    expect(push).toHaveBeenCalledWith({ event: 'outbound_click', kind: 'repo' });
  });

  it('ignores a non-callable gtag rather than throwing', () => {
    expect(resolveSink({ gtag: undefined })).toBeNull();
  });

  // --- the first-party beacon ----------------------------------------------
  // A vendor tag is not the only possible destination, and the two we would
  // otherwise reach for (GA4, GTM) both set cookies, which would force a consent
  // banner. This branch posts to an endpoint we run, so the events can collect
  // without one.

  it('posts to the beacon endpoint when no tag is installed', () => {
    const sendBeacon = vi.fn().mockReturnValue(true);
    resolveSink({ navigator: { sendBeacon } }, 'https://ev.example/e')!('search', {
      search_term: 'bioprocess',
      result_count: 36,
    });
    expect(sendBeacon).toHaveBeenCalledTimes(1);
    const [url, payload] = sendBeacon.mock.calls[0];
    expect(url).toBe('https://ev.example/e');
    expect(JSON.parse(payload as string)).toMatchObject({
      name: 'search',
      props: { search_term: 'bioprocess', result_count: 36 },
    });
  });

  it('still prefers a real tag over the beacon when both are available', () => {
    const gtag = vi.fn();
    const sendBeacon = vi.fn();
    resolveSink({ gtag, navigator: { sendBeacon } }, 'https://ev.example/e')!('search', {});
    expect(gtag).toHaveBeenCalledTimes(1);
    expect(sendBeacon).not.toHaveBeenCalled();
  });

  it('returns null when the beacon endpoint is unconfigured', () => {
    expect(resolveSink({ navigator: { sendBeacon: vi.fn() } })).toBeNull();
    expect(resolveSink({ navigator: { sendBeacon: vi.fn() } }, '')).toBeNull();
  });

  // sendBeacon is absent in older Safari and returns false when the payload
  // exceeds the browser's queue budget. Dropping the event in either case would
  // silently under-count exactly the heavy sessions worth hearing about.
  it('falls back to keepalive fetch when sendBeacon is missing or refuses', () => {
    const fetchFn = vi.fn();
    resolveSink({ fetch: fetchFn }, 'https://ev.example/e')!('search', { a: 1 });
    expect(fetchFn).toHaveBeenCalledTimes(1);
    expect(fetchFn.mock.calls[0][1]).toMatchObject({ method: 'POST', keepalive: true });

    const refusing = vi.fn().mockReturnValue(false);
    const fetch2 = vi.fn();
    resolveSink({ navigator: { sendBeacon: refusing }, fetch: fetch2 }, 'https://ev.example/e')!(
      'search',
      { a: 1 },
    );
    expect(refusing).toHaveBeenCalledTimes(1);
    expect(fetch2).toHaveBeenCalledTimes(1);
  });

  it('never throws when the endpoint is unreachable', () => {
    const boom = vi.fn(() => {
      throw new Error('offline');
    });
    expect(() =>
      resolveSink({ navigator: { sendBeacon: boom } }, 'https://ev.example/e')!('search', {}),
    ).not.toThrow();
  });

  // A synchronous throw is caught by the surrounding try; a rejected fetch
  // promise is not, and would surface as an unhandled rejection. Console noise
  // rather than a broken page, but it contradicts the guarantee the function
  // documents, and the point is that measurement stays invisible.
  //
  // This asserts the rejection is attached to, not that it never leaks: vitest
  // installs its own unhandledRejection handler, so an in-suite test passes
  // either way and cannot discriminate. The leak was confirmed separately under
  // plain node, and `.catch()` in beaconSink is what closes it.
  it('attaches a handler to the fetch fallback promise', async () => {
    let attached = false;
    const rejecting = vi.fn(() => {
      const p = Promise.reject(new Error('network'));
      const realCatch = p.catch.bind(p);
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      (p as any).catch = (...args: unknown[]) => {
        attached = true;
        return realCatch(...(args as Parameters<typeof realCatch>));
      };
      return p;
    });
    resolveSink({ fetch: rejecting }, 'https://ev.example/e')!('search', {});
    expect(rejecting).toHaveBeenCalledTimes(1);
    expect(attached, 'the fetch fallback promise must have a rejection handler').toBe(true);
    await new Promise((r) => setTimeout(r, 0));
  });
});

describe('outboundEvent', () => {
  it('classifies a DOI link', () => {
    expect(outboundEvent('https://doi.org/10.1038/s41586-024-1', ORIGIN)).toEqual({
      url: 'https://doi.org/10.1038/s41586-024-1',
      domain: 'doi.org',
      kind: 'doi',
    });
  });

  it('classifies a repo link and strips www.', () => {
    expect(outboundEvent('https://www.github.com/tucca-cellag/caail', ORIGIN)?.kind).toBe('repo');
    expect(outboundEvent('https://www.github.com/tucca-cellag/caail', ORIGIN)?.domain).toBe('github.com');
  });

  it('falls back to external for anything else', () => {
    expect(outboundEvent('https://www.ebi.ac.uk/ena', ORIGIN)?.kind).toBe('external');
  });

  it('returns null for same-origin links, including relative ones', () => {
    expect(outboundEvent(`${SITE_BASE}/papers/explorer/`, ORIGIN)).toBeNull();
    expect(outboundEvent(`${SITE_URL}software/`, ORIGIN)).toBeNull();
  });

  it('returns null for non-web schemes', () => {
    expect(outboundEvent('mailto:dataprivacy@tufts.edu', ORIGIN)).toBeNull();
    expect(outboundEvent('tel:+16176270000', ORIGIN)).toBeNull();
  });

  it('returns null for an unparseable href', () => {
    expect(outboundEvent('', ORIGIN)).toBeNull();
    expect(outboundEvent('http://', ORIGIN)).toBeNull();
  });

  it('drops the query string when asked, so reader-typed text is never recorded', () => {
    // /report/'s composer puts the whole correction, including a free-text note, into the
    // GitHub link's `details=`. Recording that href verbatim would post visitor-authored
    // text to the collector, while the privacy page says search text is the only free text
    // collected. The claim stays true by construction rather than by amendment.
    const href =
      'https://github.com/tucca-cellag/caail/issues/new?template=entry-correction.yml' +
      '&item=paper%3A214&details=Entry%3A%20paper%3A214%0ANote%3A%20a%20colleague%27s%20name';
    const kept = outboundEvent(href, ORIGIN);
    expect(kept?.url).toContain('details=');

    const dropped = outboundEvent(href, ORIGIN, ['details']);
    expect(dropped?.url).not.toContain('details=');
    expect(dropped?.url).not.toContain('colleague');
    // Only the named parameter goes. `item=` is the ONLY per-entry attribution this
    // route has, because the page-view beacon strips query strings, so dropping the
    // whole query removed the signal the outbound event exists to carry.
    expect(dropped?.url).toContain('item=paper%3A214');
    expect(dropped?.url).toContain('template=entry-correction.yml');
    // Still classified, so the click is still counted — only its payload is dropped.
    expect(dropped?.kind).toBe('repo');
    expect(dropped?.domain).toBe('github.com');
  });

  it('keeps the query string, because for deposit links it carries the accession', () => {
    const e = outboundEvent('https://www.ncbi.nlm.nih.gov/geo/query/acc.cgi?acc=GSE123456', ORIGIN);
    expect(e?.url).toBe('https://www.ncbi.nlm.nih.gov/geo/query/acc.cgi?acc=GSE123456');
  });

  it('strips the fragment', () => {
    expect(outboundEvent('https://example.org/paper#section-3', ORIGIN)?.url).toBe('https://example.org/paper');
  });
});

describe('outboundClickProps', () => {
  it('sends a normal link unchanged', () => {
    const ev = outboundEvent('https://www.github.com/tucca-cellag/caail', ORIGIN)!;

    expect(outboundClickProps(ev)).toEqual({
      link_url: 'https://www.github.com/tucca-cellag/caail',
      link_domain: 'github.com',
      resource_kind: 'repo',
    });
  });

  // A prefilled issue link can run to kilobytes. Sent whole, its body would
  // pass the collector's ceiling and the click would be refused, not recorded.
  it('cuts an over-long URL to its first MAX_LINK_URL_CHARS characters', () => {
    const ev = outboundEvent(`https://github.com/tucca-cellag/caail/issues/new?body=${'x'.repeat(9000)}`, ORIGIN)!;
    const props = outboundClickProps(ev);

    expect(ev.url.length).toBeGreaterThan(MAX_LINK_URL_CHARS);
    expect(props.link_url).toBe(ev.url.slice(0, MAX_LINK_URL_CHARS));
    expect(props.link_domain).toBe('github.com');
  });

  it('cuts an over-long domain to MAX_LINK_DOMAIN_CHARS characters', () => {
    const host = `${'a'.repeat(60)}.`.repeat(5) + 'example';
    const ev = outboundEvent(`https://${host}/x`, ORIGIN)!;

    expect(ev.domain.length).toBeGreaterThan(MAX_LINK_DOMAIN_CHARS);
    expect(outboundClickProps(ev).link_domain).toBe(ev.domain.slice(0, MAX_LINK_DOMAIN_CHARS));
  });
});

describe('normalizeQuery', () => {
  it('trims, collapses whitespace and lowercases', () => {
    expect(normalizeQuery('  Serum-Free   Media ')).toBe('serum-free media');
  });

  it('rejects queries shorter than two characters', () => {
    expect(normalizeQuery('a')).toBeNull();
    expect(normalizeQuery('   ')).toBeNull();
  });

  it('rejects anything holding an @, so a pasted address is never recorded', () => {
    expect(normalizeQuery('someone@example.com')).toBeNull();
  });

  it('rejects pasted prose beyond the length cap', () => {
    expect(normalizeQuery('x'.repeat(81))).toBeNull();
    expect(normalizeQuery('x'.repeat(80))).toBe('x'.repeat(80));
  });

  it('rejects letterless digit strings that look like a phone number or SSN', () => {
    expect(normalizeQuery('6176270000')).toBeNull();
    expect(normalizeQuery('123-45-6789')).toBeNull();
  });

  it('keeps accessions and DOIs, which are exactly what this corpus is searched for', () => {
    expect(normalizeQuery('GSE123456')).toBe('gse123456');
    expect(normalizeQuery('10.1038/s41586-024-1')).toBe('10.1038/s41586-024-1');
    expect(normalizeQuery('CHO cell line K1')).toBe('cho cell line k1');
  });

  it('keeps a short letterless number, which carries no identifying value', () => {
    expect(normalizeQuery('10.1038')).toBe('10.1038');
  });
});

describe('parseResultCount', () => {
  it('reads the true total from the summary line, not the paginated DOM', () => {
    // Pagefind renders 5 but matches 47; recording 5 would make every broad
    // search look identical to a narrow one.
    expect(parseResultCount('47 results for cell', 5)).toBe(47);
  });

  it('handles the singular form', () => {
    expect(parseResultCount('1 result for xyzzy', 1)).toBe(1);
  });

  it('handles a thousands separator', () => {
    expect(parseResultCount('1,204 results for a', 5)).toBe(1204);
  });

  it('is not fooled by a numeric search term', () => {
    expect(parseResultCount('3 results for 2024', 3)).toBe(3);
  });

  it('falls back to the rendered count when the summary is absent or unparseable', () => {
    expect(parseResultCount(null, 4)).toBe(4);
    expect(parseResultCount(undefined, 4)).toBe(4);
    expect(parseResultCount('no results', 0)).toBe(0);
  });
});

describe('outboundEvent leaves an untouched query untouched', () => {
  it('does not re-encode parameters it was not asked to drop', () => {
    // Mutating searchParams re-serialises the whole query as form-urlencoded, so a single
    // delete rewrote `a~b%20c` as `a%7Eb+c` on parameters nothing had asked about. The
    // deposit links this function deliberately keeps query strings for are the ones that
    // would be silently rewritten if a drop marker ever wrapped one.
    const href = 'https://example.com/a?acc=GSE12345&x=a~b%20c';
    const plain = outboundEvent(href, 'https://caail.test/');
    const dropped = outboundEvent(href, 'https://caail.test/', ['details', 'reason']);
    expect(dropped?.url).toBe(plain?.url);
  });

  it('still drops a parameter that is actually present', () => {
    const href = 'https://example.com/a?acc=GSE12345&details=secret';
    const dropped = outboundEvent(href, 'https://caail.test/', ['details']);
    expect(dropped?.url).toContain('acc=GSE12345');
    expect(dropped?.url).not.toContain('secret');
  });
});
