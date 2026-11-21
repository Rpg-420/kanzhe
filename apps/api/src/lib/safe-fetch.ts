import dns from 'node:dns/promises';
import type { LookupFunction } from 'node:net';
import { Agent, fetch as undiciFetch } from 'undici';
import type { Dispatcher, RequestInit as UndiciRequestInit } from 'undici';
import { assertPublicUrl, isPrivateOrReservedIp, UnsafeUrlError } from './url-guard';

/**
 * SSRF-safe egress for user- / webhook-supplied URLs.
 *
 * `assertPublicUrl` validates a hostname BEFORE the request, but DNS can answer
 * differently by the time the socket connects (the classic rebinding TOCTOU),
 * and a public name can rotate to 127.0.0.1 between check and dial. Here we hand
 * undici a custom `lookup` that re-validates the address it is about to connect
 * to, so the IP that passes the guard IS the IP the socket dials — there is no
 * second, unchecked resolution. Literal-IP URLs never reach `lookup`, but
 * `assertPublicUrl` already rejects private literals, so both paths are covered.
 *
 * This complements (does not replace) `assertPublicUrl`: same scheme/host policy,
 * plus connect-time pinning. Callers still re-guard every redirect hop by hand.
 *
 * Every response body is also wrapped in a shared byte budget (see
 * `withByteBudget`): a host that answers with an endless body can otherwise pin
 * memory in any egress caller. The budget is enforced while the consumer reads,
 * so streaming callers keep streaming until they cross it.
 */

/** Default ceiling for a single guarded response body (~5 MiB). */
export const RESPONSE_BYTE_BUDGET = 5 * 1024 * 1024;

/** Raised when a guarded response body exceeds its byte budget. */
export class ResponseTooLargeError extends Error {
  readonly status = 413;
  constructor(public readonly maxBytes: number) {
    super(`response body exceeds ${maxBytes} bytes`);
    this.name = 'ResponseTooLargeError';
  }
}

/** A `RequestInit` plus the optional per-call byte-budget override. */
export interface SafeFetchInit extends RequestInit {
  /**
   * Raise (or lower) the body ceiling for this request. Binary downloads such as
   * audio measurement may need more than the default; JSON callers inherit the
   * shared 5 MiB cap without passing anything.
   */
  maxResponseBytes?: number;
}

/**
 * Wrap a response body so reading past `maxBytes` fails with
 * `ResponseTooLargeError` instead of buffering without bound. Bodies with no
 * readable stream (204/304/HEAD) are returned untouched.
 */
export function withByteBudget(res: Response, maxBytes = RESPONSE_BYTE_BUDGET): Response {
  const limit = Number.isFinite(maxBytes) && maxBytes > 0 ? maxBytes : RESPONSE_BYTE_BUDGET;
  if (!res.body || res.status < 200 || res.status > 599) return res;

  const reader = res.body.getReader();
  let seen = 0;
  let stopped = false;
  const stream = new ReadableStream<Uint8Array>({
    async pull(controller) {
      if (stopped) return;
      const { done, value } = await reader.read();
      if (done) {
        stopped = true;
        controller.close();
        return;
      }
      if (!value) return;
      seen += value.byteLength;
      if (seen > limit) {
        stopped = true;
        // Stop the upstream socket — do not leave it open after the cap trips.
        await reader.cancel().catch(() => undefined);
        controller.error(new ResponseTooLargeError(limit));
        return;
      }
      controller.enqueue(value);
    },
    async cancel(reason) {
      stopped = true;
      await reader.cancel(reason).catch(() => undefined);
    },
  });

  return new Response(stream, {
    status: res.status,
    statusText: res.statusText,
    headers: res.headers,
  });
}

export interface ResolvedAddress {
  address: string;
  family: number;
}

/** Refuse the whole answer set if any address is private/reserved or it is empty. */
export function assertPublicAddresses(host: string, addresses: ResolvedAddress[]): void {
  if (addresses.length === 0) throw new UnsafeUrlError(`${host} does not resolve`);
  const bad = addresses.find((entry) => isPrivateOrReservedIp(entry.address));
  if (bad) throw new UnsafeUrlError(`${host} resolves to an internal address (${bad.address})`);
}

/** Validate the set, then choose the address to dial (honouring a requested family). */
export function pickPublicAddress(host: string, addresses: ResolvedAddress[], family?: number): ResolvedAddress {
  assertPublicAddresses(host, addresses);
  if (family) {
    // Match the dns.lookup contract: a requested family with no such record is a
    // resolution failure, not a silent fallback to the other family.
    const match = addresses.find((entry) => entry.family === family);
    if (!match) throw Object.assign(new Error(`ENOTFOUND ${host}`), { code: 'ENOTFOUND', hostname: host });
    return match;
  }
  return addresses[0];
}

type LookupOptions = { all?: boolean; family?: number; verbatim?: boolean };
type LookupCallback = (err: Error | null, address: string | ResolvedAddress[], family?: number) => void;

/** Resolves a hostname to its address set; injectable so tests can simulate a rebinding answer. */
export type AddressResolver = (hostname: string, opts: { all: true; verbatim?: boolean }) => Promise<ResolvedAddress[]>;

/** undici `connect.lookup`: resolves, then hands back only a vetted public address. */
export function safeLookup(
  hostname: string,
  options: LookupOptions | LookupCallback,
  callback?: LookupCallback,
  resolver: AddressResolver = dns.lookup as unknown as AddressResolver,
): void {
  const opts = (typeof options === 'function' ? {} : options) as LookupOptions;
  const cb = (typeof options === 'function' ? options : callback) as LookupCallback;
  if (typeof cb !== 'function') throw new TypeError('safeLookup requires a callback');
  resolver(hostname, { all: true, verbatim: opts.verbatim ?? true })
    .then((addresses) => {
      try {
        const chosen = pickPublicAddress(hostname, addresses, opts.family);
        if (opts.all) cb(null, addresses);
        else cb(null, chosen.address, chosen.family);
      } catch (err) {
        cb(err instanceof Error ? err : new Error(String(err)), [], 0);
      }
    })
    .catch((err: Error) => cb(err, [], 0));
}

/** One shared agent: every guarded request is pinned through the same safe lookup. */
const pinnedAgent = new Agent({ connect: { lookup: safeLookup as unknown as LookupFunction } });

/**
 * Drop-in replacement for `fetch` at the guarded egress sites. Runs the
 * scheme/literal-host policy of `assertPublicUrl`, then performs the request
 * through the pinned agent so the connect-time IP is re-validated. Returns a
 * standard (web `ReadableStream`-body) `Response`, matching the global fetch.
 * The body is wrapped in the shared byte budget; redirect handling stays manual.
 */
export async function safeFetch(input: string | URL, init: SafeFetchInit = {}): Promise<Response> {
  const checked = await assertPublicUrl(input.toString());
  const { maxResponseBytes, ...fetchInit } = init;
  try {
    const res = await undiciFetch(
      checked.toString(),
      // Force manual redirects: an implicit hop would bypass the pinned lookup
      // and could land on a private address. Callers re-guard every hop.
      { ...fetchInit, redirect: 'manual', dispatcher: pinnedAgent } as UndiciRequestInit & { dispatcher: Dispatcher },
    );
    return withByteBudget(res as unknown as Response, maxResponseBytes);
  } catch (err) {
    // A connect-time rejection from safeLookup (a name that rebound to a private
    // address) surfaces wrapped by undici; restore the UnsafeUrlError so callers
    // still classify the request as blocked (403 / audited), not a generic failure.
    for (let cur: unknown = err, depth = 0; depth < 4 && cur; depth += 1) {
      if (cur instanceof UnsafeUrlError) throw cur;
      cur = (cur as { cause?: unknown }).cause;
    }
    throw err;
  }
}
