/**
 * `ipv6Prefix64` directly, which nothing else does.
 *
 * Every other test of the rate-limit key goes through a Worker's handler, so it
 * reaches this function only by the route `limitKey` takes, and `limitKey`
 * answers an IPv4 address before calling it. Two consequences, both found by
 * review round 3 of tucca-cellag/caail-planning#157 and both fixed by this file:
 * the colonless guard could be deleted with all 4144 tests still passing, and
 * the behaviour its doc comment states for a colonless address had nothing
 * holding it.
 *
 * The handler tests stay the right place for every reachable key, and
 * workers/events/src/index.test.ts pins those per address shape. This file is
 * only for what an exported helper does when called the way its own comment
 * tells a caller not to, plus the group-counting invariant that comment claims.
 */
import { describe, expect, it } from 'vitest';

import { ipv6Prefix64 } from './rate-limit.ts';

describe('ipv6Prefix64 counts an embedded quad as the two groups it stands for', () => {
  // The invariant the doc comment states. Each pair is ONE /64 written two ways,
  // and keying them differently would split a /64 into a bucket per quad, which
  // is the direction the function exists to close. Counted as one group, the
  // first of each pair keyed as the second's /64 with one group too few.
  it.each<[string, string, string]>([
    ['1::2:3:4:5.6.7.8', '1:0:0:2::5.6.7.8', '1:0:0:2'],
    ['2001:db8::1:2:3:4.5.6.7', '2001:db8:0:1::4.5.6.7', '2001:db8:0:1'],
  ])('keys %s and %s alike', (compressed, expanded, expected) => {
    expect(ipv6Prefix64(compressed)).toBe(expected);
    expect(ipv6Prefix64(expanded)).toBe(expected);
  });

  // The forms that can actually arrive carry at most three right-hand tokens, so
  // they keep an all-zero /64 and `limitKey` keys them by their IPv4 host. Here
  // to show the invariant above did not move them.
  it.each([
    ['::ffff:203.0.113.7', '0:0:0:0'],
    ['::203.0.113.7', '0:0:0:0'],
    ['::ffff:0:203.0.113.7', '0:0:0:0'],
    ['0:0:0:0:0:ffff:203.0.113.7', '0:0:0:0'],
    ['64:ff9b::203.0.113.7', '64:ff9b:0:0'],
  ])('keys %s as %s', (address, expected) => {
    expect(ipv6Prefix64(address)).toBe(expected);
  });
});

describe('ipv6Prefix64 on an address with no colon, which limitKey never passes it', () => {
  // The guard this pins is unreachable through `limitKey`, so without this file
  // it could be deleted with the whole suite still green, which is how the
  // review found it. `lastIndexOf(':')` is -1 for these, and the tail slice is
  // then `slice(0)`: the whole address, read as though it were the quad.
  it('does not read the whole address as an embedded quad', () => {
    expect(ipv6Prefix64('203.0.113.7')).toBe('203.0.113.7');
    expect(ipv6Prefix64('198.51.100.4')).toBe('198.51.100.4');
  });

  // The oddity the doc comment admits, pinned so the comment is checked rather
  // than asserted: the group split and the leading-zero strip both assume
  // colons, so a leading-zero octet loses its zero. Unreachable, and unchanged
  // by the guard, which is why the comment says what it keys as is not defined
  // rather than claiming the address comes back whole.
  it('mangles a leading-zero octet, which is why the comment defines nothing here', () => {
    expect(ipv6Prefix64('0.0.0.0')).toBe('.0.0.0');
  });
});
