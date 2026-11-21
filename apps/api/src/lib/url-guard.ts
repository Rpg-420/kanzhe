import dns from 'node:dns/promises';
import net from 'node:net';

/**
 * SSRF guard for operator-supplied URLs (webhook targets, stream probes).
 *
 * Webhook URLs and probe targets are editable by the editor role, so without a
 * guard they are a path into the server's own network (metadata endpoints,
 * localhost admin ports, internal services). We reject loopback, private,
 * link-local and reserved addresses, and resolve hostnames up front so a name
 * cannot point at 127.0.0.1.
 *
 * IPv6 needs explicit handling: `::ffff:7f00:1` is loopback just as much as
 * `127.0.0.1`, and 6to4 / NAT64 / Teredo addresses embed an IPv4 target that
 * must be checked too. Parsing the address into its eight groups is the only
 * reliable way to catch every textual spelling.
 *
 * Note: on its own this is a check-then-use pattern, so DNS could in principle
 * change between this check and the socket connect (a TOCTOU). The guarded
 * egress sites do not call `fetch` directly — they go through `safeFetch`
 * (see ./safe-fetch.ts), which re-validates the resolved address at connect
 * time via a pinned `lookup`, closing that gap. Redirect hops are still
 * re-checked by the callers that follow them.
 */
export class UnsafeUrlError extends Error {}

/** IPv4 ranges that are not publicly routable (or are documentation/benchmark). */
function isPrivateOrReservedV4(address: string): boolean {
  const parts = address.split('.').map(Number);
  if (parts.length !== 4 || parts.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) return true;
  const [a, b, c] = parts;
  return (
    a === 0 || // "this network" / 0.0.0.0
    a === 10 || // private
    a === 127 || // loopback
    (a === 100 && b >= 64 && b <= 127) || // carrier-grade NAT
    (a === 169 && b === 254) || // link-local (cloud metadata)
    (a === 172 && b >= 16 && b <= 31) || // private
    (a === 192 && b === 168) || // private
    (a === 192 && b === 0 && c === 0) || // IETF protocol assignments
    (a === 192 && b === 88 && c === 99) || // IPv4-to-IPv6 relay (deprecated)
    (a === 192 && b === 0 && c === 2) || // TEST-NET-1
    (a === 198 && (b === 18 || b === 19)) || // benchmarking
    (a === 198 && b === 51 && c === 100) || // TEST-NET-2
    (a === 203 && b === 0 && c === 113) || // TEST-NET-3
    a >= 224 // multicast, reserved, broadcast
  );
}

/** `::ffff:127.0.0.1` → `::ffff:7f00:1` so one parser handles every spelling. */
function normalizeIPv6(address: string): string {
  const zone = address.split('%')[0].toLowerCase();
  const lastColon = zone.lastIndexOf(':');
  const tail = zone.slice(lastColon + 1);
  if (net.isIPv4(tail)) {
    const [a, b, c, d] = tail.split('.').map(Number);
    const hi = (((a << 8) | b) >>> 0).toString(16);
    const lo = (((c << 8) | d) >>> 0).toString(16);
    return `${zone.slice(0, lastColon + 1)}${hi}:${lo}`;
  }
  return zone;
}

/** The eight 16-bit groups of an IPv6 address, or null when it is malformed. */
function expandIPv6(address: string): number[] | null {
  const clean = normalizeIPv6(address);
  const halves = clean.split('::');
  if (halves.length > 2) return null;
  const parse = (part: string): number[] | null => {
    if (!part) return [];
    const groups = part.split(':');
    const out: number[] = [];
    for (const group of groups) {
      if (!/^[0-9a-f]{1,4}$/.test(group)) return null;
      out.push(parseInt(group, 16));
    }
    return out;
  };
  const head = parse(halves[0]);
  const tail = halves.length === 2 ? parse(halves[1]) : [];
  if (!head || !tail) return null;
  if (halves.length === 1 && head.length !== 8) return null;
  const fill = 8 - head.length - tail.length;
  if (fill < 0) return null;
  return [...head, ...new Array<number>(fill).fill(0), ...tail];
}

function isPrivateOrReservedV6(address: string): boolean {
  const g = expandIPv6(address);
  if (!g) return true; // unparseable is not a public target
  const [g0, g1, g2, g3, g4, g5, g6, g7] = g;

  // :: and ::1
  if (g.every((part) => part === 0)) return true;
  if (g0 === 0 && g1 === 0 && g2 === 0 && g3 === 0 && g4 === 0 && g5 === 0 && g6 === 0 && g7 === 1) return true;

  // IPv4-mapped (::ffff:0:0/96) and deprecated IPv4-compatible (::/96).
  if (g0 === 0 && g1 === 0 && g2 === 0 && g3 === 0 && g4 === 0 && (g5 === 0xffff || g5 === 0)) {
    return isPrivateOrReservedV4(`${g6 >> 8}.${g6 & 0xff}.${g7 >> 8}.${g7 & 0xff}`);
  }

  // fc00::/7 unique-local, fe80::/10 link-local, ff00::/8 multicast,
  // fec0::/10 deprecated site-local.
  if ((g0 & 0xfe00) === 0xfc00) return true;
  if ((g0 & 0xffc0) === 0xfec0) return true;
  if ((g0 & 0xffc0) === 0xfe80) return true;
  if ((g0 & 0xff00) === 0xff00) return true;

  // 2001:db8::/32 documentation, 2001::/32 Teredo (tunnels an IPv4 endpoint).
  if (g0 === 0x2001 && g1 === 0x0db8) return true;
  if (g0 === 0x2001 && g1 === 0x0000) return true;

  // 2002::/16 6to4 — the embedded IPv4 lives in groups 1 and 2.
  if (g0 === 0x2002) {
    return isPrivateOrReservedV4(`${g1 >> 8}.${g1 & 0xff}.${g2 >> 8}.${g2 & 0xff}`);
  }

  // 64:ff9b::/96 NAT64 — embedded IPv4 in the last two groups.
  // 64:ff9b:1::/48 is the local-use NAT64 prefix and must not be routable.
  if (g0 === 0x0064 && g1 === 0xff9b) {
    if (g2 === 1) return true;
    if (g2 === 0 && g3 === 0 && g4 === 0 && g5 === 0) {
      return isPrivateOrReservedV4(`${g6 >> 8}.${g6 & 0xff}.${g7 >> 8}.${g7 & 0xff}`);
    }
  }

  // 100::/64 discard-only.
  if (g0 === 0x0100 && g1 === 0 && g2 === 0 && g3 === 0) return true;

  return false;
}

export function isPrivateOrReservedIp(address: string): boolean {
  if (net.isIPv4(address)) return isPrivateOrReservedV4(address);
  if (net.isIPv6(address)) return isPrivateOrReservedV6(address);
  return false;
}

const BLOCKED_HOSTNAME = /(^|\.)(localhost|local|localdomain|internal|home\.arpa)$/i;

/** Throws UnsafeUrlError unless `raw` is an http(s) URL that resolves publicly. */
export async function assertPublicUrl(raw: string): Promise<URL> {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new UnsafeUrlError('invalid url');
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    throw new UnsafeUrlError('only http/https urls are allowed');
  }

  const host = url.hostname.replace(/^\[|\]$/g, '');
  if (BLOCKED_HOSTNAME.test(host)) throw new UnsafeUrlError('host is not publicly routable');
  if (net.isIP(host)) {
    if (isPrivateOrReservedIp(host)) throw new UnsafeUrlError('ip is not publicly routable');
    return url;
  }

  let addresses: Array<{ address: string }>;
  try {
    addresses = await dns.lookup(host, { all: true });
  } catch {
    throw new UnsafeUrlError('host does not resolve');
  }
  if (addresses.length === 0 || addresses.some((entry) => isPrivateOrReservedIp(entry.address))) {
    throw new UnsafeUrlError('host resolves to an internal address');
  }
  return url;
}

/**
 * Resolve a redirect's `Location` against the URL we are currently on, then
 * re-apply the full guard. Every hop of a manually followed redirect must go
 * through this: a public first hop can otherwise bounce us into localhost, and
 * a relative `Location` must not be resolved against the page origin instead.
 */
export async function assertPublicRedirect(current: URL | string, location: string): Promise<URL> {
  let next: URL;
  try {
    next = new URL(location, current);
  } catch {
    throw new UnsafeUrlError('invalid redirect target');
  }
  return assertPublicUrl(next.toString());
}
