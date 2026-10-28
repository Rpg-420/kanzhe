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
 * Note: DNS can change between this check and the actual fetch (TOCTOU); this
 * is a meaningful mitigation, not a sandbox.
 */
export class UnsafeUrlError extends Error {}

export function isPrivateOrReservedIp(address: string): boolean {
  if (net.isIPv4(address)) {
    const [a, b] = address.split('.').map(Number);
    return (
      a === 0 || // "this network"
      a === 10 || // private
      a === 127 || // loopback
      (a === 100 && b >= 64 && b <= 127) || // carrier-grade NAT
      (a === 169 && b === 254) || // link-local (cloud metadata)
      (a === 172 && b >= 16 && b <= 31) || // private
      (a === 192 && b === 168) || // private
      a >= 224 // multicast, reserved, broadcast
    );
  }
  if (net.isIPv6(address)) {
    const lower = address.toLowerCase();
    if (lower === '::' || lower === '::1') return true;
    if (/^f[cd][0-9a-f]{2}:/.test(lower)) return true; // fc00::/7 unique-local
    if (/^fe[89ab][0-9a-f]:/.test(lower)) return true; // fe80::/10 link-local
    const mapped = /^::ffff:(\d{1,3}(?:\.\d{1,3}){3})$/.exec(lower);
    if (mapped) return isPrivateOrReservedIp(mapped[1]);
    return false;
  }
  return false;
}

const BLOCKED_HOSTNAME = /(^|\.)(localhost|local|internal|home\.arpa)$/i;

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
