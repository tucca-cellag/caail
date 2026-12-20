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
 * One address has many spellings, and the naive `split(':').slice(0, 4)` files
 * them separately, handing back the bypass it looks like it closes:
 * `2001:db8::1` and `2001:db8::2` share a /64 but differ in their first four
 * colon-separated tokens. So a compressed address has its elided zero groups
 * restored *before* the first four are taken, and leading zeros and case are
 * normalised. `workers/events/src/index.test.ts` pins one key per spelling.
 *
 * An embedded IPv4 tail is counted as ONE group rather than the two it stands
 * for, which over-fills the elided zeros by one. That only ever pushes the tail
 * further right, never into the first four groups, so every prefix this returns
 * is still the address's true /64; {@link embeddedIpv4Tail} is what the one case
 * it matters for goes through.
 *
 * What this deliberately does not do, because none of it can arrive in
 * `CF-Connecting-IP` (the edge sets a bare address, and sets IPv4 as a dotted
 * quad): it does not expand an address that has no `::` and fewer than eight
 * groups, and does not strip brackets or a port. Each of those keys oddly rather
 * than dangerously. Malformed input with more than one `::` is keyed whole,
 * which is the strict direction: it groups, never splits.
 */
export function ipv6Prefix64(address: string): string {
  const halves = address.split('::');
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

/**
 * A dotted quad in canonical form: four decimal octets, no leading zeros.
 *
 * A non-canonical spelling (`01.2.3.4`) fails this and falls back to the /64,
 * which is the strict direction: it groups that caller with the zero prefix
 * rather than minting a bucket of its own. Octet range is not checked, because
 * `CF-Connecting-IP` is set by the edge and a caller cannot put `999.1.1.1` in
 * it; the check that matters is that two spellings of one host cannot become two
 * buckets.
 */
const CANONICAL_IPV4 = /^(?:(?:0|[1-9]\d{0,2})\.){3}(?:0|[1-9]\d{0,2})$/;

/** The address's last colon-separated group, when that group is a dotted quad. */
function embeddedIpv4Tail(address: string): string | null {
  const tail = address.slice(address.lastIndexOf(':') + 1);
  return CANONICAL_IPV4.test(tail) ? tail : null;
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
 * one spelling of `203.0.113.7`, and its /64 is all zeros — as is the /64 of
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
