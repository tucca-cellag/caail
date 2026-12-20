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
 * What this deliberately does not do, because none of it can arrive in
 * `CF-Connecting-IP` (the edge sets a bare address, and sets IPv4 as a dotted
 * quad): it does not expand an address that has no `::` and fewer than eight
 * groups, does not count an embedded IPv4 tail as the two groups it represents,
 * and does not strip brackets or a port. Each of those keys oddly rather than
 * dangerously. Malformed input with more than one `::` is keyed whole,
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
  return address.includes(':') ? ipv6Prefix64(address) : address;
}
