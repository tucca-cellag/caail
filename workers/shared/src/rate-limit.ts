/**
 * The bucket a request is counted against, for both Workers' rate limiters.
 *
 * Shared because it is the Workers' own rule and no site file calls it: the
 * events collector and the ask Worker each cap how much one caller can send, and
 * a key computed two ways is two caps. Until tucca-cellag/caail-planning#157 each
 * Worker had a copy and a parity test ran both handlers over one set of
 * addresses; that set now lives in workers/events/src/index.test.ts as the
 * pinned behaviour of the one implementation.
 *
 * Pure, and typed structurally rather than against `Request`: the surface used is
 * one header read, so this module needs no ambient platform types, the same
 * reason the Workers' own bindings are typed structurally.
 */

/**
 * The first four groups of an IPv6 address: its /64, the unit a rate limit
 * should count.
 *
 * A /64 is the smallest block routinely delegated to one customer, so keying on
 * the whole address would not be a loose limit, it would be no limit: an
 * attacker on a single ordinary connection could put every request in a bucket
 * of its own. (Keying by /64 shrinks that supply rather than removing it. A
 * residential customer is often given a /56 or a /48, which is 256 or 65,536
 * distinct /64s. See each Worker's wrangler.toml for what the cap does and does
 * not buy.)
 *
 * Takes an IPv6 address. {@link limitKey} answers an IPv4 one without coming
 * here, so a colonless address only reaches this by a caller not going through
 * it; such an address is not rewritten as though it carried an IPv4 tail, but
 * what it keys as is not defined (`0.0.0.0` keys as `.0.0.0`, since the group
 * split and the leading-zero strip below both assume colons). Do not reach for
 * this function without limitKey's check in front of it. Both halves of that,
 * the guard and the undefined part, are pinned in rate-limit.test.ts, which is
 * the only caller that reaches this function other than through limitKey.
 *
 * One address has many spellings, and the naive `split(':').slice(0, 4)` files
 * them separately, handing back the bypass it looks like it closes:
 * `2001:db8::1` and `2001:db8::2` share a /64 but differ in their first four
 * colon-separated tokens. So a compressed address has its elided zero groups
 * restored *before* the first four are taken, and leading zeros and case are
 * normalised. `workers/events/src/index.test.ts` pins one key per spelling.
 *
 * An embedded IPv4 tail counts as the two groups it stands for, which
 * {@link withQuadAsGroups} does before anything is counted. Counting it as one
 * group instead elides one zero too many, and that is not only untidy: it keys
 * `1::2:3:4:5.6.7.8` as `1:0:0:0` while `1:0:0:2::5.6.7.8`, the same /64, keys as
 * `1:0:0:2`, so one /64 becomes two buckets, which is the split direction this
 * function exists to close rather than open. Neither form can arrive in
 * `CF-Connecting-IP`, since the edge writes a quad only for an IPv4 host, but
 * the invariant is cheaper to hold than to reason about per address shape.
 *
 * What this deliberately does not do, because none of it can arrive in
 * `CF-Connecting-IP` (the edge sets a bare address, and sets IPv4 as a dotted
 * quad): it does not expand an address that has no `::` and fewer than eight
 * groups, and does not strip brackets or a port. Each of those keys oddly rather
 * than dangerously. Malformed input with more than one `::` is keyed whole,
 * which is the strict direction: it groups, never splits.
 */
export function ipv6Prefix64(address: string): string {
  const halves = withQuadAsGroups(address).split('::');
  if (halves.length > 2) return address.toLowerCase(); // Malformed; key it whole.
  const left = halves[0] ? halves[0].split(':') : [];
  const right = halves.length === 2 && halves[1] ? halves[1].split(':') : [];
  const elided = halves.length === 2 ? Math.max(0, 8 - left.length - right.length) : 0;
  const groups = [...left, ...Array<string>(elided).fill('0'), ...right];
  return groups
    .slice(0, 4)
    .map((group) => (group.replace(/^0+/, '') || '0').toLowerCase())
    .join(':');
}

/** The /64 of every address that writes an IPv4 host in IPv6 notation. */
const ALL_ZERO_PREFIX = '0:0:0:0';

/** One decimal octet, 0 to 255, with no leading zero. */
const OCTET = /^(?:0|[1-9]\d{0,2})$/;

/**
 * The four octets of a dotted quad in canonical form, or null.
 *
 * One parser, read by both the group expansion and the key, so a spelling the
 * one treats as a quad cannot be a non-quad to the other. A non-canonical
 * spelling (`01.2.3.4`, `999.1.1.1`) is not a quad to either: the address then
 * keys by its /64, which is the strict direction, grouping that caller with the
 * zero prefix rather than minting a bucket of its own.
 */
function dottedQuad(text: string): number[] | null {
  const parts = text.split('.');
  if (parts.length !== 4) return null;
  const octets = parts.map((part) => (OCTET.test(part) ? Number(part) : Number.NaN));
  return octets.every((octet) => octet <= 255) ? octets : null;
}

/**
 * The address with a trailing dotted quad rewritten as the two hex groups it
 * stands for, so that counting its groups gives the right answer.
 *
 * A quad can only end an address, so this looks only at the last
 * colon-separated group, and leaves an address without one untouched.
 */
function withQuadAsGroups(address: string): string {
  const lastColon = address.lastIndexOf(':');
  // An address with no colon is an IPv4 address, not an IPv6 one carrying a
  // tail. Without this the tail slice below is `slice(0)`, which is the whole
  // address, and the quad test reads all of it; rate-limit.test.ts pins that.
  if (lastColon < 0) return address;
  const octets = dottedQuad(address.slice(lastColon + 1));
  if (!octets) return address;
  const high = ((octets[0] << 8) | octets[1]).toString(16);
  const low = ((octets[2] << 8) | octets[3]).toString(16);
  return `${address.slice(0, lastColon + 1)}${high}:${low}`;
}

/** The address's last colon-separated group, when that group is a dotted quad. */
function embeddedIpv4Tail(address: string): string | null {
  const tail = address.slice(address.lastIndexOf(':') + 1);
  return dottedQuad(tail) ? tail : null;
}

/**
 * The bucket a request is counted against.
 *
 * `CF-Connecting-IP` is set by the edge and cannot be spoofed by the caller. A
 * client-supplied header could be, which would hand every attacker an unlimited
 * supply of fresh buckets.
 *
 * IPv4 is counted whole: an address is scarce enough that holding many is a real
 * cost, and grouping by /24 would put a small ISP's readers in one bucket for no
 * gain. IPv6 is counted by /64, for the opposite reason (see
 * {@link ipv6Prefix64}).
 *
 * **An IPv4 host written in IPv6 notation is counted as the IPv4 host it is**,
 * which is what tucca-cellag/caail-planning#157 fixed. `::ffff:203.0.113.7` is
 * one spelling of `203.0.113.7`, and its /64 is all zeros, as is the /64 of
 * `::203.0.113.7`, `::ffff:0:203.0.113.7` and the uncompressed
 * `0:0:0:0:0:ffff:203.0.113.7`. Keyed by /64 alone, every caller arriving in any
 * of those forms shared ONE allowance, whoever they were, so one of them could
 * spend the whole cap and silently delete the rest's events. The quad is used
 * only when the /64 is all zeros, so a genuine IPv6 address carrying a quad
 * (`64:ff9b::1.2.3.4`) still keys by its /64 and cannot be split off it.
 *
 * Whether `CF-Connecting-IP` ever arrives in one of those forms is unverified,
 * and is not verifiable from outside Cloudflare's edge. It is fixed rather than
 * left because the cost of being wrong is asymmetric: the limiter is what bounds
 * event volume, and a shared bucket biases the aggregate downward invisibly,
 * which is the failure the cap exists to prevent.
 *
 * Cloudflare's own guidance discourages IP as a rate limit key at all, because a
 * campus NAT or a privacy proxy puts many readers behind one address. That
 * argument bites when the limit is tight enough for normal use to reach it,
 * which is why each configured limit sits far above what a reader generates (see
 * each wrangler.toml) rather than near it.
 *
 * A request arriving without the header shares one bucket with every other such
 * request. That is deliberately the strictest treatment, not the loosest:
 * `?? crypto.randomUUID()` would read as a harmless fallback and would in fact
 * be a bypass anyone could take by stripping a header.
 */
export function limitKey(request: { headers: { get: (name: string) => string | null } }): string {
  const address = request.headers.get('CF-Connecting-IP');
  if (!address) return 'unknown';
  if (!address.includes(':')) return address;
  const prefix = ipv6Prefix64(address);
  if (prefix !== ALL_ZERO_PREFIX) return prefix;
  return embeddedIpv4Tail(address) ?? prefix;
}
